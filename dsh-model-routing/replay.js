// Re-evaluate recorded, eligible candidate snapshots offline. This process never
// loads the host or opens a database for writing.
import { DatabaseSync } from 'node:sqlite'
import { acceptance, reviewCriteria, reviewReadiness, verdictWeight } from './feedback.js'
import { evidenceQueries } from './routing-store.js'
import { rank, selectV2, tasks } from './intelligent-routing.js'

const [file, variant = 'recorded', ...options] = process.argv.slice(2)
// Freeze only the verdict decay clock. Snapshot contents define the sample.
const evaluatedAt = options.length ? Number(options[1]) : Date.now()
const validClock = variant === 'health' && options.length === 2 && options[0] === '--weight-at-ms' &&
  /^(0|[1-9]\d*)$/.test(options[1]) && Number.isSafeInteger(evaluatedAt) && evaluatedAt <= 8640000000000000
if (!file || (options.length && !validClock) || !['recorded','learn','static','health'].includes(variant)) {
  console.error('Usage: node replay.js DATABASE [recorded|learn|static|health [--weight-at-ms EPOCH_MS]]')
  process.exit(2)
}
const db = new DatabaseSync(file, { readOnly: true })
try {
  const report = variant === 'health' ? {
    evaluatedAt, criteria:reviewCriteria, shadow:0, paired:0, unavailable:0, replayMismatch:0, changed:0,
    observed:{unchanged:{accepted:0,rework:0},withHealth:{accepted:0,rework:0},withoutHealth:{accepted:0,rework:0}},
    unjudged:0, unjudgedReasons:{}, byTask:{}
  } : null
  const compare = report && healthComparison(db,report)
  const rows = db.prepare("SELECT event_id,recommendation_id,payload FROM routing_events WHERE kind='delegation-recommendation' ORDER BY seq")
  for (const row of rows.iterate()) {
    const event = JSON.parse(row.payload)
    const r = event.replay
    if (report) {
      if (event.v2?.mode === 'shadow') compare(row.recommendation_id,event)
      continue
    }
    if (r && !event.v2?.error) {
      const settings = { ...r.settings }
      if (variant !== 'recorded') settings.learning = variant === 'learn'
      // schemaVersion 2 records carry the full binding input and use the pure V2
      // selector (priority/ranked/eligible/none); legacy records without a
      // schemaVersion keep the original single-pin rank path.
      const next = r.schemaVersion === 2
        ? selectV2(r.candidates, r.request, r.profile, r.facts, settings, r.now)
        : rank(r.candidates, r.request, r.profile, r.facts, settings, r.now)
      console.log(JSON.stringify({ id: row.event_id, task: r.profile.task, recorded: event.v2.route,
        replayed: next.route, baseline: event.v2.baseline, changed: JSON.stringify(event.v2.route) !== JSON.stringify(next.route) }))
    }
    const agentReplay = event.agentReplay
    if (agentReplay?.schemaVersion === 3 && !event.agentShadow?.error) {
      const settings = { ...agentReplay.settings }
      if (variant !== 'recorded') settings.learning = variant === 'learn'
      const next = selectV2(agentReplay.candidates, agentReplay.request, agentReplay.profile,
        agentReplay.facts, settings, agentReplay.now)
      const recorded = event.agentShadow?.proposal ?? null
      console.log(JSON.stringify({ id: row.event_id, scope: 'agent', task: agentReplay.profile.task,
        recorded, replayed: next.agentRoute ?? null, baseline: event.agentShadow?.baseline ?? null,
        changed: JSON.stringify(recorded) !== JSON.stringify(next.agentRoute ?? null) }))
    }
  }
  if (report) {
    report.quality = quality(report)
    for (const [name,task] of Object.entries(report.byTask)) {
      task.quality = quality(task)
      task.readiness = reviewReadiness(name,task.quality,task.weights,task.replayMismatch)
      delete task.weights
    }
    console.log(JSON.stringify(report))
  }
} finally {
  db.close()
}

