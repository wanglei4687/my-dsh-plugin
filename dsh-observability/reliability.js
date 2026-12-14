// Only fixed labels cross the worker boundary. Never persist diagnostic strings.
const groups = {
  argument_invalid: ['INVALID_ARGS','INVALID_TOOL_ARGUMENTS','INVALID_REQUEST','SEARCH_INVALID_PATTERN','PATCH_SYNTAX'],
  path_missing: ['FS_NOT_FOUND','ENOENT'],
  anchor_mismatch: ['FS_PATCH_MISMATCH','FS_STALE_VERSION'],
  policy_denied: ['FS_SANDBOX_DENIED','AUTO_REVIEW_DENIED','POLICY_DENIED'],
  cancelled: ['ABORTED','SEARCH_ABORTED','FS_ABORTED'],
  quota_exceeded: ['QUOTA','ACCOUNT_QUOTA','QUOTA_EXCEEDED'],
  engine_overloaded: ['ENGINE_OVERLOADED','engine_overloaded_error'],
  rate_limited: ['RATE_LIMIT','RATE_LIMITED'],
  stream_interrupted: ['STREAM_INTERRUPTED'],
  network: ['TRANSPORT','NETWORK'], timeout: ['TIMEOUT'],
  authentication: ['AUTHENTICATION','INVALID_CREDENTIAL'],
  server: ['SERVER','SERVER_ERROR'],
  context_limit: ['CONTEXT_WINDOW_EXCEEDED','CONTEXT_LENGTH_EXCEEDED'],
  compression_invalid: ['COMPRESSION_INVALID'],
  compression_no_gain: ['COMPRESSION_NO_GAIN'],
  provider_unregistered: ['PROVIDER_UNREGISTERED'],
  tool_failure: ['TOOL_ACTIVATION_FAILED','SEARCH_FAILED','FS_IO_ERROR'],
  unknown: ['UNKNOWN']
}
const codes = new Map(Object.entries(groups).flatMap(([reason,list])=>list.map(code=>[code,reason])))
export function safeCode(code) {
  return codes.has(code) ? code : 'other'
}
export function reasonOf(failure) {
  return codes.get(failure?.code) ?? (failure?.httpStatus === 429 ? 'rate_limited' : 'unknown')
}

// The caller selects one profile and canonical session versions. Sequence IDs
// order attempts even if their terminal timestamps tie or arrive out of order.
export function reliability() {
  const steps = new Map()
  const seenFailures = new Set()
  const result = { failedAttempts:0, abortedAttempts:0, unsettledAttempts:0, affectedSteps:0, recoveredSteps:0, unlinkedFailures:0,
    modelReasons:{}, toolReasons:{}, toolErrors:0, toolEnded:0, toolOpen:0, repeatedToolErrors:0, repeatsPartial:false }
  function add(histogram, d) {
    const reason = reasonOf(d.failure)
    histogram[reason] = (histogram[reason] ?? 0) + 1
  }
  return {
    model(row,d) {
      if (d.status === 'aborted') result.abortedAttempts++
      if (d.status === 'unsettled') result.unsettledAttempts++
      const failed = d.status === 'error'
      if (failed) { result.failedAttempts++; add(result.modelReasons,d) }
      if (!failed && d.status !== 'completed') return
      if (row.turn == null || row.step == null || !/^\d+$/.test(row.id) || !Number.isSafeInteger(Number(row.id))) {
        if (failed) result.unlinkedFailures++
        return
      }
      const key = JSON.stringify([row.sid,row.version,row.turn,row.step])
      const state = steps.get(key) ?? { error:-1, completed:-1 }
      state[d.status] = Math.max(state[d.status], Number(row.id))
      steps.set(key,state)
    },
    tool(row,d) {
      if (d.end == null) { result.toolOpen++; return }
      result.toolEnded++
      if (d.status !== 'error') return
      result.toolErrors++
      add(result.toolReasons,d)
      const reason = reasonOf(d.failure)
      if (reason === 'unknown' || !d.tool || !row.sid || row.version == null || row.turn == null) return
      // Deduplicated ended calls only. An operation may recur across steps
      // without being a retry of the same arguments.
      const key = JSON.stringify([row.sid,row.version,row.turn,d.tool,reason])
      if (seenFailures.has(key)) result.repeatedToolErrors++
      else if (seenFailures.size < 4096) seenFailures.add(key)
      else result.repeatsPartial = true
    },
    finish() {
      for (const step of steps.values()) if (step.error >= 0) {
        result.affectedSteps++
        if (step.completed > step.error) result.recoveredSteps++
      }
      return result
    }
  }
}

// Reuse the canonical, deduplicated overview scan. A warning begins at the
// second matching failure. A success outside this window cannot close it here.
export function toolTrend(from,to) {
  const width = Math.max(1, Math.ceil((to-from+1)/6))
  const buckets = []
  for (let i=0; i<6 && from+i*width<=to; i++) {
    const start = from+i*width
    buckets.push({start,end:Math.min(to,start+width-1),errors:0,ended:0,causes:{}})
  }
  const runs = new Map()
  let partial = false
  return {
    add(row,d) {
      if (d.end == null) return
      const bucket = buckets[Math.floor((row.last_ms-from)/width)]
      if (!bucket) return
      bucket.ended++
      const failed = d.status === 'error'
      if (failed) {
        bucket.errors++
        const reason = reasonOf(d.failure)
        bucket.causes[reason] = (bucket.causes[reason] ?? 0) + 1
      }
      if (!Number.isSafeInteger(d.failureRun) || d.failureRun<0 || row.turn == null ||
          !row.sid || row.version == null || !Number.isSafeInteger(d.end) ||
          (!failed && d.matchedSuccess !== true)) return
      if (failed && d.warningStart !== true) return
      const key = JSON.stringify([row.sid,row.version,row.turn,d.failureRun])
      if (!runs.has(key) && runs.size>=4096) { partial = true; return }
      const run = runs.get(key) ?? {}
      // Later failures and legacy events cannot establish warning onset.
      if (failed) {
        run.start = d.end
        run.cause = reasonOf(d.failure)
      } else if (!failed) run.success = Math.min(run.success ?? Infinity,d.end)
      runs.set(key,run)
    },
    finish() {
      const causes = {}
      let warnings=0, matched=0, elapsed=0, missingStart=0
      for (const run of runs.values()) {
        if (run.start == null) { missingStart++; continue }
        warnings++
        const group = causes[run.cause] ??= { warnings:0, matched:0, elapsed:0 }
        group.warnings++
        if (run.success >= run.start) {
          const ms = run.success-run.start
          matched++
          elapsed += ms
          group.matched++
          group.elapsed += ms
        }
      }
      for (const group of Object.values(causes)) {
        group.meanMs = group.matched ? group.elapsed/group.matched : null
        delete group.elapsed
      }
      return {buckets,partial,warnings,matched,unmatched:warnings-matched,missingStart,
        meanMs:matched ? elapsed/matched : null,causes}
    }
  }
}
