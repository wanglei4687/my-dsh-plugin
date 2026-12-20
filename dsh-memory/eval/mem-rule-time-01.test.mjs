// dsh-memory/eval/mem-rule-time-01.test.mjs
// Focused regression for the MEM-RULE-TIME-01 correction: the four expired-interval
// keyed directives frozen by MEM-ANSWER-01 are suppressed by rules(), the fixture
// identity is stable, the correction is selective (current rules still return), and
// the read path performs zero embedding/provider calls.
import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { openStore } from '../storage-sqlite.js'
import { normalizeRecord } from '../index.js'
import {
  fourExpiredCases, expiredEffective, seedFourExpiredCases, captureRules,
  runReproduction, fixtureIdentity,
} from './mem-rule-time-01.mjs'

test('MEM-RULE-TIME-01: all four frozen expired-interval directives are suppressed', () => {
  const r = runReproduction()
  assert.equal(r.expiredCaseCount, 4)
  assert.equal(r.returnedCount, 0, 'no expired-interval directive may be returned')
  assert.equal(r.suppressedCount, 4)
  for (const c of fourExpiredCases) {
    const v = r.byKey[c.key]
    assert.equal(v.returned, false, `${c.key} must be suppressed`)
    assert.equal(v.value, null, `${c.key} must emit no value`)
  }
})

test('MEM-RULE-TIME-01: reproduction is deterministic and zero-embedding', async t => {
  t.mock.method(globalThis, 'fetch', async () => { throw new Error('unexpected embedding/provider call') })
  const a = runReproduction()
  const b = runReproduction()
  assert.equal(globalThis.fetch.mock.callCount(), 0, 'reproduction performs no provider work')
  assert.deepEqual(a.byKey, b.byKey, 'reproduction must be deterministic')
  assert.equal(a.fixtureSha256, b.fixtureSha256)
  assert.equal(a.fixtureSha256, fixtureIdentity())
})

test('MEM-RULE-TIME-01: suppression is selective — a current directive still returns', () => {
  const dir = mkdtempSync(join(tmpdir(), 'mem-rule-time-01-ctl-'))
  const store = openStore(join(dir, 'ctl.sqlite3'))
  const emb = Buffer.from(Float32Array.from([1, 1]).buffer)
  try {
    seedFourExpiredCases(store, emb)
    // A same-store control: an undated global directive and an open project directive.
    store.save('control undated', [], emb, null, null, null, {
      record: normalizeRecord({ kind: 'directive', key: 'ctl.undated', value: 'u' }) })
    store.save('control open', [], emb, { key: 'alpha', path: '/a' }, null, null, {
      record: normalizeRecord({ kind: 'directive', key: 'ctl.open', value: 'o',
        effective: { from: '2020-01-01T00:00:00.000Z' } }) })
    const captured = captureRules(store)
    assert.equal(Object.values(captured).filter(v => v.returned).length, 0)
    // The controls survive while the expired cases stay suppressed.
    const globalKeys = store.rules({ scope: 'global' }).map(r => r.recordKey)
    assert.deepEqual(globalKeys, ['ctl.undated'])
    const alphaKeys = store.rules({ scope: 'project', projectKey: 'alpha' }).map(r => r.recordKey).sort()
    assert.deepEqual(alphaKeys, ['ctl.open', 'ctl.undated'])
  } finally {
    store.db.close()
    rmSync(dir, { recursive: true, force: true })
  }
})

test('MEM-RULE-TIME-01: expiredEffective and case count match the frozen finding', () => {
  assert.equal(fourExpiredCases.length, 4)
  for (const c of fourExpiredCases) {
    assert.equal(typeof c.key, 'string')
    assert.equal(typeof c.value, 'string')
    assert.ok(c.project === null || typeof c.project === 'string')
  }
  assert.equal(expiredEffective.to, '2024-01-01T00:00:00.000Z')
  assert.ok(expiredEffective.from < expiredEffective.to)
})

// Data-driven boundary/precedence vectors. The JSON fixture carries fixed UTC
// instants plus the $NOW token; the harness resolves that token once per vector
// and exercises the existing public storage APIs. rawInterval is used only for
// states the guarded write path rejects (future-only intervals and multiple
// active same-key legacy rows), mirroring the existing policy regressions.
const boundaries = JSON.parse(readFileSync(
  new URL('./mem-rule-time-01-boundaries.json', import.meta.url), 'utf8'))

function resolveTime(value, now) {
  return value === boundaries.nowToken ? now : value
}

