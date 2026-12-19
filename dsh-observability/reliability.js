// Only fixed labels cross the worker boundary. Never persist diagnostic strings.
const groups = {
  argument_invalid: ['INVALID_ARGS','INVALID_TOOL_ARGUMENTS','INVALID_REQUEST','SEARCH_INVALID_PATTERN','PATCH_SYNTAX','INSPECT_INVALID_INPUT'],
  path_missing: ['FS_NOT_FOUND','ENOENT'],
  anchor_mismatch: ['FS_PATCH_MISMATCH','FS_STALE_VERSION','FS_EDIT_NOT_FOUND','FS_AMBIGUOUS_EDIT'],
  policy_denied: ['FS_SANDBOX_DENIED','AUTO_REVIEW_DENIED','POLICY_DENIED'],
  cancelled: ['ABORTED','SEARCH_ABORTED','FS_ABORTED'],
  quota_exceeded: ['QUOTA','ACCOUNT_QUOTA','QUOTA_EXCEEDED'],
  engine_overloaded: ['ENGINE_OVERLOADED','engine_overloaded_error'],
  rate_limited: ['RATE_LIMIT','RATE_LIMITED'],
  stream_interrupted: ['STREAM_INTERRUPTED'],
  network: ['TRANSPORT','NETWORK'], timeout: ['TIMEOUT','INSPECT_TIMEOUT'],
  authentication: ['AUTHENTICATION','INVALID_CREDENTIAL'],
  server: ['SERVER','SERVER_ERROR'],
  context_limit: ['CONTEXT_WINDOW_EXCEEDED','CONTEXT_LENGTH_EXCEEDED'],
  compression_invalid: ['COMPRESSION_INVALID'],
  compression_no_gain: ['COMPRESSION_NO_GAIN'],
  provider_unregistered: ['INSPECT_PROVIDER_NOT_FOUND'],
  tool_failure: ['TOOL_ACTIVATION_FAILED','SEARCH_FAILED','FS_IO_ERROR','TOOL_CONTEXT_UNAVAILABLE',
    'INSPECT_METHOD_NOT_FOUND','INSPECT_TARGET_NOT_FOUND','INSPECT_INVALID_OUTPUT','INSPECT_CLIENT_UNAVAILABLE','INSPECT_FAILED'],
  unknown: ['UNKNOWN']
}
const codes = new Map(Object.entries(groups).flatMap(([reason,list])=>list.map(code=>[code,reason])))
export function safeCode(code) {
  return codes.has(code) ? code : 'other'
}
export function reasonOf(failure) {
  return codes.get(failure?.code) ?? (failure?.httpStatus === 429 ? 'rate_limited' : 'unknown')
}

// Join two observations of the same call without preferring the later writer.
// Repeated evidence stays idempotent, a generic or missing code never replaces
// a recognized one, and two different recognized codes remain unknown.
export function mergeFailure(current, incoming) {
  if (!incoming) return current
  if (!current) return incoming
  if (current.conflict || incoming.conflict) return { code: 'other', conflict: true }
  const known = value => reasonOf(value) !== 'unknown'
  const a = { ...current, code: safeCode(current.code) }
  const b = { ...incoming, code: safeCode(incoming.code) }
  if (a.code === b.code) return known(a) ? a : known(b) ? b : a
  if (known(a) && known(b)) return { code: 'other', conflict: true }
  return known(a) ? a : known(b) ? b : a
}

// The caller selects one profile and canonical session versions. Sequence IDs
// order attempts even if their terminal timestamps tie or arrive out of order.
// Historical retryLinked represented ID presence only. Normalize it on
// read so timelines and Overview interpret the same persisted event alike.
export function retryEvidence(data) {
  if (!Object.hasOwn(data, 'retryLinked')) return data
  const { retryLinked, ...event } = data
  return {
    ...event,
    retryObserved: true,
    retryIdentified: typeof data.retryId === 'string' && data.retryId.length > 0,
    retryCorrelated: false,
    retryOutcome: 'unknown',
  }
}

export function reliability() {
  const steps = new Map()
  const seenFailures = new Set()
  const result = { failedAttempts:0, abortedAttempts:0, unsettledAttempts:0, affectedSteps:0, recoveredSteps:0, unlinkedFailures:0,
    retriesObserved:0, retriesIdentified:0, retriesCorrelated:0, retriesUnlinked:0,
    retryOutcomes:{succeeded:0,failed:0,unknown:0},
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
    retry(row, data) {
      const d = retryEvidence(data)
      result.retriesObserved++
      if (d.retryIdentified === true) result.retriesIdentified++
      if (d.retryCorrelated === true) result.retriesCorrelated++
      else result.retriesUnlinked++
      const outcome = d.retryOutcome === 'succeeded' || d.retryOutcome === 'failed' ? d.retryOutcome : 'unknown'
      result.retryOutcomes[outcome]++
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

// --- Synchronized model-failure grouping ---------------------------------
// Bounded, owner-scoped, read-only grouping of synchronized model failures.
// A group is a maximal set of failed attempts that (a) share one verified
// parent/child family root, (b) end within MODEL_FAILURE_GROUP_WINDOW_MS of the
// group's earliest member, and (c) span at least two distinct sessions. Timing
// alone never establishes a shared cause: a group exposes timing and membership
// only, and the cause stays open (unknown).
//
// Window rationale: the observed lead/child timeout pairs ended 4-43 ms apart
// and the 15 December transport burst stayed within 33 ms. 50 ms sits above
// both observations, keeps the window "short" as required, and is far narrower
// than any plausible step boundary, so unrelated sequential failures never
// chain into one group.
export const MODEL_FAILURE_GROUP_WINDOW_MS = 50
// Hard cap on tracked failures so a pathological window stays bounded; the
// caller reports `failureGroupsPartial` instead of growing memory without limit.
const MAX_GROUPED_FAILURES = 4096

export function failureGroups(resolveRoot = row => row.root) {
  const families = new Map()  // family root -> [{ sid, end }]
  const seen = new Set()      // attempt-identity dedup (sid+version+id)
  let partial = false
  const result = { groups: 0, grouped: 0 }
  const countCluster = cluster => {
    if (cluster.length >= 2 && new Set(cluster.map(m => m.sid)).size >= 2) {
      result.groups++
      result.grouped += cluster.length
    }
  }
  return {
    add(row) {
      if (!row?.sid || !row.key) return
      if (seen.has(row.key)) return
      if (seen.size >= MAX_GROUPED_FAILURES) { partial = true; return }
      seen.add(row.key)
      // Resolve only admitted failures, never the complete Session inventory.
      const root = resolveRoot(row)
      if (!root || !Number.isFinite(row.end)) {
        partial = true
        return
      }
      let members = families.get(root)
      if (!members) {
        members = []
        families.set(root, members)
      }
      members.push({ sid: row.sid, end: row.end })
    },
    finish() {
      for (const members of families.values()) {
        members.sort((a, b) => a.end - b.end)
        let cluster = []
        for (const m of members) {
          if (cluster.length && m.end - cluster[0].end > MODEL_FAILURE_GROUP_WINDOW_MS) {
            countCluster(cluster)
            cluster = []
          }
          cluster.push(m)
        }
        countCluster(cluster)
      }
      return { failureGroups: result.groups, groupedFailures: result.grouped, failureGroupsPartial: partial }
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
