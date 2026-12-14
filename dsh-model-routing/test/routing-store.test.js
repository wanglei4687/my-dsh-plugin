import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdtemp, rm, writeFile, readFile, appendFile, stat } from 'node:fs/promises'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { openRoutingStore, routingStoragePaths } from '../routing-store.js'

async function fixture(t) {
  const dir = await mkdtemp(join(tmpdir(), 'dsh-routing-store-'))
  const file = join(dir, 'routing.sqlite3'), legacy = join(dir, 'decisions.jsonl')
  const connections = []
  t.after(async () => {
    for (const store of connections) store.close()
    await rm(dir, { recursive: true, force: true })
  })
  return { file, legacy, async open() {
    const store = await openRoutingStore(file, legacy)
    connections.push(store)
    return store
  } }
}

test('private empty database supports live writes and full-history keyset pagination', async t => {
  const f = await fixture(t)
  const store = await f.open()
  assert.equal((await stat(f.file)).mode & 0o777, 0o600)
  assert.equal(store.state().summary.total, 0)
  const row = { sessionId: 'a', time: '2026-12-03T12:00:00Z', kind: 'shadow', usage: { totalTokens: 10 },
    proposed: { provider: 'p', model: 'test' } }
  for (let i = 0; i < 1000; i++) store.insert({ ...row, id: String(i), detail: 'x'.repeat(300) })
  store.insert({ ...row, id: 'other', sessionId: 'b' })
  const query = { limit: 200, sessionId: 'a', kinds: ['shadow'] }
  const first = store.state(query)
  assert.equal(first.rows[0].id, '999')
  assert.equal(first.rows.length, 200)
  assert.deepEqual(first.summary, { total: 1000, lastActivityAt: row.time, totalTokens: 10000,
    byKind: { shadow: 1000 }, byRoute: { 'p/test': 1000 } })
  const other = await f.open()
  other.insert({ ...row, id: 'latest' })
  let result = first
  const ids = []
  do {
    ids.push(...result.rows.map(r => r.id))
    if (result.nextCursor == null) break
    result = store.state({ ...query, before: result.nextCursor })
  } while (true)
  assert.deepEqual(ids, Array.from({ length: 1000 }, (_, i) => String(999 - i)))
  assert.equal(store.state().summary.total, 1002)
  await assert.rejects(stat(f.legacy), { code: 'ENOENT' })
})

test('imports valid historical events once across concurrent opens and changed JSONL', async t => {
  const f = await fixture(t)
  const rec = { id: 'a', kind: 'delegation-recommendation', recommendationId: 'r', localOnly: false, sessionId: 'parent' }
  const noId = JSON.stringify({ kind: 'shadow' })
  const lines = [JSON.stringify(rec), '', JSON.stringify(rec), noId, noId, 'null', '{"torn":'].join('\n') + '\n'
  await writeFile(f.legacy, lines)
  const [a, b] = await Promise.all([f.open(), f.open()])
  assert.equal(await readFile(f.legacy, 'utf8'), lines)
  assert.deepEqual(b.lookup('r'), { parent: 'parent', localOnly: false })
  assert.equal(a.state().summary.total, 3)
  const unchanged = await f.open()
  assert.equal(unchanged.state().summary.total, 3)
  await appendFile(f.legacy, JSON.stringify({ kind: 'privacy-block', id: 'new' }) + '\n')
  const changed = await f.open()
  assert.deepEqual(changed.state().summary.byKind, { 'delegation-recommendation': 1, shadow: 2, 'privacy-block': 1 })
})

