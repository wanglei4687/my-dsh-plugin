import test from 'node:test'
import assert from 'node:assert/strict'
import { createMemorySearch, createNodeContextPreparer } from '../core/context.js'
import { renderRoleHandoff } from '../../scripts/prompt-eval/role-handoffs.mjs'
import { agent, fixture, graph } from './helpers.js'

const graphRunId = 'aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa'

test('field budgeting preserves multilingual mandatory fields and drops optional Memory first', async () => {
  const objective = '保留 mandatory 尾部🙂、CJK 和 literal \uFFFD'
  const inputValue = '初始输入🙂\uFFFD'
  const prepare = createNodeContextPreparer({
    renderRoleHandoff,
    maxBytes: 1300,
    references: ['OPTIONAL-REFERENCE-' + '长'.repeat(300)],
    constraints: ['执行约束🙂必须逐字保留'],
    acceptance: ['验收：保留目标、范围、输入、约束和实际结果🙂'],
    memorySearch: async () => ({ memories: [{ id: 'oversized-memory', content: 'MEMORY-MUST-BE-DROPPED' + '😀'.repeat(1000) }] }),
    resolveExecution: () => ({ agent: {} }),
  })
  const result = await prepare({
    node: agent('unicode', {
      role: 'review',
      objective,
      inputs: { initial: { from: 'input', path: 'value' } },
      requirements: { allowedFiles: ['src/目标🙂.js'], memory: { query: 'optional history', limit: 1 } },
    }),
    inputs: { initial: inputValue },
    upstream: {},
    graphRunId,
  })
  assert.ok(result.context.bytes <= 1300)
  assert.equal(result.context.bytes, Buffer.byteLength(result.prompt, 'utf8'))
  assert.ok(result.prompt.isWellFormed())
  assert.match(result.prompt, /allowed_files: none \(read-only\)/)
  assert.ok(result.prompt.includes(`objective: ${objective}`))
  assert.ok(result.prompt.includes('read_only_scope: src/目标🙂.js'))
  assert.ok(result.prompt.includes(JSON.stringify(inputValue)))
  assert.ok(result.prompt.includes('- 执行约束🙂必须逐字保留'))
  assert.ok(result.prompt.includes('- 验收：保留目标、范围、输入、约束和实际结果🙂'))
  assert.doesNotMatch(result.prompt, /MEMORY-MUST-BE-DROPPED/)
  assert.deepEqual(result.context.memoryReferences, [])
})

test('a fitting renderer-only candidate falls back with every mandatory field intact', async () => {
  const renderer = () => ({ decision: 'candidate', handoff: 'RENDERER-ONLY' })
  for (const access of ['read_only', 'write']) {
    const prepare = createNodeContextPreparer({
      renderRoleHandoff: renderer,
      constraints: ['CONSTRAINT-EXACT🙂', 'CONSTRAINT-TWO'],
      acceptance: ['ACCEPTANCE-EXACT\uFFFD', 'ACCEPTANCE-TWO'],
      maxBytes: 2048,
    })
    const objective = `OBJECTIVE-EXACT-${access}`
    const result = await prepare({
      node: agent(`renderer-${access}`, {
        role: access === 'read_only' ? 'review' : 'coding',
        access,
        objective,
        inputs: { initial: { from: 'input', path: 'value' } },
        requirements: { allowedFiles: [access === 'read_only' ? 'src/read-only.js' : 'src/editable.js'] },
      }),
      inputs: { initial: 'RESOLVED-INPUT-EXACT' },
      upstream: {},
      graphRunId,
    })
    assert.ok(result.context.bytes <= 2048)
    assert.doesNotMatch(result.prompt, /RENDERER-ONLY/)
    assert.ok(result.prompt.includes(`objective: ${objective}`))
    assert.ok(result.prompt.includes('- CONSTRAINT-EXACT🙂\n- CONSTRAINT-TWO'))
    assert.ok(result.prompt.includes('- ACCEPTANCE-EXACT\uFFFD\n- ACCEPTANCE-TWO'))
    assert.ok(result.prompt.includes('RESOLVED-INPUT-EXACT'))
    if (access === 'read_only') {
      assert.ok(result.prompt.includes('allowed_files: none (read-only)'))
      assert.ok(result.prompt.includes('read_only_scope: src/read-only.js'))
    } else {
      assert.ok(result.prompt.includes('allowed_files: src/editable.js'))
    }
  }
  const impossible = createNodeContextPreparer({ renderRoleHandoff: renderer, maxBytes: 80 })
  await assert.rejects(impossible({
    node: agent('renderer-impossible', { objective: 'Mandatory content cannot fit this budget' }),
    inputs: {},
    upstream: {},
    graphRunId,
  }), error => error.code === 'context-budget-exceeded' && error.retryable === false)
})