function describeRule(row) {
  return `${row.scope}:${row.recordKey}=${row.recordValue}${row.pinned ? ':pin' : ''}`
}

test('MEM-RULE-TIME-01: deterministic boundary and precedence vectors', async t => {
  assert.equal(boundaries.schema, 'mem-rule-time-01-boundaries/v1')
  assert.ok(Array.isArray(boundaries.vectors) && boundaries.vectors.length > 0)
  assert.equal(new Set(boundaries.vectors.map(v => v.id)).size, boundaries.vectors.length)
  for (const vector of boundaries.vectors) {
    await t.test(vector.id, () => {
      assert.ok(Array.isArray(vector.steps) && Array.isArray(vector.checks))
      const dir = mkdtempSync(join(tmpdir(), 'mem-rule-time-01-vec-'))
      const store = openStore(join(dir, 'vector.sqlite3'))
      const emb = Buffer.from(Float32Array.from([1, 1]).buffer)
      const now = new Date().toISOString()
      const aliases = new Map()
      try {
        for (const step of vector.steps) {
          if (step.op === 'save') {
            const project = step.scope === 'global'
              ? null
              : { key: step.project, path: '/' + step.project }
            const effective = step.effective
              ? {
                  from: resolveTime(step.effective.from, now),
                  to: step.effective.to == null ? null : resolveTime(step.effective.to, now),
                }
              : undefined
            const record = normalizeRecord({
              kind: 'directive',
              key: step.key,
              value: step.value,
              ...(step.pinned !== undefined ? { pinned: step.pinned } : {}),
              ...(effective !== undefined ? { effective } : {}),
            })
            const expiresAt = step.expiresAt == null ? null : resolveTime(step.expiresAt, now)
            const result = store.save('content ' + step.key + ' ' + step.value, [], emb,
              project, null, expiresAt, { record })
            assert.equal(result.status, 'stored', `${vector.id}/${step.as}: save must store`)
            aliases.set(step.as, { id: result.id, projectKey: project?.key ?? null })
          } else if (step.op === 'rawInterval') {
            const projectKey = step.scope === 'global' ? null : step.project
            const row = store.db.prepare(
              `INSERT INTO dsh_memories (content, tags, embedding, words, tag_words, project_key, kind, record_key, record_value, pinned, created_at, updated_at)
               VALUES (?, '[]', ?, '', '', ?, 'directive', ?, ?, ?, ?, ?) RETURNING id`)
              .get('content ' + step.key + ' ' + step.value, new Uint8Array([1, 1]),
                projectKey, step.key, step.value, step.pinned ? 1 : 0, now, now)
            if (step.effective) {
              store.db.prepare('INSERT INTO dsh_memory_intervals(memory_id, from_ts, to_ts) VALUES(?,?,?)')
                .run(row.id, resolveTime(step.effective.from, now),
                  step.effective.to == null ? null : resolveTime(step.effective.to, now))
            }
            aliases.set(step.as, { id: row.id, projectKey })
          } else if (step.op === 'archive') {
            const target = aliases.get(step.target)
            assert.ok(target, `${vector.id}: archive target ${step.target} must exist`)
            store.archive(target.id, target.projectKey)
          } else if (step.op === 'updateEffective') {
            const target = aliases.get(step.target)
            assert.ok(target, `${vector.id}: update target ${step.target} must exist`)
            const result = store.updateEffective(target.id, target.projectKey, {
              expectedFrom: step.expectedFrom == null ? null : resolveTime(step.expectedFrom, now),
              from: resolveTime(step.from, now),
              to: step.to == null ? null : resolveTime(step.to, now),
            })
            assert.notEqual(result.status, 'conflict',
              `${vector.id}/${step.target}: updateEffective must not conflict`)
            assert.equal(result.id, target.id)
          } else {
            assert.fail(`${vector.id}: unknown step op ${step.op}`)
          }
        }
        for (const check of vector.checks) {
          let rows
          if (check.query === 'rules') {
            const args = { scope: check.scope }
            if (check.projectKey !== undefined) args.projectKey = check.projectKey
            if (check.key !== undefined) args.key = check.key
            rows = store.rules(args)
          } else if (check.query === 'pinnedRules') {
            rows = store.pinnedRules(check.projectKey ?? null)
          } else {
            assert.fail(`${vector.id}: unknown check query ${check.query}`)
          }
          assert.deepEqual(rows.map(describeRule), check.expect,
            `${vector.id} ${check.query} ${JSON.stringify(check)}`)
        }
      } finally {
        store.db.close()
        rmSync(dir, { recursive: true, force: true })
      }
    })
  }
})