test('default filename upgrade includes committed WAL records and keeps the new database on reopen', async t => {
  const f = await fixture(t)
  const oldPath = f.file.replace(/\.sqlite3$/, '.sqlite')
  const old = await openRoutingStore(oldPath, f.legacy)
  try {
    old.insert({ kind: 'shadow', id: 'old' })
    assert.ok((await stat(oldPath + '-wal')).size > 0)
    const upgraded = await openRoutingStore(f.file, f.legacy, oldPath)
    try {
      assert.deepEqual(upgraded.state().rows.map(row => row.id), ['old'])
      upgraded.insert({ kind: 'shadow', id: 'new' })
    } finally {
      upgraded.close()
    }
    const reopened = await openRoutingStore(f.file, f.legacy, oldPath)
    try {
      assert.deepEqual(reopened.state().rows.map(row => row.id), ['new', 'old'])
      assert.equal(old.state().summary.total, 1)
    } finally {
      reopened.close()
    }
  } finally {
    old.close()
  }
})

test('bundled path and implicit default recover a database in the renamed directory', async t => {
  const home = await mkdtemp(join(tmpdir(), 'routing-home-'))
  t.after(() => rm(home, { recursive: true, force: true }))
  const paths = { databasePath: '~/.dsh/dsh-model-routing/routing.sqlite3' }
  const directory = join(home, '.dsh', 'dsh-model-routing')
  const file = join(directory, 'routing.sqlite')
  const log = join(directory, 'decisions.jsonl')
  const old = await openRoutingStore(file, log)
  try {
    await writeFile(log, JSON.stringify({ id: 'jsonl', kind: 'shadow' }))
    old.insert({ id: 'wal', kind: 'shadow' })
    const location = routingStoragePaths(paths, home)
    assert.deepEqual(location, routingStoragePaths({}, home))
    assert.equal(location.previousPath, file)
    assert.equal(location.legacyPath, log)
    const upgraded = await openRoutingStore(location.databasePath, location.legacyPath, location.previousPath)
    try {
      assert.deepEqual(upgraded.state().rows.map(row => row.id), ['jsonl', 'wal'])
    } finally { upgraded.close() }
  } finally { old.close() }
})

test('delegations returns failed selections as not-delegated with rejection reasons', async t => {
  const f = await fixture(t)
  const store = await f.open()
  store.insert({ id: 'fail-rec', time: '2026-01-01T00:00:00.000Z', sessionId: 'parent', kind: 'delegation-recommendation',
    recommendationId: null, task: 'review', summary: 'Review images', reason: 'no-eligible-route', route: null,
    rejected: [{ provider: 'cloud', model: 'b', reason: 'images-required' }], policyId: 'pol' })
  store.insert({ id: 'ok-rec', time: '2026-01-01T00:00:01.000Z', sessionId: 'parent', kind: 'delegation-recommendation',
    recommendationId: 'rid-ok', task: 'edit', summary: 'Edit file', reason: 'tier-rule',
    route: { provider: 'cloud', model: 'b' }, policyId: 'pol' })
  store.insert({ id: 'ok-start', time: '2026-01-01T00:00:02.000Z', sessionId: 'child', kind: 'delegation-start',
    recommendationId: 'rid-ok', parentSessionId: 'parent', requested: { provider: 'cloud', model: 'b' } })
  store.insert({ id: 'ok-turn', time: '2026-01-01T00:00:03.000Z', sessionId: 'child', kind: 'delegation-turn',
    recommendationId: 'rid-ok', turn: 1, outcome: 'completed' })
  const delegations = store.state({ sessionId: 'parent' }).delegations
  const failed = delegations.find(d => d.recommendationId === null)
  const ok = delegations.find(d => d.recommendationId === 'rid-ok')
  assert.ok(failed, 'failed recommendation should be returned')
  assert.equal(failed.status, 'not-delegated')
  assert.equal(failed.eventId, 'fail-rec')
  assert.equal(failed.reason, 'no-eligible-route')
  assert.equal(failed.route, null)
  assert.deepEqual(failed.rejected, [{ provider: 'cloud', model: 'b', reason: 'images-required' }])
  assert.equal(ok.status, 'completed')
  assert.equal(ok.turnCount, 1)
  assert.equal(ok.childSessionId, 'child')
})