// Only changed decisions distinguish the two strategies. These are
// observational proportions, never a paired estimate of a causal effect.
function quality({paired,changed,observed}) {
  function outcome({accepted,rework}) {
    return acceptance(accepted, accepted+rework)
  }
  const withHealth=outcome(observed.withHealth), withoutHealth=outcome(observed.withoutHealth)
  const judgedChanges=withHealth.samples+withoutHealth.samples
  const judged=judgedChanges+observed.unchanged.accepted+observed.unchanged.rework
  return {judged,coverage:paired?judged/paired:null,judgedChanges,
    changeCoverage:changed?judgedChanges/changed:null,withHealth,withoutHealth,
    evidence:!changed?'noChanges':!judgedChanges?'unjudged':
      !withHealth.samples||!withoutHealth.samples?'oneSided':'bothObserved'}
}

// Compare one variable at a time. A verdict belongs only to the observed endpoint.
function healthComparison(db, report) {
  const evidence = evidenceQueries(db)
  function exclude(bucket, reason) {
    for (const target of [report,bucket]) {
      target.unjudged++
      target.unjudgedReasons[reason] = (target.unjudgedReasons[reason] ?? 0) + 1
    }
  }
  const last = db.prepare("SELECT seq,time,json_extract(payload,'$.verdict') verdict FROM routing_events WHERE recommendation_id=? AND kind='delegation-outcome' ORDER BY seq DESC LIMIT 1")
  const same = (a,b) => a?.provider === b?.provider && a?.model === b?.model
  return (id,event) => {
    report.shadow++
    const r = event.replay
    if (r?.schemaVersion !== 2 || event.v2.error) { report.unavailable++; return }
    const endpoints = structuredClone(r.facts.endpoints)
    const rows = Object.values(endpoints).filter(row => row.healthSource === 'observability-60m')
    if (!rows.length || rows.some(row => !row.localReliability)) { report.unavailable++; return }
    const choose = facts => selectV2(r.candidates,r.request,r.profile,facts,r.settings,r.now).route
    const withHealth = choose(r.facts)

    for (const row of rows) Object.assign(row,row.localReliability)
    const withoutHealth = choose({...r.facts,endpoints})
    const task=tasks.includes(r.profile.task)?r.profile.task:'unknown'
    const bucket=report.byTask[task]??={paired:0,changed:0,replayMismatch:0,unjudged:0,unjudgedReasons:{},
      weights:{withHealth:0,withoutHealth:0},observed:{
      unchanged:{accepted:0,rework:0},withHealth:{accepted:0,rework:0},withoutHealth:{accepted:0,rework:0}}}
    if (!same(withHealth,event.v2.route)) {
      report.replayMismatch++
      bucket.replayMismatch++
      return
    }
    bucket.paired++
    report.paired++
    const changed = !same(withHealth,withoutHealth)
    if (changed) { report.changed++; bucket.changed++ }
    const outcome = id && last.get(id)
    if (!outcome || !['accepted','rework'].includes(outcome.verdict)) return exclude(bucket,'missingVerdict')
    const { endpoint,reason } = evidence(id,outcome.seq)
    if (reason) return exclude(bucket,reason)
    const group = same(endpoint,withHealth) ? (changed ? 'withHealth' : 'unchanged')
      : same(endpoint,withoutHealth) ? 'withoutHealth' : null
    if (!group) return exclude(bucket,'differentEndpoint')
    const candidate=r.candidates.find(c=>same(endpoint,c))
    if (!candidate || (candidate.revision ?? 'default') !== endpoint.revision) return exclude(bucket,'revisionMismatch')
    if (changed) bucket.weights[group] += verdictWeight(outcome.time,report.evaluatedAt)
    report.observed[group][outcome.verdict]++
    bucket.observed[group][outcome.verdict]++
  }
}