test('missing or failing Context allowance falls back and nonpositive allowances fail explicitly', async () => {
  const request = {
    node: agent('allowance', { objective: 'Allowance fallback must preserve mandatory content' }),
    inputs: {},
    upstream: {},
    graphRunId,
  }
  for (const contextAllowance of [undefined, () => { throw Error('optional Context unavailable') }]) {
    const prepare = createNodeContextPreparer({ contextAllowance, maxBytes: 2048 })
    const result = await prepare(request)
    assert.match(result.prompt, /Allowance fallback must preserve mandatory content/)
    assert.ok(result.context.bytes <= 2048)
  }
  for (const remainingTokens of [0, -2]) {
    const prepare = createNodeContextPreparer({ contextAllowance: () => ({ remainingTokens }) })
    await assert.rejects(prepare(request), error => error.code === 'context-budget-exceeded' && error.retryable === false)
  }
  const tooSmall = createNodeContextPreparer({ maxBytes: 100 })
  await assert.rejects(tooSmall(request), error => error.code === 'context-budget-exceeded')
})

test('Memory reads retain explicit scope and never trigger automatic writes', async t => {
  const reads = []
  let writes = 0
  const ctx = {
    tools: {
      get(name) {
        if (name === 'memory_search') return {
          async execute(args, execution) {
            reads.push({ args, execution })
            return { memories: [{ id: 'scoped-memory', content: 'Scoped project decision' }] }
          },
        }
        if (name === 'memory_save') return { async execute() { writes++ } }
        return undefined
      },
    },
  }
  const prepare = createNodeContextPreparer({
    memorySearch: createMemorySearch({ ctx }),
    resolveExecution: () => ({ agent: { session: { id: 'session-1' } } }),
    maxBytes: 2048,
  })
  const { runtime } = fixture({ prepareContext: prepare })
  t.after(() => runtime.close())
  const result = await runtime.run(graph([
    agent('memory', { requirements: { memory: { query: 'project decision', scope: 'project', limit: 1 } } }),
  ]))
  assert.equal(result.status, 'SUCCEEDED')
  assert.equal(reads.length, 1)
  assert.equal(reads[0].args.intent, 'recall')
  assert.equal(reads[0].args.trigger, 'explicit')
  assert.equal(reads[0].args.scope, 'project')
  assert.equal(reads[0].args.limit, 1)
  assert.equal(reads[0].execution.agent.session.id, 'session-1')
  assert.equal(writes, 0)
})

test('explicit Memory denial remains visible and null or skipped upstream is safe', async () => {
  const denied = createNodeContextPreparer({
    memorySearch: async () => { throw Object.assign(Error('denied'), { code: 'memory-denied', retryable: false }) },
    resolveExecution: () => ({ agent: {} }),
  })
  await assert.rejects(denied({
    node: agent('denied', { requirements: { memory: { query: 'denied decision' } } }),
    inputs: {},
    upstream: {},
    graphRunId,
  }), error => error.code === 'memory-denied')

  const prepare = createNodeContextPreparer({ maxBytes: 2048 })
  const result = await prepare({
    node: agent('skipped', { dependsOn: ['optional', 'missing'] }),
    inputs: {},
    upstream: { optional: null, missing: undefined },
    graphRunId,
  })
  assert.equal(result.prompt.includes('optional'), false)
  assert.deepEqual(result.context.upstreamReferences, [])
})