test('delegations keeps the decision identity and routing decision cost without feedback', async t => {
  const f = await fixture(t)
  const store = await f.open()
  store.insert({ id: 'rec-d', time: '2026-01-01T00:00:00.000Z', sessionId: 'parent', kind: 'delegation-recommendation',
    recommendationId: 'rid-d', task: 'edit', summary: 'Edit', reason: 'jev', route: { provider: 'cloud', model: 'b' },
    policyId: 'pol-d', toolCallId: 'call-d', decisionCostUsd: 0.0042, verdict: 'pending' })
  const [d] = store.state({ sessionId: 'parent' }).delegations
  assert.equal(d.eventId, 'rec-d')
  assert.equal(d.toolCallId, 'call-d')
  assert.equal(d.policyId, 'pol-d')
  assert.equal(d.decisionCostUsd, 0.0042)
  assert.equal(d.verdict, null)
})

test('delegations returns the specified model and the latest outcome verdict', async t => {
  const f = await fixture(t)
  const store = await f.open()
  store.insert({ id: 'rec', time: '2026-01-01T00:00:00.000Z', sessionId: 'parent', kind: 'delegation-recommendation',
    recommendationId: 'rid-v', task: 'review', summary: 'Review', reason: 'tier-rule',
    route: { provider: 'cloud', model: 'b' }, requestedModel: { provider: 'cloud', model: 'pinned' }, policyId: 'pol' })
  store.insert({ id: 'o1', time: '2026-01-01T00:00:01.000Z', sessionId: 'parent', kind: 'delegation-outcome',
    recommendationId: 'rid-v', verdict: 'accepted', at: '2026-01-01T00:00:01.000Z' })
  store.insert({ id: 'o2', time: '2026-01-01T00:00:02.000Z', sessionId: 'parent', kind: 'delegation-outcome',
    recommendationId: 'rid-v', verdict: 'rework', at: '2026-01-01T00:00:02.000Z' })
  const [d] = store.state({ sessionId: 'parent' }).delegations
  assert.equal(d.verdict, 'rework')
  assert.equal(d.verdictAt, '2026-01-01T00:00:02.000Z')
  assert.deepEqual(d.requestedModel, { provider: 'cloud', model: 'pinned' })
  assert.deepEqual(d.rejected, [])
  assert.deepEqual(store.state({ sessionId: 'parent' }).taskOutcomes.review, { samples: 1, accepted: 0, acceptRate: 0 })
})

test('outcome supersedes an earlier verdict for the same recommendation', async t => {
  const f = await fixture(t)
  const store = await f.open()
  store.insert({ id: 'rec', time: '2026-01-01T00:00:00.000Z', sessionId: 'parent', kind: 'delegation-recommendation',
    recommendationId: 'rid-w', task: 'edit', summary: 'Edit', reason: 'tier-rule',
    route: { provider: 'cloud', model: 'b' }, policyId: 'pol' })
  store.insert({ id: 'o1', time: '2026-01-01T00:00:01.000Z', sessionId: 'parent', kind: 'delegation-outcome',
    recommendationId: 'rid-w', verdict: 'rework', at: '2026-01-01T00:00:01.000Z' })
  store.insert({ id: 'o2', time: '2026-01-01T00:00:02.000Z', sessionId: 'parent', kind: 'delegation-outcome',
    recommendationId: 'rid-w', verdict: 'accepted', at: '2026-01-01T00:00:02.000Z' })
  assert.deepEqual(store.state({ sessionId: 'parent' }).taskOutcomes.edit, { samples: 1, accepted: 1, acceptRate: 1 })
})

test('legacy records report Unknown for missing locality diagnostics, never empty strings', async t => {
  const f = await fixture(t)
  const store = await f.open()
  store.insert({ id: 'legacy-rec', time: '2026-01-01T00:00:00.000Z', sessionId: 'parent', kind: 'delegation-recommendation',
    recommendationId: 'rid-legacy', task: 'review', summary: 'x', reason: 'tier-rule',
    route: { provider: 'cloud', model: 'b' }, policyId: 'pol' })
  const [d] = store.state({ sessionId: 'parent' }).delegations
  assert.equal(d.requestLocalityRequirement, 'Unknown')
  assert.equal(d.inheritanceReason, 'Unknown')
  assert.equal(d.inheritanceSource, 'Unknown')
  assert.equal(d.inheritedLocalityRequirement, 'Unknown')
  assert.equal(d.executionState, 'Unknown')
  assert.equal(d.diagnostics, 'Unknown')
})

test('present-but-null diagnostics stay null and are not masked to Unknown', async t => {
  const f = await fixture(t)
  const store = await f.open()
  store.insert({ id: 'root-rec', time: '2026-01-01T00:00:00.000Z', sessionId: 'parent', kind: 'delegation-recommendation',
    recommendationId: 'rid-root', task: 'review', summary: 'x', reason: 'tier-rule',
    route: { provider: 'cloud', model: 'b' }, policyId: 'pol',
    requestLocalityRequirement: false, inheritanceReason: null, inheritanceSource: null,
    inheritedLocalityRequirement: false,
    executionState: { task: 'review', recommended: null, exclusions: {},
      locality: { configured: false, requested: false, inherited: false, effective: false } } })
  const [d] = store.state({ sessionId: 'parent' }).delegations
  assert.equal(d.requestLocalityRequirement, false)
  assert.equal(d.inheritanceReason, null)
  assert.equal(d.inheritanceSource, null)
  assert.equal(d.inheritedLocalityRequirement, false)
  assert.deepEqual(d.executionState.locality, { configured: false, requested: false, inherited: false, effective: false })
  // diagnostics falls back to the persisted executionState when the newer key is absent
  assert.deepEqual(d.diagnostics.locality, { configured: false, requested: false, inherited: false, effective: false })
})

test('an explicit diagnostics field is projected as-is and a null one is not masked', async t => {
  const f = await fixture(t)
  const store = await f.open()
  store.insert({ id: 'root-rec', time: '2026-01-01T00:00:00.000Z', sessionId: 'parent', kind: 'delegation-recommendation',
    recommendationId: 'rid-diag', task: 'edit', summary: 'x', reason: 'v2-no-eligible-route',
    route: null, policyId: 'pol', requestLocalityRequirement: false,
    diagnostics: { engine: 'v2', task: 'edit', inputTask: 'unknown', recommended: null,
      candidates: { total: 2, eligible: 0, excluded: { 'model-disabled': 2 } },
      locality: { configured: false, requested: false, inherited: false, effective: false, inheritanceReason: null } } })
  const [d] = store.state({ sessionId: 'parent' }).delegations
  assert.equal(d.task, 'edit')
  assert.deepEqual(d.diagnostics, { engine: 'v2', task: 'edit', inputTask: 'unknown', recommended: null,
    candidates: { total: 2, eligible: 0, excluded: { 'model-disabled': 2 } },
    locality: { configured: false, requested: false, inherited: false, effective: false, inheritanceReason: null } })
})

test('prior work requires the same parent, work, task, locality and one confirmed child',async t=>{
  const store=await (await fixture(t)).open()
  const route={provider:'p',model:'a'}
  const base={time:new Date().toISOString(),recommendationId:'rec'}
  store.insert({...base,id:'r',kind:'delegation-recommendation',workId:'M1',task:'edit',localOnly:false,sessionId:'lead',route})
  const prior=(sid='lead',local=false)=>store.priorWork(sid,'M1','edit',local,route)
  assert.equal(prior(),null)
  const child={...base,kind:'delegation-executed',executed:route,parentSessionId:'lead'}
  store.insert({...child,id:'x',sessionId:'one'})
  assert.equal(prior().recommendationId,'rec')
  assert.equal(prior('other'),null)
  assert.equal(prior('lead',true),null)
  store.insert({...child,id:'y',sessionId:'two'})
  assert.equal(prior(),null)
})

test('feedback never borrows completion from another child, version or turn',async t=>{
  const store=await (await fixture(t)).open()
  const route={provider:'local',model:'a'}
  let seq=0
  for(const scenario of ['other-child','other-version','other-turn','late','two-children','ok']){
    const add=(kind,fields={})=>store.insert({id:'e'+(++seq),time:new Date().toISOString(),
      recommendationId:scenario,sessionId:'child',sessionVersion:1,turn:3,kind,...fields})
    add('delegation-recommendation',{sessionId:'lead',task:'review',route})
    const execution={executed:route,revision:'v1'}
    const end={outcome:'completed'}
    if(scenario==='late') add('delegation-turn',end)
    add('delegation-executed',execution)
    if(scenario==='two-children') add('delegation-executed',{...execution,sessionId:'other'})
    if(scenario!=='late') add('delegation-turn',{...end,...({
      'other-child':{sessionId:'other'},'other-version':{sessionVersion:2},'other-turn':{turn:4}
    }[scenario]??{})})
    add('delegation-outcome',{sessionId:'lead',verdict:'accepted'})
    const facts=store.facts('lead',null,[route])
    assert.equal(facts.previous.verdict,scenario==='ok'?'accepted':null,scenario)
    assert.equal(facts.feedback['local/a']?.length??0,scenario==='ok'?1:0,scenario)
  }
})

test('coverage requires completed execution before verdict and is scoped independently of page',async t=>{
  const store=await (await fixture(t)).open()
  let seq=0
  const add=(kind,recommendationId,extra={},sessionId='parent')=>store.insert({
    kind,id:'event-'+(++seq),sessionId,recommendationId,time:new Date().toISOString(),...extra})
  const route={provider:'p',model:'m'}
  for (const id of ['a','b']) add('delegation-recommendation',id,{route,task:'review'})
  add('delegation-recommendation','c',{route,task:'review'},'other')
  add('delegation-recommendation','blocked',{route:null,task:'review'})
  add('delegation-outcome','a',{verdict:'accepted'})
  add('delegation-executed','a',{executed:route,revision:'r',turn:1},'child')
  add('delegation-turn','a',{turn:1,outcome:'completed'},'child')
  const report=()=>store.state({sessionId:'parent',limit:1}).feedbackCoverage[0]
  assert.deepEqual(report(),{task:'review',recommended:2,accepted:0,judged:0,weight:0,coverage:0,wilson95:null})
  add('delegation-outcome','a',{verdict:'accepted'})
  add('delegation-outcome','a',{verdict:'rework'})
  assert.equal(report().coverage,0.5)
  assert.equal(report().accepted,0)
  assert.equal(report().wilson95[0],0)
  assert.ok(report().weight>0.99)
})

test('review gates require recent, two-sided, reproducible evidence with separated intervals',async()=>{
  const {acceptance,reviewReadiness,verdictWeight}=await import('../feedback.js')
  const now=Date.parse('2026-06-01T00:00:00Z')
  assert.equal(verdictWeight('2026-05-02T00:00:00Z',now),0.5)
  assert.equal(verdictWeight('invalid',now),0)
  assert.equal(verdictWeight('2026-06-02',now),0)
  const quality={evidence:'bothObserved',changeCoverage:0.8,withHealth:acceptance(20,20),withoutHealth:acceptance(0,20)}
  const weights={withHealth:20,withoutHealth:20}
  assert.equal(reviewReadiness('review',quality,weights,0).status,'manualReview')
  for(const [task,q,w,errors] of [
    ['unknown',quality,weights,0],['review',quality,weights,1],
    ['review',{...quality,changeCoverage:0.79},weights,0],
    ['review',{...quality,withoutHealth:acceptance(19,20)},weights,0],
    ['review',quality,{...weights,withHealth:19},0]
  ]) assert.equal(reviewReadiness(task,q,w,errors).status,'keepShadow')
})
