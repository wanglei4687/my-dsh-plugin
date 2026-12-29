import test from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import vm from 'node:vm'

const CLIENT_PATH = fileURLToPath(new URL('../client.js', import.meta.url))
const SOURCE = readFileSync(CLIENT_PATH, 'utf8')
const PACKAGE_ID = '@local/dsh-agent-graph'
const HANDLED = Symbol('manual-response')

function loadRegistration(fetchImpl) {
  const registrations = []
  const sandbox = {
    AbortController,
    URL,
    URLSearchParams,
    TypeError,
    window: { __ModuleLoader__: { load: value => registrations.push(value) } },
  }
  if (fetchImpl) sandbox.fetch = fetchImpl
  vm.runInNewContext(SOURCE, sandbox, { filename: CLIENT_PATH })
  return { registrations, sandbox }
}

function simpleElement(type, props, ...children) {
  return {
    type,
    props: {
      ...(props || {}),
      children: children.flat(Infinity).filter(child => child !== null && child !== undefined && child !== false),
    },
  }
}

function createFakeCordis({ immediateSlots = true } = {}) {
  const state = {
    activeLocale: 'en',
    effects: [],
    locales: [],
    tabs: [],
    slots: [],
    injects: [],
    hostCalls: 0,
  }
  const format = (template, params) => (params
    ? String(template).replace(/\{(\w+)\}/g, (match, name) => (name in params ? String(params[name]) : match))
    : String(template))

  const registerSlot = (meta, Component) => {
    const record = { ...meta, Component, disposed: false }
    state.slots.push(record)
    return () => { record.disposed = true }
  }

  const ctx = {
    effect(fn, label) {
      const result = fn()
      const cleanup = typeof result === 'function' ? result : () => {}
      const record = {
        label,
        cleaned: false,
        run() {
          if (record.cleaned) return
          record.cleaned = true
          cleanup()
        },
      }
      state.effects.push(record)
      return record.run
    },
    locale: {
      register(localeNs, dicts) {
        const record = { ns: localeNs, dicts, disposed: false }
        state.locales.push(record)
        return () => { record.disposed = true }
      },
      bind(localeNs) {
        return (key, params) => {
          const entry = state.locales.find(item => item.ns === localeNs && !item.disposed)
          const template = entry?.dicts[state.activeLocale]?.[key] ?? key
          return format(template, params)
        }
      },
    },
    sidebarRightTabs: {
      register(definition) {
        const record = { definition, disposed: false }
        state.tabs.push(record)
        return () => { record.disposed = true }
      },
    },
    sidebarRight: new Proxy({}, { get() { return () => { state.hostCalls += 1 } } }),
    slots: {
      inject(name, callback) {
        const record = { name, callback, disposed: false, off: null }
        state.injects.push(record)
        if (immediateSlots) record.off = callback()
        return () => {
          if (record.disposed) return
          record.disposed = true
          record.off?.()
        }
      },
      register: registerSlot,
    },
  }

  return {
    ctx,
    state,
    setLocale(value) { state.activeLocale = value },
    boundT() { return (key, params) => ctx.locale.bind('agentGraph')(key, params) },
    dispose() {
      for (const effect of [...state.effects].reverse()) effect.run()
    },
  }
}

function createHookRunner(Component, props) {
  const states = []
  const refs = []
  const memos = []
  const effects = []
  let cursor = 0
  let dirty = false
  let pendingEffects = []
  let tree = null

  const depsChanged = (previous, next) => !previous || previous.length !== next.length || next.some((value, index) => !Object.is(value, previous[index]))
  const react = {
    createElement: simpleElement,
    useState(initial) {
      const index = cursor++
      if (!(index in states)) states[index] = typeof initial === 'function' ? initial() : initial
      return [states[index], value => {
        const next = typeof value === 'function' ? value(states[index]) : value
        if (!Object.is(next, states[index])) {
          states[index] = next
          dirty = true
        }
      }]
    },
    useRef(initial) {
      const index = cursor++
      refs[index] ??= { current: initial }
      return refs[index]
    },
    useMemo(factory, deps) {
      const index = cursor++
      if (!memos[index] || depsChanged(memos[index].deps, deps)) memos[index] = { value: factory(), deps }
      return memos[index].value
    },
    useCallback(factory, deps) {
      return this.useMemo(() => factory, deps)
    },
    useEffect(fn, deps) {
      const index = cursor++
      const previous = effects[index]
      effects[index] = { deps, cleanup: previous?.cleanup }
      if (!previous || depsChanged(previous.deps, deps)) {
        pendingEffects.push({ index, fn, previousCleanup: previous?.cleanup })
      }
    },
  }

  function flush() {
    let turns = 0
    do {
      dirty = false
      cursor = 0
      pendingEffects = []
      tree = Component(props)
      const batch = pendingEffects
      pendingEffects = []
      for (const item of batch) {
        item.previousCleanup?.()
        const cleanup = item.fn()
        effects[item.index].cleanup = typeof cleanup === 'function' ? cleanup : undefined
      }
    } while (dirty && ++turns < 30)
    if (dirty) throw new Error('hook runner did not converge')
    return tree
  }

  async function settle(turns = 4) {
    for (let index = 0; index < turns; index++) {
      await new Promise(resolve => setTimeout(resolve, 0))
      flush()
    }
    return tree
  }

  function unmount() {
    for (const effect of effects) effect?.cleanup?.()
  }

  return { react, flush, settle, unmount, get tree() { return tree } }
}

function createDrivenBody({ fetchImpl, t, sessionId = 'session-current', extraProps = {} }) {
  let activeHooks = null
  const delegateReact = {
    createElement: simpleElement,
    useState: (...args) => activeHooks.useState(...args),
    useRef: (...args) => activeHooks.useRef(...args),
    useMemo: (...args) => activeHooks.useMemo(...args),
    useCallback: (...args) => activeHooks.useCallback(...args),
    useEffect: (...args) => activeHooks.useEffect(...args),
  }
  const { registrations } = loadRegistration(fetchImpl)
  const plugin = registrations[0].factory(name => {
    assert.equal(name, 'react')
    return delegateReact
  })
  const cordis = createFakeCordis()
  plugin.apply(cordis.ctx)
  const { en, zh } = cordis.state.locales[0].dicts
  const translate = t || translatorFrom(en)
  const Body = cordis.state.slots.find(entry => entry.name === 'sidebar.right.pane.tab').Component
  const bodyProps = { t: translate, ...(sessionId ? { sessionId } : {}), ...extraProps }
  const runner = createHookRunner(Body, bodyProps)
  activeHooks = runner.react
  return { runner, cordis, dicts: { en, zh }, Body }
}

function walk(node, predicate, found = []) {
  if (node === null || node === undefined || typeof node !== 'object') return found
  if (Array.isArray(node)) {
    for (const child of node) walk(child, predicate, found)
    return found
  }
  if (predicate(node)) found.push(node)
  walk(node.props?.children, predicate, found)
  return found
}

function textOf(node) {
  if (node === null || node === undefined || typeof node === 'boolean') return ''
  if (typeof node === 'string' || typeof node === 'number') return String(node)
  if (Array.isArray(node)) return node.map(textOf).join('')
  return textOf(node.props?.children)
}

function findButton(tree, label) {
  const match = walk(tree, node => node.type === 'button' && textOf(node) === label)
  assert.equal(match.length, 1, `expected one button with label ${label}, found ${match.length}`)
  return match[0]
}

function findMemoryCard(tree, id) {
  const match = walk(tree, node => node.props?.['data-memory-id'] === id)
  assert.equal(match.length, 1, `expected one memory card for ${id}, found ${match.length}`)
  return match[0]
}

async function submitMemorySearch(runner, query) {
  const input = walk(runner.tree, node => node.type === 'input' && node.props?.type === 'text')[0]
  input.props.onChange({ target: { value: query } })
  runner.flush()
  walk(runner.tree, node => node.type === 'form')[0].props.onSubmit({ preventDefault() {} })
  await runner.settle()
}

function createFakeFetch(handler, { ignoreAbort = false } = {}) {
  const calls = []
  function fakeFetch(url, init = {}) {
    const record = {
      url: String(url),
      parsed: new URL(String(url), 'http://intelligence.test'),
      method: init.method || 'GET',
      body: init.body ? JSON.parse(init.body) : undefined,
      signal: init.signal,
      settled: false,
      aborted: false,
    }
    assert.ok(record.signal, 'every fetch must receive an AbortSignal')
    calls.push(record)
    return new Promise((resolve, reject) => {
      const finish = (settle, value) => {
        if (record.settled) return
        record.settled = true
        record.signal.removeEventListener('abort', onAbort)
        settle(value)
      }
      const onAbort = () => {
        record.aborted = true
        const error = new Error('aborted')
        error.name = 'AbortError'
        finish(reject, error)
      }
      record.resolve = (value, status = 200) => finish(resolve, {
        ok: status >= 200 && status < 300,
        status,
        async json() { return value },
      })
      record.reject = error => finish(reject, error)
      if (!ignoreAbort) {
        if (record.signal.aborted) {
          onAbort()
          return
        }
        record.signal.addEventListener('abort', onAbort, { once: true })
      }
      let result
      try {
        result = handler(record)
      } catch (error) {
        record.reject(error)
        return
      }
      if (result === HANDLED) return
      if (result && result.__httpStatus) {
        record.resolve(result.body, result.__httpStatus)
      } else if (result && typeof result.then === 'function') {
        result.then(value => record.resolve(value), error => record.reject(error))
      } else if (result !== undefined) {
        record.resolve(result)
      }
    })
  }
  return { fetch: fakeFetch, calls }
}

function translatorFrom(dict) {
  return (key, params) => {
    const template = dict[key] ?? key
    return params ? String(template).replace(/\{(\w+)\}/g, (match, name) => (name in params ? String(params[name]) : match)) : String(template)
  }
}

test('ModuleLoader package id, lazy factory and no pre-apply side effects or network access', () => {
  let networkCalls = 0
  const { registrations, sandbox } = loadRegistration(() => { networkCalls += 1; throw new Error('network forbidden') })
  assert.equal('document' in sandbox, false, 'client must not receive or touch document')
  assert.equal(registrations.length, 1)
  assert.equal(registrations[0].id, PACKAGE_ID)
  assert.equal(typeof registrations[0].factory, 'function')

  const fakeReact = { createElement: simpleElement }
  const required = []
  const plugin = registrations[0].factory(name => {
    required.push(name)
    return fakeReact
  })
  assert.deepEqual(required, ['react'])
  assert.deepEqual(Array.from(plugin.inject), ['slots', 'locale', 'sidebarRight', 'sidebarRightTabs'])
  assert.equal(typeof plugin.apply, 'function')

  const cordis = createFakeCordis()
  plugin.apply(cordis.ctx)
  assert.equal(networkCalls, 0, 'apply performs no fetch or network request')
  assert.equal(cordis.state.hostCalls, 0)
  assert.equal(cordis.state.slots.length, 2)
})

test('tab definition, guide contract, slot keys, en/zh parity and effect disposal', () => {
  const { registrations } = loadRegistration()
  const plugin = registrations[0].factory(() => ({ createElement: simpleElement }))

  const cordis = createFakeCordis({ immediateSlots: false })
  plugin.apply(cordis.ctx)
  assert.equal(cordis.state.injects.length, 2)
  assert.equal(cordis.state.slots.length, 0, 'slot registration waits for slots.inject')
  for (const record of cordis.state.injects) record.off = record.callback()

  assert.equal(cordis.state.locales.length, 1)
  const { ns, dicts } = cordis.state.locales[0]
  assert.equal(typeof ns, 'string')
  assert.deepEqual(Object.keys(dicts).sort(), ['en', 'zh'])
  assert.deepEqual(Object.keys(dicts.en).sort(), Object.keys(dicts.zh).sort(), 'en and zh keys must be synchronized')
  for (const key of Object.keys(dicts.en)) {
    assert.equal(typeof dicts.en[key], 'string', `en.${key} is a string`)
    assert.ok(dicts.en[key].length > 0, `en.${key} is non-empty`)
    assert.equal(typeof dicts.zh[key], 'string', `zh.${key} is a string`)
    assert.ok(dicts.zh[key].length > 0, `zh.${key} is non-empty`)
    const placeholders = value => [...String(value).matchAll(/\{(\w+)\}/g)].map(match => match[1]).sort()
    assert.deepEqual(placeholders(dicts.en[key]), placeholders(dicts.zh[key]), `placeholder parity for ${key}`)
  }

  assert.equal(cordis.state.tabs.length, 1)
  const definition = cordis.state.tabs[0].definition
  assert.equal(definition.id, PACKAGE_ID)
  assert.equal(definition.kind, 'intelligence')
  assert.equal(typeof definition.title, 'function')
  assert.equal(definition.title('sidebar://intelligence'), dicts.en.tabTitle)
  assert.ok(Array.isArray(definition.guide), 'public sidebar-right contract uses a guide array')
  assert.equal(definition.guide.length, 1)
  const guide = definition.guide[0]
  assert.equal(typeof guide.id, 'string')
  assert.equal(typeof guide.order, 'number')
  assert.equal(typeof guide.title, 'function')
  assert.equal(typeof guide.description, 'function')
  assert.equal(guide.title(), dicts.en.guideTitle)
  assert.equal(guide.description(), dicts.en.guideDescription)

  cordis.setLocale('zh')
  assert.equal(definition.title('sidebar://intelligence'), dicts.zh.tabTitle)
  assert.equal(guide.title(), dicts.zh.guideTitle)
  assert.equal(guide.description(), dicts.zh.guideDescription)
  cordis.setLocale('en')

  assert.deepEqual(cordis.state.slots.map(entry => entry.name), ['sidebar.right.pane.tab', 'sidebar.right.pane.tab.title'])
  for (const entry of cordis.state.slots) {
    assert.equal(entry.key, PACKAGE_ID)
    assert.equal(entry.locale, ns)
    assert.equal(typeof entry.Component, 'function')
  }
  const titleEntry = cordis.state.slots.find(entry => entry.name === 'sidebar.right.pane.tab.title')
  const titleElement = titleEntry.Component({ t: cordis.boundT() })
  assert.equal(textOf(titleElement), dicts.en.tabTitle)

  cordis.dispose()
  assert.ok(cordis.state.effects.every(effect => effect.cleaned), 'every registration disposer is owned by ctx.effect')
  assert.ok(cordis.state.locales.every(entry => entry.disposed))
  assert.ok(cordis.state.tabs.every(entry => entry.disposed))
  assert.ok(cordis.state.slots.every(entry => entry.disposed))
  assert.ok(cordis.state.injects.every(entry => entry.disposed))
  cordis.dispose()
})

test('all literal t keys exist and endpoints are restricted to owner routes without DOM access', () => {
  assert.doesNotMatch(SOURCE, /\bdocument\b/)
  assert.doesNotMatch(SOURCE, /\bReactDOM\b|from\s+['"]react['"]|\bimport\s*\(/)
  const { registrations } = loadRegistration()
  const plugin = registrations[0].factory(() => ({ createElement: simpleElement }))
  const cordis = createFakeCordis()
  plugin.apply(cordis.ctx)
  const { en, zh } = cordis.state.locales[0].dicts
  const literalKeys = [...SOURCE.matchAll(/\bt\('([^']+)'/g)].map(match => match[1])
  assert.ok(literalKeys.length > 40)
  for (const key of literalKeys) {
    assert.ok(Object.hasOwn(en, key), `missing en.${key}`)
    assert.ok(Object.hasOwn(zh, key), `missing zh.${key}`)
  }
  const allowedPaths = new Set([
    '/intelligence/tasks',
    '/intelligence/tasks/inspect',
    '/intelligence/tasks/start',
    '/intelligence/tasks/pause',
    '/intelligence/tasks/resume',
    '/intelligence/tasks/cancel',
    '/intelligence/tasks/retry',
    '/intelligence/tasks/repair',
    '/intelligence/tasks/reverify',
    '/intelligence/tasks/restart',
    '/intelligence/tasks/approve',
    '/intelligence/tasks/reconcile',
    '/intelligence/tasks/result',
    '/intelligence/tasks/artifacts',
    '/intelligence/tasks/artifact',
    '/intelligence/memory',
    '/intelligence/memory/update',
    '/intelligence/memory/delete',
    '/intelligence/memory/save',
    '/intelligence/memory/pin',
    '/intelligence/memory/history',
    '/intelligence/settings',
    '/intelligence/diagnostics',
  ])
  const endpointLiterals = [...SOURCE.matchAll(/['`](\/intelligence\/[^?'`$]+)['`?]/g)].map(match => match[1])
  assert.ok(endpointLiterals.length >= 9)
  for (const path of endpointLiterals) assert.ok(allowedPaths.has(path), `unexpected endpoint ${path}`)
})

test('Tasks renders real payloads, creates READY or started tasks and gates legal controls by task states', async () => {
  const enTasks = {
    'task-1': {
      taskId: 'task-1', status: 'RUNNING', executionStatus: 'RUNNING', verificationStatus: 'NOT_APPLICABLE',
      objective: { text: 'First objective' }, sessionId: 'session-1',
      progress: { finished: 1, total: 4, ratio: 0.25 },
      resources: { tokens: 512, durationMs: 1200, costs: { USD: { amount: 1.25 } }, cost: null },
      nodes: [
        { nodeId: 'research', status: 'SUCCEEDED', role: 'researcher' },
        { nodeId: 'draft', status: 'RUNNING' },
      ],
      assignedAgents: [{ agentId: 'agent-alpha' }, 'agent-beta'],
      outputs: {
        research: {
          text: 'Actual research text',
          structured: { confidence: 0.9 },
          blocks: [{ type: 'text', text: 'Block body text' }],
          resultRef: 'artifact-real-1',
        },
        rawStructured: { findings: ['f1'] },
        omitted: null,
      },
      artifacts: [{ nodeId: 'research', artifactId: 'artifact-real-1' }],
      evidence: { events: [{ type: 'node.succeeded', data: { nodeId: 'research', outcome: 'SUCCEEDED' } }] },
      failure: { category: 'partial-warning', retryable: true },
    },
  }
  let taskSeq = 1
  let holdFirstList = true
  const postState = {}
  const fake = createFakeFetch(entry => {
    const path = entry.parsed.pathname
    if (entry.method === 'GET' && path === '/intelligence/tasks') {
      if (holdFirstList) {
        holdFirstList = false
        return HANDLED
      }
      return { tasks: Object.values(enTasks).map(task => ({
        taskId: task.taskId, status: task.status, executionStatus: task.executionStatus,
        objective: task.objective, progress: task.progress, resources: task.resources,
      })) }
    }
    if (entry.method === 'GET' && path === '/intelligence/tasks/inspect') {
      const taskId = entry.parsed.searchParams.get('taskId')
      return enTasks[taskId] ? { task: enTasks[taskId] } : { __httpStatus: 404, body: { error: 'Not found' } }
    }
    if (entry.method === 'POST' && path === '/intelligence/tasks') {
      const taskId = `task-${++taskSeq}`
      enTasks[taskId] = {
        taskId, status: 'READY', executionStatus: 'PENDING', verificationStatus: 'NOT_APPLICABLE',
        objective: { text: entry.body.objective }, progress: { finished: 0, total: 1, ratio: 0 },
        resources: {}, nodes: [], outputs: {}, artifacts: [],
      }
      return { task: enTasks[taskId] }
    }
    if (entry.method === 'POST' && path.startsWith('/intelligence/tasks/')) {
      const action = path.slice('/intelligence/tasks/'.length)
      assert.ok(['start', 'pause', 'resume', 'cancel', 'retry', 'repair', 'reverify', 'restart', 'approve', 'reconcile'].includes(action), `unexpected action ${action}`)
      postState.lastAction = action
      const current = enTasks[entry.body.taskId]
      assert.ok(current)
      assert.equal(entry.body.ownerKey, undefined)
      assert.deepEqual(entry.body, { taskId: current.taskId })
      const next = {
        start: { status: 'RUNNING', executionStatus: 'RUNNING' },
        pause: { status: 'PAUSED', executionStatus: 'PAUSED' },
        resume: { status: 'RUNNING', executionStatus: 'RUNNING' },
        cancel: { status: 'CANCELLED', executionStatus: 'CANCELLED', availableActions: { restart: true } },
        retry: { status: 'RUNNING', executionStatus: 'RUNNING', availableActions: { pause: true, cancel: true } },
        repair: { status: 'REPAIRING', executionStatus: 'RUNNING' },
        reverify: { status: 'COMPLETED', executionStatus: 'SUCCEEDED', verificationStatus: 'PASS' },
        reconcile: { status: 'RUNNING', executionStatus: 'RUNNING' },
      }[action]
      enTasks[current.taskId] = { ...current, ...next }
      return { task: enTasks[current.taskId] }
    }
    throw new Error(`unexpected request ${entry.method} ${path}`)
  })

  const driven = createDrivenBody({ fetchImpl: fake.fetch })
  const en = driven.dicts.en
  const actionButton = action => walk(driven.runner.tree, node => node.props?.['data-task-action'] === action)[0]
  const clickAction = async action => {
    const button = actionButton(action)
    assert.ok(button, `action button ${action} exists`)
    assert.equal(button.props.disabled, false, `${action} is enabled`)
    button.props.onClick()
    await driven.runner.settle()
  }

  driven.runner.flush()
  assert.ok(textOf(driven.runner.tree).includes(en.loading))
  assert.ok(!textOf(driven.runner.tree).includes(en.noTasks), 'loading never claims an empty result')
  fake.calls.find(entry => entry.url === '/intelligence/tasks').resolve({
    tasks: Object.values(enTasks).map(task => ({ ...task })),
  })
  await driven.runner.settle()

  const taskOneButton = walk(driven.runner.tree, node => node.type === 'button' && textOf(node).includes('task-1'))[0]
  taskOneButton.props.onClick()
  await driven.runner.settle()

  const rendered = textOf(driven.runner.tree)
  assert.ok(rendered.includes(en.statusRunning))
  assert.ok(rendered.includes('25% (1/4)'))
  assert.ok(rendered.includes('1.25 USD'))
  assert.ok(rendered.includes('First objective'), 'objective { text } renders its text')
  assert.ok(!rendered.includes('[object Object]'), 'no [object Object] appears in task detail')
  assert.ok(rendered.includes('Actual research text'))
  assert.ok(rendered.includes('Block body text'))
  assert.ok(rendered.includes('"confidence": 0.9'))
  assert.ok(rendered.includes('"findings"'))
  assert.ok(rendered.includes(en.outputUnavailable), 'null output shows unavailable state')
  assert.ok(rendered.includes('artifact-real-1'))
  assert.ok(rendered.includes('draft (RUNNING)'))
  assert.ok(rendered.includes('agent-alpha, agent-beta'))
  assert.ok(rendered.includes('node.succeeded'))
  assert.ok(rendered.includes('partial-warning'))
  assert.equal(actionButton('pause').props.disabled, false)
  assert.equal(actionButton('start').props.disabled, true)

  // Create-only via form submit posts start:false.
  walk(driven.runner.tree, node => node.type === 'textarea')[0].props.onChange({ target: { value: 'Draft only' } })
  driven.runner.flush()
  walk(driven.runner.tree, node => node.type === 'form')[0].props.onSubmit({ preventDefault() {} })
  await driven.runner.settle()
  const createPosts = () => fake.calls.filter(entry => entry.method === 'POST' && entry.parsed.pathname === '/intelligence/tasks')
  assert.deepEqual(createPosts().at(-1).body, { objective: 'Draft only', start: false, sessionId: 'session-current' })
  assert.equal(actionButton('start').props.disabled, false, 'created READY task enables Start')
  assert.equal(actionButton('pause').props.disabled, true)

  // READY start -> RUNNING.
  await clickAction('start')
  assert.equal(postState.lastAction, 'start')
  assert.equal(actionButton('pause').props.disabled, false)
  assert.equal(actionButton('resume').props.disabled, true)

  // RUNNING pause -> PAUSED -> resume -> RUNNING.
  await clickAction('pause')
  assert.equal(actionButton('resume').props.disabled, false)
  assert.equal(actionButton('pause').props.disabled, true)
  assert.equal(actionButton('cancel').props.disabled, false)
  await clickAction('resume')
  assert.equal(actionButton('pause').props.disabled, false)

  // Create+execute button posts start:true, then cancel READY-capable control.
  walk(driven.runner.tree, node => node.type === 'textarea')[0].props.onChange({ target: { value: 'Investigate latency' } })
  driven.runner.flush()
  findButton(driven.runner.tree, en.createAndStartTask).props.onClick()
  await driven.runner.settle()
  assert.deepEqual(createPosts().at(-1).body, { objective: 'Investigate latency', start: true, sessionId: 'session-current' })
  assert.ok(textOf(driven.runner.tree).includes('Investigate latency'), 'created task is selected and objective text rendered')
  assert.equal(actionButton('start').props.disabled, false, 'created start task inspected as READY in mock')

  // Cancel a READY task -> CANCELLED permits restart, never retry.
  await clickAction('cancel')
  assert.equal(actionButton('retry').props.disabled, true)
  assert.equal(actionButton('restart').props.disabled, false)
  assert.equal(actionButton('start').props.disabled, true)
  enTasks['task-3'] = { ...enTasks['task-3'], status: 'FAILED', executionStatus: 'FAILED', availableActions: { retry: true } }
  findButton(driven.runner.tree, en.refresh).props.onClick()
  await driven.runner.settle()
  await clickAction('retry')
  assert.equal(actionButton('pause').props.disabled, false)

  // Illegal click handler invocation is also a no-op while RUNNING (retry is disabled).
  assert.equal(actionButton('retry').props.disabled, true)
  const retryPostsBefore = fake.calls.filter(entry => entry.parsed.pathname === '/intelligence/tasks/retry').length
  actionButton('retry').props.onClick()
  await driven.runner.settle(1)
  assert.equal(fake.calls.filter(entry => entry.parsed.pathname === '/intelligence/tasks/retry').length, retryPostsBefore, 'disabled retry handler sends no POST')

  // Force FAILED verification failure -> repair enabled, reverify on completed PASS.
  enTasks['task-3'] = {
    ...enTasks['task-3'], status: 'FAILED', executionStatus: 'SUCCEEDED', verificationStatus: 'FAIL', availableActions: { repair: true, reverify: true },
    failure: { category: 'check-failed', retryable: true },
  }
  findButton(driven.runner.tree, en.refresh).props.onClick()
  await driven.runner.settle()
  assert.equal(actionButton('repair').props.disabled, false)
  assert.equal(actionButton('retry').props.disabled, true)
  assert.equal(actionButton('reverify').props.disabled, false)
  assert.equal(actionButton('start').props.disabled, true)
  assert.ok(textOf(driven.runner.tree).includes('check-failed'))
  assert.ok(!textOf(driven.runner.tree).includes('[object Object]'))

  for (const entry of fake.calls.filter(item => !item.settled)) entry.resolve({ tasks: [] })
  driven.runner.unmount()
})

test('Task creation passes trusted sessionId from props and disables create+execute without one', async () => {
  const makeFetch = () => createFakeFetch(entry => {
    const path = entry.parsed.pathname
    if (path === '/intelligence/tasks' && entry.method === 'GET') return { tasks: [] }
    if (path === '/intelligence/tasks' && entry.method === 'POST') {
      const id = entry.body.start ? 'created-run' : 'created-only'
      return { task: { taskId: id, status: 'READY', objective: { text: entry.body.objective } } }
    }
    if (path === '/intelligence/tasks/inspect') {
      const taskId = entry.parsed.searchParams.get('taskId')
      return { task: { taskId, status: 'READY', objective: { text: taskId } } }
    }
    throw new Error(`unexpected request ${entry.method} ${path}`)
  })
  const createPosts = fake => fake.calls.filter(entry => entry.method === 'POST' && entry.parsed.pathname === '/intelligence/tasks')

  const standard = makeFetch()
  const body1 = createDrivenBody({ fetchImpl: standard.fetch, sessionId: 'session-slot' })
  body1.runner.flush()
  await body1.runner.settle()
  assert.equal(textOf(body1.runner.tree).includes(body1.dicts.en.createNeedsSession), false)
  walk(body1.runner.tree, node => node.type === 'textarea')[0].props.onChange({ target: { value: 'With slot session' } })
  body1.runner.flush()
  walk(body1.runner.tree, node => node.type === 'form')[0].props.onSubmit({ preventDefault() {} })
  await body1.runner.settle()
  assert.deepEqual(createPosts(standard).at(-1).body, { objective: 'With slot session', start: false, sessionId: 'session-slot' })
  walk(body1.runner.tree, node => node.type === 'textarea')[0].props.onChange({ target: { value: 'Run with session' } })
  body1.runner.flush()
  findButton(body1.runner.tree, body1.dicts.en.createAndStartTask).props.onClick()
  await body1.runner.settle()
  assert.deepEqual(createPosts(standard).at(-1).body, { objective: 'Run with session', start: true, sessionId: 'session-slot' })
  body1.runner.unmount()

  for (const [extraProps, expectedSessionId] of [
    [{ session: { id: 'session-obj' } }, 'session-obj'],
    [{ currentSessionId: 'session-current-prop' }, 'session-current-prop'],
  ]) {
    const fake = makeFetch()
    const body = createDrivenBody({ fetchImpl: fake.fetch, sessionId: null, extraProps })
    body.runner.flush()
    await body.runner.settle()
    walk(body.runner.tree, node => node.type === 'textarea')[0].props.onChange({ target: { value: 'Fallback session' } })
    body.runner.flush()
    findButton(body.runner.tree, body.dicts.en.createAndStartTask).props.onClick()
    await body.runner.settle()
    assert.deepEqual(createPosts(fake).at(-1).body, { objective: 'Fallback session', start: true, sessionId: expectedSessionId })
    body.runner.unmount()
  }

  const noSessionFetch = makeFetch()
  const noSession = createDrivenBody({ fetchImpl: noSessionFetch.fetch, sessionId: null })
  noSession.runner.flush()
  await noSession.runner.settle()
  walk(noSession.runner.tree, node => node.type === 'textarea')[0].props.onChange({ target: { value: 'No session draft' } })
  noSession.runner.flush()
  assert.equal(findButton(noSession.runner.tree, noSession.dicts.en.createTask).props.disabled, false, 'create-only stays enabled without sessionId')
  assert.equal(findButton(noSession.runner.tree, noSession.dicts.en.createAndStartTask).props.disabled, true, 'create+execute disabled without sessionId')
  assert.ok(textOf(noSession.runner.tree).includes(noSession.dicts.en.createNeedsSession))
  findButton(noSession.runner.tree, noSession.dicts.en.createAndStartTask).props.onClick()
  await noSession.runner.settle(1)
  assert.equal(createPosts(noSessionFetch).length, 0, 'programmatic create+execute click sends nothing without sessionId')
  walk(noSession.runner.tree, node => node.type === 'form')[0].props.onSubmit({ preventDefault() {} })
  await noSession.runner.settle()
  assert.deepEqual(createPosts(noSessionFetch).map(entry => entry.body), [{ objective: 'No session draft', start: false }])
  noSession.runner.unmount()

  const zhFetch = makeFetch()
  const zhTranslator = translatorFrom(noSession.dicts.zh)
  const zhBody = createDrivenBody({
    fetchImpl: zhFetch.fetch, sessionId: null,
    t: zhTranslator,
  })
  zhBody.runner.flush()
  await zhBody.runner.settle()
  walk(zhBody.runner.tree, node => node.type === 'textarea')[0].props.onChange({ target: { value: '中文目标' } })
  zhBody.runner.flush()
  assert.ok(textOf(zhBody.runner.tree).includes(zhBody.dicts.zh.createNeedsSession), 'zh create session hint renders')
  zhBody.runner.unmount()
})

test('Reconcile form appears only for UNKNOWN nodes and requires explicit node, outcome and SUCCEEDED content', async () => {
  let allSettled = false
  const taskRecord = () => ({
    taskId: 'task-u', status: allSettled ? 'RUNNING' : 'UNKNOWN', executionStatus: allSettled ? 'RUNNING' : 'UNKNOWN',
    nodes: allSettled ? [{ nodeId: 'ok-node', status: 'SUCCEEDED' }] : [
      { nodeId: 'ok-node', status: 'SUCCEEDED' },
      { nodeId: 'u-1', status: 'UNKNOWN', nodeRunId: 'nr-1' },
      { nodeId: 'u-2', status: 'UNKNOWN', nodeRunId: 'nr-2' },
    ],
  })
  const fake = createFakeFetch(entry => {
    const path = entry.parsed.pathname
    if (path === '/intelligence/tasks' && entry.method === 'GET') return { tasks: [{ taskId: 'task-u', status: 'UNKNOWN' }] }
    if (path === '/intelligence/tasks/inspect') return { task: taskRecord() }
    if (path === '/intelligence/tasks/reconcile' && entry.method === 'POST') {
      assert.ok(entry.body.nodeId)
      assert.ok(['SUCCEEDED', 'FAILED', 'CANCELLED', 'UNKNOWN'].includes(entry.body.outcome?.status))
      if (entry.body.outcome.status === 'SUCCEEDED') {
        assert.ok(entry.body.outcome.text !== undefined || entry.body.outcome.structured !== undefined, 'SUCCEEDED carries real content')
      }
      return { task: taskRecord() }
    }
    throw new Error(`unexpected request ${entry.method} ${path}`)
  })
  const { runner, dicts } = createDrivenBody({ fetchImpl: fake.fetch })
  const en = dicts.en
  runner.flush()
  await runner.settle()
  walk(runner.tree, node => node.type === 'button' && textOf(node).includes('task-u'))[0].props.onClick()
  await runner.settle()

  assert.equal(walk(runner.tree, node => node.props?.['data-task-action'] === 'reconcile').length, 0, 'no generic taskId-only reconcile button')
  const reconcileForm = () => walk(runner.tree, node => node.props?.['data-reconcile-form'] === 'true')[0]
  assert.ok(reconcileForm(), 'reconcile form shown for UNKNOWN nodes')
  const nodeOptions = () => walk(walk(reconcileForm(), node => node.type === 'select')[0], node => node.type === 'option').map(node => node.props.value)
  assert.deepEqual(nodeOptions(), ['', 'u-1', 'u-2'], 'only UNKNOWN nodes offered for reconciliation')
  const reconcilePosts = () => fake.calls.filter(entry => entry.method === 'POST' && entry.parsed.pathname === '/intelligence/tasks/reconcile')

  const setField = (ariaLabel, value) => {
    const field = walk(reconcileForm(), node => node.props?.['aria-label'] === ariaLabel)[0]
    field.props.onChange({ target: { value } })
    runner.flush()
  }
  const submitForm = async () => {
    reconcileForm().props.onSubmit({ preventDefault() {} })
    await runner.settle()
  }

  assert.equal(findButton(reconcileForm(), en.reconcileTask).props.disabled, true)
  await submitForm()
  assert.equal(reconcilePosts().length, 0)

  setField(en.reconcileSelectNode, 'u-1')
  assert.equal(findButton(reconcileForm(), en.reconcileTask).props.disabled, true, 'outcome still unchosen')
  setField(en.reconcileOutcomeLabel, 'SUCCEEDED')
  assert.equal(findButton(reconcileForm(), en.reconcileTask).props.disabled, true, 'SUCCEEDED blocked without actual result content')
  assert.ok(textOf(reconcileForm()).includes(en.reconcileRequiresContent))
  await submitForm()
  assert.equal(reconcilePosts().length, 0, 'never fabricates a SUCCEEDED result')

  setField(en.reconcileResultLabel, 'Observed stdout from worker log')
  assert.equal(findButton(reconcileForm(), en.reconcileTask).props.disabled, false)
  await submitForm()
  assert.equal(reconcilePosts().length, 1)
  assert.deepEqual(reconcilePosts()[0].body, {
    taskId: 'task-u', nodeId: 'u-1', outcome: { status: 'SUCCEEDED', text: 'Observed stdout from worker log' },
    nodeRunId: 'nr-1',
  })
  assert.equal(findButton(reconcileForm(), en.reconcileTask).props.disabled, true, 'form resets after successful reconcile')

  setField(en.reconcileSelectNode, 'u-2')
  setField(en.reconcileOutcomeLabel, 'SUCCEEDED')
  setField(en.reconcileResultLabel, '{"answer":42,"verified":true}')
  setField(en.reconcileAttemptIdLabel, 'att-7')
  setField(en.reconcileNodeRunIdLabel, 'nr-2')
  await submitForm()
  assert.deepEqual(reconcilePosts().at(-1).body, {
    taskId: 'task-u', nodeId: 'u-2',
    outcome: { status: 'SUCCEEDED', structured: { answer: 42, verified: true } },
    attemptId: 'att-7', nodeRunId: 'nr-2',
  })

  setField(en.reconcileSelectNode, 'u-1')
  setField(en.reconcileOutcomeLabel, 'FAILED')
  assert.equal(findButton(reconcileForm(), en.reconcileTask).props.disabled, false, 'non-SUCCEEDED outcome allows empty text')
  await submitForm()
  assert.deepEqual(reconcilePosts().at(-1).body, {
    taskId: 'task-u', nodeId: 'u-1', outcome: { status: 'FAILED' },
    nodeRunId: 'nr-1',
  })

  allSettled = true
  findButton(runner.tree, en.refresh).props.onClick()
  await runner.settle()
  assert.equal(walk(runner.tree, node => node.props?.['data-reconcile-form'] === 'true').length, 0, 'reconcile form hidden without UNKNOWN nodes')
  runner.unmount()
})

test('Memory explicit save, pin/unpin and history send exact scoped payloads, refresh on success and handle unavailable', async () => {
  let allRecords = [
    { id: 'p-1', layer: 'personal', content: 'Personal alpha', access: { pinned: false } },
    { id: 'tk-1', layer: 'task', taskId: 'task-1', content: 'Task alpha', access: { taskId: 'task-1', pinned: false } },
    { id: 'w-1', layer: 'working', content: 'Working alpha', access: { sessionId: 'session-task-1', pinned: false }, provenance: { sessionId: 'session-task-1' } },
  ]
  let seq = 0
  let saveUnavailable = false
  let historyUnavailable = false
  let holdHistory = false
  const fake = createFakeFetch(entry => {
    const path = entry.parsed.pathname
    if (path === '/intelligence/tasks' && entry.method === 'GET') return { tasks: [{ taskId: 'task-1', status: 'READY' }] }
    if (path === '/intelligence/tasks/inspect') return { task: { taskId: 'task-1', status: 'READY', sessionId: 'session-task-1' } }
    if (path === '/intelligence/memory' && entry.method === 'GET') {
      const layer = entry.parsed.searchParams.get('layer')
      return { available: true, records: allRecords.filter(record => record.layer === layer) }
    }
    if (path === '/intelligence/memory/save' && entry.method === 'POST') {
      if (saveUnavailable) return { __httpStatus: 503, body: { available: false, status: 'unavailable', error: 'Memory knowledge unavailable' } }
      assert.ok(!('owner' in entry.body) && !('access' in entry.body))
      const record = {
        id: `saved-${++seq}`, layer: entry.body.layer, content: entry.body.content, tags: entry.body.tags || [],
        access: {
          pinned: false,
          ...(entry.body.taskId ? { taskId: entry.body.taskId } : {}),
          ...(entry.body.sessionId ? { sessionId: entry.body.sessionId } : {}),
        },
      }
      allRecords.push(record)
      return { record }
    }
    if (path === '/intelligence/memory/pin' && entry.method === 'POST') {
      assert.equal(typeof entry.body.pinned, 'boolean')
      assert.ok(!('owner' in entry.body) && !('access' in entry.body))
      const index = allRecords.findIndex(record => record.id === entry.body.id)
      assert.ok(index >= 0)
      allRecords[index] = { ...allRecords[index], access: { ...allRecords[index].access, pinned: entry.body.pinned } }
      return { record: allRecords[index] }
    }
    if (path === '/intelligence/memory/history' && entry.method === 'GET') {
      assert.equal(entry.parsed.searchParams.get('owner'), null)
      if (holdHistory) return HANDLED
      if (historyUnavailable) return { __httpStatus: 503, body: { available: false, status: 'unavailable', error: 'Memory knowledge unavailable' } }
      const id = entry.parsed.searchParams.get('id')
      const current = allRecords.find(record => record.id === id)
      return { records: current ? [{ ...current, id: `${id}-older`, content: `${current.content} (older version)` }, current] : [] }
    }
    if (path === '/intelligence/settings') return { settings: {}, capabilities: {} }
    throw new Error(`unexpected request ${entry.method} ${path}`)
  })
  const { runner, dicts } = createDrivenBody({ fetchImpl: fake.fetch })
  const en = dicts.en
  runner.flush()
  await runner.settle()
  findButton(runner.tree, en.navMemory).props.onClick()
  await runner.settle()

  const memoryGets = () => fake.calls.filter(entry => entry.method === 'GET' && entry.parsed.pathname === '/intelligence/memory').length
  const savePosts = () => fake.calls.filter(entry => entry.method === 'POST' && entry.parsed.pathname === '/intelligence/memory/save')
  const pinPosts = () => fake.calls.filter(entry => entry.method === 'POST' && entry.parsed.pathname === '/intelligence/memory/pin')
  const setInputByLabel = (label, value) => {
    walk(runner.tree, node => node.props?.['aria-label'] === label)[0].props.onChange({ target: { value } })
    runner.flush()
  }
  const submitSaveForm = async () => {
    walk(runner.tree, node => node.props?.['data-memory-save-form'] === 'true')[0].props.onSubmit({ preventDefault() {} })
    await runner.settle()
  }

  // Personal save (no id/tags? -> exact body with tags), pin/unpin and history.
  await submitMemorySearch(runner, 'alpha')
  setInputByLabel(en.memoryNewContentLabel, 'Saved explicitly')
  setInputByLabel(en.memoryTagsLabel, 'one, two')
  await submitSaveForm()
  assert.deepEqual(savePosts()[0].body, { layer: 'personal', content: 'Saved explicitly', tags: ['one', 'two'] })
  assert.equal(memoryGets(), 2, 'successful save refreshes current search')
  assert.equal(walk(runner.tree, node => node.props?.['aria-label'] === en.memoryNewContentLabel)[0].props.value, '', 'content draft cleared after save')
  assert.ok(textOf(runner.tree).includes('Saved explicitly'), 'refreshed results contain the new record')

  findButton(findMemoryCard(runner.tree, 'p-1'), en.memoryPin).props.onClick()
  await runner.settle()
  assert.deepEqual(pinPosts()[0].body, { id: 'p-1', layer: 'personal', pinned: true })
  assert.ok(textOf(findMemoryCard(runner.tree, 'p-1')).includes(en.memoryPinnedLabel))
  findButton(findMemoryCard(runner.tree, 'p-1'), en.memoryUnpin).props.onClick()
  await runner.settle()
  assert.deepEqual(pinPosts().at(-1).body, { id: 'p-1', layer: 'personal', pinned: false })

  findButton(findMemoryCard(runner.tree, 'p-1'), en.memoryHistoryButton).props.onClick()
  await runner.settle()
  const personalHistoryGet = fake.calls.filter(entry => entry.parsed.pathname === '/intelligence/memory/history').at(-1)
  assert.equal(personalHistoryGet.parsed.searchParams.get('id'), 'p-1')
  assert.equal(personalHistoryGet.parsed.searchParams.get('layer'), 'personal')
  assert.ok(textOf(walk(runner.tree, node => node.props?.['data-memory-history'] === 'p-1')[0]).includes('Personal alpha (older version)'))
  findButton(walk(runner.tree, node => node.props?.['data-memory-history'] === 'p-1')[0], en.memoryHistoryClose).props.onClick()
  runner.flush()
  assert.equal(walk(runner.tree, node => node.props?.['data-memory-history']).length, 0)

  // Unavailable save shows explicit service error and does not refresh search.
  saveUnavailable = true
  const getsBeforeUnavailableSave = memoryGets()
  setInputByLabel(en.memoryNewContentLabel, 'Should fail cleanly')
  await submitSaveForm()
  assert.equal(memoryGets(), getsBeforeUnavailableSave)
  assert.ok(walk(runner.tree, node => node.props?.role === 'alert').some(node => textOf(node).includes('503') && textOf(node).includes('Memory knowledge unavailable')))
  assert.equal(walk(runner.tree, node => node.props?.['aria-label'] === en.memoryNewContentLabel)[0].props.value, 'Should fail cleanly', 'failed save keeps draft')
  saveUnavailable = false
  setInputByLabel(en.memoryNewContentLabel, '')

  historyUnavailable = true
  findButton(findMemoryCard(runner.tree, 'p-1'), en.memoryHistoryButton).props.onClick()
  await runner.settle()
  assert.equal(walk(runner.tree, node => node.props?.['data-memory-history'] === 'p-1').length, 1)
  assert.ok(walk(walk(runner.tree, node => node.props?.['data-memory-history'] === 'p-1')[0], node => node.props?.role === 'alert').some(node => textOf(node).includes('503')))
  findButton(walk(runner.tree, node => node.props?.['data-memory-history'] === 'p-1')[0], en.memoryHistoryClose).props.onClick()
  runner.flush()
  historyUnavailable = false

  // Task layer operations carry taskId.
  findButton(runner.tree, en.navTasks).props.onClick()
  await runner.settle()
  walk(runner.tree, node => node.type === 'button' && textOf(node).includes('task-1'))[0].props.onClick()
  await runner.settle()
  findButton(runner.tree, en.navMemory).props.onClick()
  await runner.settle()
  walk(runner.tree, node => node.type === 'select')[0].props.onChange({ target: { value: 'task' } })
  runner.flush()
  await submitMemorySearch(runner, 'alpha')
  setInputByLabel(en.memoryNewContentLabel, 'Task saved')
  await submitSaveForm()
  assert.deepEqual(savePosts().at(-1).body, { layer: 'task', content: 'Task saved', taskId: 'task-1' })
  findButton(findMemoryCard(runner.tree, 'tk-1'), en.memoryPin).props.onClick()
  await runner.settle()
  assert.deepEqual(pinPosts().at(-1).body, { id: 'tk-1', layer: 'task', taskId: 'task-1', pinned: true })
  findButton(findMemoryCard(runner.tree, 'tk-1'), en.memoryHistoryButton).props.onClick()
  await runner.settle()
  const taskHistoryGet = fake.calls.filter(entry => entry.parsed.pathname === '/intelligence/memory/history').at(-1)
  assert.equal(taskHistoryGet.parsed.searchParams.get('taskId'), 'task-1')
  findButton(walk(runner.tree, node => node.props?.['data-memory-history'] === 'tk-1')[0], en.memoryHistoryClose).props.onClick()
  runner.flush()

  // Working layer operations carry sessionId; history aborts on section switch.
  walk(runner.tree, node => node.type === 'select')[0].props.onChange({ target: { value: 'working' } })
  runner.flush()
  await submitMemorySearch(runner, 'alpha')
  setInputByLabel(en.memoryNewContentLabel, 'Working saved')
  await submitSaveForm()
  assert.deepEqual(savePosts().at(-1).body, { layer: 'working', content: 'Working saved', sessionId: 'session-task-1' })
  findButton(findMemoryCard(runner.tree, 'w-1'), en.memoryPin).props.onClick()
  await runner.settle()
  assert.deepEqual(pinPosts().at(-1).body, { id: 'w-1', layer: 'working', sessionId: 'session-task-1', pinned: true })

  holdHistory = true
  findButton(findMemoryCard(runner.tree, 'w-1'), en.memoryHistoryButton).props.onClick()
  await runner.settle(1)
  const pendingHistory = fake.calls.filter(entry => entry.parsed.pathname === '/intelligence/memory/history').at(-1)
  assert.equal(pendingHistory.signal.aborted, false)
  findButton(runner.tree, en.navSettings).props.onClick()
  await runner.settle()
  assert.equal(pendingHistory.signal.aborted, true, 'leaving Memory aborts in-flight history GET')
  runner.unmount()

  // Working save/pin/history blocked entirely without selected task sessionId.
  const bareFetch = createFakeFetch(entry => {
    if (entry.parsed.pathname === '/intelligence/tasks') return { tasks: [] }
    if (entry.parsed.pathname === '/intelligence/memory' && entry.method === 'GET') return { available: true, records: [] }
    throw new Error(`unexpected request ${entry.method} ${entry.parsed.pathname}`)
  })
  const bare = createDrivenBody({ fetchImpl: bareFetch.fetch })
  bare.runner.flush()
  await bare.runner.settle()
  findButton(bare.runner.tree, en.navMemory).props.onClick()
  await bare.runner.settle()
  walk(bare.runner.tree, node => node.type === 'select')[0].props.onChange({ target: { value: 'working' } })
  bare.runner.flush()
  assert.equal(findButton(bare.runner.tree, en.memorySaveNew).props.disabled, true)
  assert.ok(textOf(bare.runner.tree).includes(en.workingScopeNeedsSession))
  walk(bare.runner.tree, node => node.props?.['data-memory-save-form'] === 'true')[0].props.onSubmit({ preventDefault() {} })
  await bare.runner.settle(1)
  assert.equal(bareFetch.calls.filter(entry => entry.method !== 'GET').length, 0, 'no working memory write without sessionId')
  bare.runner.unmount()
})

test('Working memory search requires selected task sessionId, prefers detail sessionId and never searches without it', async () => {
  let holdNextInspect = false
  const fake = createFakeFetch(entry => {
    const path = entry.parsed.pathname
    if (path === '/intelligence/tasks' && entry.method === 'GET') {
      return { tasks: [{ taskId: 'task-sess', status: 'READY' }, { taskId: 'task-nosess', status: 'READY' }] }
    }
    if (path === '/intelligence/tasks/inspect') {
      if (holdNextInspect) return HANDLED
      const taskId = entry.parsed.searchParams.get('taskId')
      return { task: { taskId, status: 'READY', objective: { text: taskId }, sessionId: taskId === 'task-sess' ? 'session-xyz' : null } }
    }
    if (path === '/intelligence/memory' && entry.method === 'GET') return { available: true, records: [] }
    throw new Error(`unexpected request ${entry.method} ${path}`)
  })
  const { runner, dicts } = createDrivenBody({ fetchImpl: fake.fetch })
  const en = dicts.en
  runner.flush()
  await runner.settle()

  findButton(runner.tree, en.navMemory).props.onClick()
  await runner.settle()
  walk(runner.tree, node => node.type === 'select')[0].props.onChange({ target: { value: 'working' } })
  runner.flush()
  const queryInput = walk(runner.tree, node => node.type === 'input' && node.props?.type === 'text')[0]
  queryInput.props.onChange({ target: { value: 'scratch note' } })
  runner.flush()
  const searchButton = findButton(runner.tree, en.searchMemory)
  assert.equal(searchButton.props.disabled, true, 'working search disabled without a selected sessionId')
  assert.ok(textOf(runner.tree).includes(en.selectTaskForWorkingMemory))
  walk(runner.tree, node => node.type === 'form')[0].props.onSubmit({ preventDefault() {} })
  await runner.settle(1)
  assert.equal(fake.calls.filter(entry => entry.parsed.pathname === '/intelligence/memory').length, 0, 'no working search issued without sessionId')

  // Select task with sessionId in Tasks, then return to Memory working layer.
  findButton(runner.tree, en.navTasks).props.onClick()
  await runner.settle()
  walk(runner.tree, node => node.type === 'button' && textOf(node).includes('task-sess'))[0].props.onClick()
  await runner.settle()
  findButton(runner.tree, en.navMemory).props.onClick()
  await runner.settle()
  assert.equal(findButton(runner.tree, en.searchMemory).props.disabled, false)
  assert.ok(!textOf(runner.tree).includes(en.selectTaskForWorkingMemory))
  walk(runner.tree, node => node.type === 'form')[0].props.onSubmit({ preventDefault() {} })
  await runner.settle()
  const memoryGets = () => fake.calls.filter(entry => entry.parsed.pathname === '/intelligence/memory' && entry.method === 'GET')
  assert.equal(memoryGets().length, 1)
  assert.equal(memoryGets()[0].parsed.searchParams.get('layer'), 'working')
  assert.equal(memoryGets()[0].parsed.searchParams.get('sessionId'), 'session-xyz')

  // Select task without sessionId; even while inspect is pending, stale sessionId is not reused.
  holdNextInspect = true
  findButton(runner.tree, en.navTasks).props.onClick()
  await runner.settle()
  walk(runner.tree, node => node.type === 'button' && textOf(node).includes('task-nosess'))[0].props.onClick()
  runner.flush()
  findButton(runner.tree, en.navMemory).props.onClick()
  runner.flush()
  assert.equal(findButton(runner.tree, en.searchMemory).props.disabled, true, 'stale sessionId from previous task is not used')
  walk(runner.tree, node => node.type === 'form')[0].props.onSubmit({ preventDefault() {} })
  await runner.settle(1)
  assert.equal(memoryGets().length, 1)
  for (const entry of fake.calls.filter(item => !item.settled)) entry.resolve({ task: { taskId: 'task-nosess', status: 'READY', sessionId: null } })
  await runner.settle()
  assert.equal(findButton(runner.tree, en.searchMemory).props.disabled, true)
  runner.unmount()
})

test('Artifacts support lazy authorized preview with real content, unavailable and error states, and abort on switch', async () => {
  const fake = createFakeFetch(entry => {
    const path = entry.parsed.pathname
    if (path === '/intelligence/tasks' && entry.method === 'GET') return { tasks: [] }
    if (path === '/intelligence/tasks/artifacts') {
      return {
        artifacts: [
          { taskId: 'task-1', nodeId: 'n1', artifactId: 'art-1' },
          { taskId: 'task-1', nodeId: 'n2', artifactId: 'art-unavailable' },
          { taskId: 'task-1', nodeId: 'n3', artifactId: 'art-denied' },
          { taskId: 'task-1', nodeId: 'n4', artifactId: 'art-slow' },
        ],
      }
    }
    if (path === '/intelligence/tasks/artifact' && entry.method === 'GET') {
      const artifactId = entry.parsed.searchParams.get('artifactId')
      if (artifactId === 'art-1') return { artifact: { artifactId, value: { text: 'Stored artifact text', structured: { rows: 3 } } } }
      if (artifactId === 'art-unavailable') return { artifact: { artifactId, available: false, value: null } }
      if (artifactId === 'art-denied') return { __httpStatus: 403, body: { error: 'Access denied' } }
      if (artifactId === 'art-slow') return HANDLED
      return { __httpStatus: 404, body: { error: 'Not found' } }
    }
    if (path === '/intelligence/settings') return { settings: {}, capabilities: {} }
    throw new Error(`unexpected request ${entry.method} ${path}`)
  })
  const { runner, dicts } = createDrivenBody({ fetchImpl: fake.fetch })
  const en = dicts.en
  runner.flush()
  await runner.settle()
  findButton(runner.tree, en.navArtifacts).props.onClick()
  await runner.settle()

  const previewGets = () => fake.calls.filter(entry => entry.parsed.pathname === '/intelligence/tasks/artifact')
  assert.equal(previewGets().length, 0, 'artifact content is never fetched automatically')
  assert.equal(fake.calls.filter(entry => entry.parsed.pathname === '/intelligence/tasks/artifacts').length, 1)

  const clickPreview = async artifactId => {
    const card = walk(runner.tree, node => node.props?.['data-artifact-id'] === artifactId)[0]
    assert.ok(card, `artifact card ${artifactId} exists`)
    findButton(card, en.previewArtifact).props.onClick()
    await runner.settle()
  }

  await clickPreview('art-1')
  assert.equal(previewGets().length, 1)
  assert.equal(previewGets()[0].parsed.searchParams.get('taskId'), 'task-1')
  assert.equal(previewGets()[0].parsed.searchParams.get('artifactId'), 'art-1')
  assert.ok(textOf(runner.tree).includes('Stored artifact text'))
  assert.ok(textOf(runner.tree).includes('"rows": 3'))
  assert.ok(!textOf(runner.tree).includes('[object Object]'))

  await clickPreview('art-unavailable')
  assert.ok(textOf(runner.tree).includes(en.artifactUnavailable))
  assert.ok(!textOf(runner.tree).includes('Stored artifact text'))

  await clickPreview('art-denied')
  assert.ok(walk(runner.tree, node => node.props?.role === 'alert').some(node => textOf(node).includes('403')))

  await clickPreview('art-slow')
  const slowCall = previewGets().at(-1)
  assert.equal(slowCall.signal.aborted, false)
  findButton(runner.tree, en.navSettings).props.onClick()
  await runner.settle()
  assert.equal(slowCall.signal.aborted, true, 'leaving Artifacts aborts pending preview fetch')

  findButton(runner.tree, en.navArtifacts).props.onClick()
  await runner.settle()
  await clickPreview('art-1')
  assert.ok(textOf(runner.tree).includes('Stored artifact text'))
  runner.unmount()
})

test('Artifacts, explicit Memory search, Settings diagnostics and switch abort cleanup work without auto Memory access', async () => {
  const fake = createFakeFetch(entry => {
    const path = entry.parsed.pathname
    if (path === '/intelligence/tasks' && entry.method === 'GET') {
      return { tasks: [{ taskId: 'task-1', status: 'PAUSED', progress: { finished: 2, total: 5, ratio: 0.4 }, resources: {} }] }
    }
    if (path === '/intelligence/tasks/inspect') {
      return { task: { taskId: 'task-1', status: 'PAUSED', objective: 'Inspect me', progress: { finished: 2, total: 5, ratio: 0.4 }, resources: {} } }
    }
    if (path === '/intelligence/tasks/artifacts') return { artifacts: [{ taskId: 'task-1', nodeId: 'node-1', artifactId: 'ref://artifact-1' }] }
    if (path === '/intelligence/memory') return HANDLED
    if (path === '/intelligence/settings') return { settings: { autoMemoryWrite: false }, capabilities: { tasks: true, memory: true } }
    if (path === '/intelligence/diagnostics') return { diagnostics: { taskId: 'task-1', cost: { knownAmount: 0.5 } } }
    throw new Error(`unexpected request ${entry.method} ${path}`)
  })
  const { runner, dicts } = createDrivenBody({ fetchImpl: fake.fetch })
  const en = dicts.en
  runner.flush()
  await runner.settle()

  findButton(runner.tree, en.navArtifacts).props.onClick()
  await runner.settle()
  assert.ok(textOf(runner.tree).includes('ref://artifact-1'))
  assert.ok(textOf(runner.tree).includes(en.artifactRef))

  findButton(runner.tree, en.navMemory).props.onClick()
  await runner.settle()
  assert.equal(fake.calls.filter(entry => entry.parsed.pathname === '/intelligence/memory').length, 0, 'Memory is not searched automatically')

  walk(runner.tree, node => node.type === 'input')[0].props.onChange({ target: { value: 'release plan' } })
  runner.flush()
  walk(runner.tree, node => node.type === 'select')[0].props.onChange({ target: { value: 'project' } })
  runner.flush()
  walk(runner.tree, node => node.type === 'form')[0].props.onSubmit({ preventDefault() {} })
  await runner.settle(1)
  const memoryCalls = fake.calls.filter(entry => entry.parsed.pathname === '/intelligence/memory')
  assert.equal(memoryCalls.length, 1)
  assert.equal(memoryCalls[0].method, 'GET')
  assert.equal(memoryCalls[0].parsed.searchParams.get('layer'), 'project')
  assert.equal(memoryCalls[0].parsed.searchParams.get('query'), 'release plan')
  assert.equal(memoryCalls[0].aborted, false)

  findButton(runner.tree, en.navSettings).props.onClick()
  await runner.settle()
  assert.equal(memoryCalls[0].aborted, true, 'leaving Memory aborts its in-flight search')
  assert.ok(!textOf(runner.tree).includes(en.noMemoryRecords))

  findButton(runner.tree, en.navTasks).props.onClick()
  await runner.settle()
  const taskButton = walk(runner.tree, node => node.type === 'button' && textOf(node).includes('task-1'))[0]
  taskButton.props.onClick()
  await runner.settle()
  findButton(runner.tree, en.navSettings).props.onClick()
  await runner.settle()
  assert.ok(textOf(runner.tree).includes('tasks: true'), 'Settings renders capability summary')
  assert.equal(fake.calls.filter(entry => entry.parsed.pathname === '/intelligence/diagnostics').length, 0, 'diagnostics stay lazy until expanded')

  findButton(runner.tree, en.advancedDiagnostics).props.onClick()
  await runner.settle()
  const diagCalls = fake.calls.filter(entry => entry.parsed.pathname === '/intelligence/diagnostics')
  assert.equal(diagCalls.length, 1)
  assert.equal(diagCalls[0].parsed.searchParams.get('taskId'), 'task-1')
  assert.ok(textOf(runner.tree).includes('knownAmount'))

  findButton(runner.tree, en.advancedDiagnostics).props.onClick()
  runner.flush()
  assert.ok(!textOf(runner.tree).includes('knownAmount'), 'advanced diagnostics can be collapsed')

  findButton(runner.tree, en.navArtifacts).props.onClick()
  await runner.settle(1)
  for (const entry of fake.calls.filter(item => !item.settled)) entry.resolve({ artifacts: [] })
  runner.unmount()
})

test('failed HTTP requests render localized error instead of success/empty, and unmount aborts pending reads', async () => {
  let holdTasks = true
  const fake = createFakeFetch(entry => {
    if (entry.parsed.pathname === '/intelligence/tasks') {
      if (holdTasks) return HANDLED
      return { __httpStatus: 403, body: { error: 'Owner access required' } }
    }
    return { task: { taskId: 'task-1', status: 'READY' } }
  })
  const { runner, dicts } = createDrivenBody({ fetchImpl: fake.fetch, t: null })
  runner.flush()
  const pendingList = fake.calls.find(entry => entry.parsed.pathname === '/intelligence/tasks')
  assert.equal(pendingList.signal.aborted, false)
  runner.unmount()
  assert.equal(pendingList.signal.aborted, true, 'unmount aborts in-flight task loading')

  holdTasks = false
  const errorDriven = createDrivenBody({ fetchImpl: fake.fetch })
  errorDriven.runner.flush()
  await errorDriven.runner.settle()
  const alerts = walk(errorDriven.runner.tree, node => node.props?.role === 'alert')
  assert.ok(alerts.length >= 1)
  assert.ok(textOf(alerts[0]).includes('403'))
  assert.ok(textOf(alerts[0]).includes(errorDriven.dicts.en.httpError.split('(')[0].trim()))
  assert.ok(!textOf(errorDriven.runner.tree).includes(dicts.en.noTasks))
  errorDriven.runner.unmount()
})

test('switching away from Tasks aborts an in-flight task control request', async () => {
  const fake = createFakeFetch(entry => {
    const path = entry.parsed.pathname
    if (path === '/intelligence/tasks') return { tasks: [{ taskId: 'task-1', status: 'RUNNING', progress: { finished: 1, total: 2, ratio: 0.5 }, resources: {} }] }
    if (path === '/intelligence/tasks/inspect') return { task: { taskId: 'task-1', status: 'RUNNING', progress: { finished: 1, total: 2, ratio: 0.5 }, resources: {} } }
    if (path === '/intelligence/tasks/pause') return HANDLED
    if (path === '/intelligence/settings') return { settings: {}, capabilities: {} }
    throw new Error(`unexpected request ${entry.method} ${path}`)
  })
  const { runner, dicts } = createDrivenBody({ fetchImpl: fake.fetch })
  runner.flush()
  await runner.settle()
  walk(runner.tree, node => node.type === 'button' && textOf(node).includes('task-1'))[0].props.onClick()
  await runner.settle()
  findButton(runner.tree, dicts.en.pause).props.onClick()
  await runner.settle(1)
  const pauseCall = fake.calls.find(entry => entry.parsed.pathname === '/intelligence/tasks/pause')
  assert.ok(pauseCall)
  assert.equal(pauseCall.signal.aborted, false)

  findButton(runner.tree, dicts.en.navSettings).props.onClick()
  await runner.settle()
  assert.equal(pauseCall.signal.aborted, true, 'section switch aborts pending task action')
  assert.ok(textOf(runner.tree).includes(dicts.en.capabilitiesTitle))
  runner.unmount()
})

test('Memory Edit Save and Delete click flows send exact payloads, omit forged owner and refresh only after success', async () => {
  const r1 = { id: 'mem-1', layer: 'project', content: 'Original one', taskId: 'task-direct', sessionId: 'session-direct', access: { owner: 'forged-record-owner' } }
  const r2 = { id: 'mem-2', layer: 'project', content: 'Original two', access: { owner: 'forged-access-owner', taskId: 'task-from-access', sessionId: 'session-from-access' } }
  let currentRecords = [r1, r2]
  let holdNextUpdate = false
  let nextUpdateFails = false
  let nextDeleteFails = false

  const fake = createFakeFetch(entry => {
    const path = entry.parsed.pathname
    if (path === '/intelligence/tasks' && entry.method === 'GET') return { tasks: [] }
    if (path === '/intelligence/memory' && entry.method === 'GET') return { available: true, records: currentRecords }
    if (path === '/intelligence/memory/update' && entry.method === 'POST') {
      if (nextUpdateFails) {
        nextUpdateFails = false
        return { __httpStatus: 403, body: { error: 'Owner access required' } }
      }
      if (holdNextUpdate) {
        holdNextUpdate = false
        return HANDLED
      }
      return { record: { ...currentRecords[0], content: entry.body.content } }
    }
    if (path === '/intelligence/memory/delete' && entry.method === 'POST') {
      if (nextDeleteFails) {
        nextDeleteFails = false
        return { __httpStatus: 400, body: { error: 'invalid request' } }
      }
      currentRecords = currentRecords.filter(record => record.id !== entry.body.id)
      return { deleted: true }
    }
    throw new Error(`unexpected request ${entry.method} ${path}`)
  })

  const { runner, dicts } = createDrivenBody({ fetchImpl: fake.fetch })
  const en = dicts.en
  runner.flush()
  await runner.settle()
  findButton(runner.tree, en.navMemory).props.onClick()
  await runner.settle()
  assert.equal(fake.calls.filter(entry => entry.parsed.pathname === '/intelligence/memory').length, 0)
  assert.equal(fake.calls.filter(entry => entry.method === 'POST').length, 0)

  walk(runner.tree, node => node.type === 'select')[0].props.onChange({ target: { value: 'project' } })
  runner.flush()
  await submitMemorySearch(runner, 'project query')
  const memoryGetCount = () => fake.calls.filter(entry => entry.parsed.pathname === '/intelligence/memory' && entry.method === 'GET').length
  const writePosts = () => fake.calls.filter(entry => entry.parsed.pathname.startsWith('/intelligence/memory/'))
  assert.equal(memoryGetCount(), 1)

  // Opening, editing and cancelling a draft never writes automatically.
  findButton(findMemoryCard(runner.tree, 'mem-1'), en.memoryEdit).props.onClick()
  runner.flush()
  let card = findMemoryCard(runner.tree, 'mem-1')
  let textarea = walk(card, node => node.type === 'textarea')[0]
  assert.equal(textarea.props.value, 'Original one')
  assert.ok(textOf(card).includes(en.memoryEditLabel))
  textarea.props.onChange({ target: { value: 'Discarded draft' } })
  runner.flush()
  findButton(findMemoryCard(runner.tree, 'mem-1'), en.memoryCancel).props.onClick()
  runner.flush()
  assert.equal(walk(findMemoryCard(runner.tree, 'mem-1'), node => node.type === 'textarea').length, 0)
  assert.ok(textOf(findMemoryCard(runner.tree, 'mem-1')).includes('Original one'))
  assert.equal(writePosts().length, 0, 'Edit and Cancel never issue a write request')

  // Hold update response to prove there is no optimistic success or early refresh.
  holdNextUpdate = true
  findButton(findMemoryCard(runner.tree, 'mem-1'), en.memoryEdit).props.onClick()
  runner.flush()
  walk(findMemoryCard(runner.tree, 'mem-1'), node => node.type === 'textarea')[0].props.onChange({ target: { value: 'Edited one' } })
  runner.flush()
  findButton(findMemoryCard(runner.tree, 'mem-1'), en.memorySave).props.onClick()
  await runner.settle(1)
  const updateCalls = fake.calls.filter(entry => entry.parsed.pathname === '/intelligence/memory/update')
  assert.equal(updateCalls.length, 1)
  assert.deepEqual(updateCalls[0].body, {
    id: 'mem-1', layer: 'project', content: 'Edited one', taskId: 'task-direct', sessionId: 'session-direct',
  })
  assert.equal(updateCalls[0].parsed.search, '', 'owner is never passed in query parameters')
  assert.equal(memoryGetCount(), 1, 'update does not refresh search results before success')
  assert.equal(walk(findMemoryCard(runner.tree, 'mem-1'), node => node.type === 'textarea')[0].props.value, 'Edited one', 'editor stays open until server success and refresh')

  currentRecords = [{ ...r1, content: 'Edited one' }, r2]
  updateCalls[0].resolve({ record: currentRecords[0] })
  await runner.settle()
  assert.equal(memoryGetCount(), 2, 'successful update refreshes the current search')
  assert.equal(walk(findMemoryCard(runner.tree, 'mem-1'), node => node.type === 'textarea').length, 0)
  assert.ok(textOf(findMemoryCard(runner.tree, 'mem-1')).includes('Edited one'))

  // Explicit Delete click posts scope and refreshes after success.
  const lastSearchGet = fake.calls.filter(entry => entry.parsed.pathname === '/intelligence/memory').at(-1)
  findButton(findMemoryCard(runner.tree, 'mem-2'), en.memoryDelete).props.onClick()
  await runner.settle()
  const deleteCalls = fake.calls.filter(entry => entry.parsed.pathname === '/intelligence/memory/delete')
  assert.equal(deleteCalls.length, 1)
  assert.deepEqual(deleteCalls[0].body, {
    id: 'mem-2', layer: 'project', taskId: 'task-from-access', sessionId: 'session-from-access',
  })
  assert.equal(memoryGetCount(), 3)
  const refreshedGet = fake.calls.filter(entry => entry.parsed.pathname === '/intelligence/memory').at(-1)
  assert.notEqual(refreshedGet, lastSearchGet)
  assert.equal(refreshedGet.parsed.searchParams.get('layer'), 'project')
  assert.equal(refreshedGet.parsed.searchParams.get('query'), 'project query')
  assert.equal(walk(runner.tree, node => node.props?.['data-memory-id'] === 'mem-2').length, 0, 'refreshed server data removes deleted record')

  // Failed update and delete show localized errors and do not trigger a search refresh.
  nextUpdateFails = true
  findButton(findMemoryCard(runner.tree, 'mem-1'), en.memoryEdit).props.onClick()
  runner.flush()
  walk(findMemoryCard(runner.tree, 'mem-1'), node => node.type === 'textarea')[0].props.onChange({ target: { value: 'Rejected edit' } })
  runner.flush()
  findButton(findMemoryCard(runner.tree, 'mem-1'), en.memorySave).props.onClick()
  await runner.settle()
  assert.equal(memoryGetCount(), 3, 'failed update never refreshes search')
  assert.equal(walk(findMemoryCard(runner.tree, 'mem-1'), node => node.type === 'textarea')[0].props.value, 'Rejected edit', 'failed update keeps draft for retry')
  assert.ok(walk(runner.tree, node => node.props?.role === 'alert').some(node => textOf(node).includes('403')))
  findButton(findMemoryCard(runner.tree, 'mem-1'), en.memoryCancel).props.onClick()
  runner.flush()

  nextDeleteFails = true
  findButton(findMemoryCard(runner.tree, 'mem-1'), en.memoryDelete).props.onClick()
  await runner.settle()
  assert.equal(memoryGetCount(), 3, 'failed delete never refreshes search')
  assert.ok(walk(runner.tree, node => node.props?.role === 'alert').some(node => textOf(node).includes('400')))
  assert.ok(textOf(findMemoryCard(runner.tree, 'mem-1')).includes('Edited one'))

  for (const post of writePosts()) {
    assert.equal(post.method, 'POST')
    for (const forbidden of ['owner', 'ownerKey', 'projectKey', 'access']) assert.ok(!Object.hasOwn(post.body, forbidden), `${forbidden} must not be client-supplied`)
    assert.ok(!JSON.stringify(post.body).includes('forged-'))
  }
  runner.unmount()
})

test('Memory update/delete omit absent optional scope fields and task layer falls back to searched taskId', async () => {
  let personalContent = 'Personal note'
  const fake = createFakeFetch(entry => {
    const path = entry.parsed.pathname
    if (path === '/intelligence/tasks' && entry.method === 'GET') {
      return { tasks: [{ taskId: 'task-selected', status: 'READY', progress: { finished: 0, total: 1, ratio: 0 }, resources: {} }] }
    }
    if (path === '/intelligence/tasks/inspect') return { task: { taskId: 'task-selected', status: 'READY' } }
    if (path === '/intelligence/memory' && entry.method === 'GET') {
      if (entry.parsed.searchParams.get('layer') === 'task') return { available: true, records: [{ id: 'task-mem', content: 'Task scoped note' }] }
      return { available: true, records: [{ id: 'personal-mem', content: personalContent, access: { owner: 'forged-owner', projectKey: 'forged-project' } }] }
    }
    if (path === '/intelligence/memory/update') {
      personalContent = entry.body.content
      return { ok: true }
    }
    if (path === '/intelligence/memory/delete') return { deleted: true }
    throw new Error(`unexpected request ${entry.method} ${path}`)
  })
  const { runner, dicts } = createDrivenBody({ fetchImpl: fake.fetch })
  const en = dicts.en
  runner.flush()
  await runner.settle()

  findButton(runner.tree, en.navMemory).props.onClick()
  await runner.settle()
  await submitMemorySearch(runner, 'personal')
  findButton(findMemoryCard(runner.tree, 'personal-mem'), en.memoryEdit).props.onClick()
  runner.flush()
  assert.equal(walk(findMemoryCard(runner.tree, 'personal-mem'), node => node.type === 'textarea')[0].props.value, 'Personal note')
  walk(findMemoryCard(runner.tree, 'personal-mem'), node => node.type === 'textarea')[0].props.onChange({ target: { value: 'Personal note updated' } })
  runner.flush()
  findButton(findMemoryCard(runner.tree, 'personal-mem'), en.memorySave).props.onClick()
  await runner.settle()
  const updatePost = fake.calls.find(entry => entry.parsed.pathname === '/intelligence/memory/update')
  assert.deepEqual(updatePost.body, { id: 'personal-mem', layer: 'personal', content: 'Personal note updated' })
  assert.ok(textOf(findMemoryCard(runner.tree, 'personal-mem')).includes('Personal note updated'))
  findButton(findMemoryCard(runner.tree, 'personal-mem'), en.memoryDelete).props.onClick()
  await runner.settle()
  const deletePost = fake.calls.find(entry => entry.parsed.pathname === '/intelligence/memory/delete')
  assert.deepEqual(deletePost.body, { id: 'personal-mem', layer: 'personal' })

  findButton(runner.tree, en.navTasks).props.onClick()
  await runner.settle()
  walk(runner.tree, node => node.type === 'button' && textOf(node).includes('task-selected'))[0].props.onClick()
  await runner.settle()
  findButton(runner.tree, en.navMemory).props.onClick()
  await runner.settle()
  walk(runner.tree, node => node.type === 'select')[0].props.onChange({ target: { value: 'task' } })
  runner.flush()
  await submitMemorySearch(runner, 'task query')
  findButton(findMemoryCard(runner.tree, 'task-mem'), en.memoryDelete).props.onClick()
  await runner.settle()
  const taskDeletePost = fake.calls.filter(entry => entry.parsed.pathname === '/intelligence/memory/delete').at(-1)
  assert.deepEqual(taskDeletePost.body, { id: 'task-mem', layer: 'task', taskId: 'task-selected' })
  runner.unmount()
})

test('Memory write in-flight requests abort on unmount, section switch and Cancel, and late responses are ignored', async () => {
  for (const mode of ['unmount', 'switch', 'cancel']) {
    const record = { id: `mem-${mode}`, layer: 'personal', content: 'Before write' }
    const fake = createFakeFetch(entry => {
      const path = entry.parsed.pathname
      if (path === '/intelligence/tasks' && entry.method === 'GET') return { tasks: [] }
      if (path === '/intelligence/memory' && entry.method === 'GET') return { available: true, records: [record] }
      if (path === '/intelligence/memory/update' && entry.method === 'POST') return HANDLED
      if (path === '/intelligence/settings') return { settings: {}, capabilities: {} }
      throw new Error(`unexpected request ${entry.method} ${path}`)
    }, { ignoreAbort: true })

    const { runner, dicts } = createDrivenBody({ fetchImpl: fake.fetch })
    const en = dicts.en
    const memoryGets = () => fake.calls.filter(call => call.method === 'GET' && call.parsed.pathname === '/intelligence/memory').length
    runner.flush()
    await runner.settle()
    findButton(runner.tree, en.navMemory).props.onClick()
    await runner.settle()
    await submitMemorySearch(runner, 'abort-test')
    findButton(findMemoryCard(runner.tree, record.id), en.memoryEdit).props.onClick()
    runner.flush()
    walk(findMemoryCard(runner.tree, record.id), node => node.type === 'textarea')[0].props.onChange({ target: { value: `Late ${mode}` } })
    runner.flush()
    findButton(findMemoryCard(runner.tree, record.id), en.memorySave).props.onClick()
    await runner.settle(1)

    const writeCall = fake.calls.find(call => call.parsed.pathname === '/intelligence/memory/update')
    assert.ok(writeCall)
    assert.equal(writeCall.signal.aborted, false)
    assert.equal(memoryGets(), 1)

    if (mode === 'unmount') {
      runner.unmount()
    } else if (mode === 'switch') {
      findButton(runner.tree, en.navSettings).props.onClick()
      await runner.settle()
    } else {
      findButton(findMemoryCard(runner.tree, record.id), en.memoryCancel).props.onClick()
      runner.flush()
    }
    assert.equal(writeCall.signal.aborted, true, `${mode} aborts the in-flight write AbortSignal`)

    // Simulate a transport that ignores abort and still delivers a late successful response.
    writeCall.resolve({ ok: true })
    await new Promise(resolve => setTimeout(resolve, 5))
    runner.flush()
    assert.equal(memoryGets(), 1, `${mode} ignores late write completion and never auto-refreshes`)
    assert.equal(fake.calls.filter(call => call.parsed.pathname === '/intelligence/memory/update').length, 1)
    assert.equal(walk(runner.tree, node => node.props?.role === 'alert' && textOf(node).includes(en.requestFailed)).length, 0)
    if (mode !== 'switch') {
      assert.equal(textOf(runner.tree).includes(`Late ${mode}`), false, 'draft text is not rendered as saved content')
    } else {
      assert.ok(textOf(runner.tree).includes(en.capabilitiesTitle))
    }
    if (mode !== 'unmount') runner.unmount()
  }
})

test('switching away from Memory with an unsaved edit discards the draft without any write', async () => {
  const fake = createFakeFetch(entry => {
    const path = entry.parsed.pathname
    if (path === '/intelligence/tasks' && entry.method === 'GET') return { tasks: [] }
    if (path === '/intelligence/memory' && entry.method === 'GET') return { available: true, records: [{ id: 'm-unsaved', content: 'Keep me' }] }
    if (path === '/intelligence/settings') return { settings: {}, capabilities: {} }
    throw new Error(`unexpected memory write or request: ${entry.method} ${path}`)
  })
  const { runner, dicts } = createDrivenBody({ fetchImpl: fake.fetch })
  const en = dicts.en
  runner.flush()
  await runner.settle()
  findButton(runner.tree, en.navMemory).props.onClick()
  await runner.settle()
  await submitMemorySearch(runner, 'keep')
  findButton(findMemoryCard(runner.tree, 'm-unsaved'), en.memoryEdit).props.onClick()
  runner.flush()
  walk(runner.tree, node => node.type === 'textarea')[0].props.onChange({ target: { value: 'Unsaved text' } })
  runner.flush()
  findButton(runner.tree, en.navSettings).props.onClick()
  await runner.settle()
  assert.equal(fake.calls.filter(call => call.method === 'POST').length, 0, 'leaving Memory never auto-saves a draft')
  findButton(runner.tree, en.navMemory).props.onClick()
  await runner.settle()
  assert.equal(fake.calls.filter(call => call.method === 'GET' && call.parsed.pathname === '/intelligence/memory').length, 1, 'returning to Memory does not auto-search')
  assert.equal(walk(runner.tree, node => node.type === 'textarea').length, 0, 'unsaved draft editor is closed')
  assert.ok(textOf(findMemoryCard(runner.tree, 'm-unsaved')).includes('Keep me'))
  runner.unmount()
})

test('Deferred restart start requires explicit task-scoped replay confirmation in English and Chinese', async () => {
  for (const locale of ['en', 'zh']) {
    const tasksById = {
      'task-orig': {
        taskId: 'task-orig', status: 'FAILED', executionStatus: 'FAILED',
        objective: { text: 'Original write task' },
        nodes: [{ nodeId: 'write', status: 'FAILED' }],
        definition: { nodes: [{ id: 'write', access: 'write' }] },
        availableActions: { restart: true, start: false },
      },
      'task-other': {
        taskId: 'task-other', status: 'READY', executionStatus: 'PENDING',
        objective: { text: 'Other task' }, availableActions: { start: true },
      },
    }
    const fake = createFakeFetch(entry => {
      const path = entry.parsed.pathname
      if (entry.method === 'GET' && path === '/intelligence/tasks') {
        return { tasks: Object.values(tasksById) }
      }
      if (entry.method === 'GET' && path === '/intelligence/tasks/inspect') {
        return { task: tasksById[entry.parsed.searchParams.get('taskId')] }
      }
      if (entry.method === 'POST' && path === '/intelligence/tasks/restart') {
        assert.deepEqual(entry.body, { taskId: 'task-orig', start: false })
        return { task: tasksById['task-child'] }
      }
      if (entry.method === 'POST' && path === '/intelligence/tasks/start') {
        assert.deepEqual(entry.body, { taskId: 'task-child', confirmReplay: true })
        tasksById['task-child'] = {
          ...tasksById['task-child'], status: 'RUNNING', executionStatus: 'RUNNING',
          availableActions: { pause: true }, replayConfirmation: { required: true, confirmed: true },
        }
        return { task: tasksById['task-child'] }
      }
      throw new Error(`unexpected request ${entry.method} ${path}`)
    })
    // Keep child provenance authoritative so reopening without local restart memory still gates Start.
    tasksById['task-child'] = {
      taskId: 'task-child', status: 'READY', executionStatus: 'PENDING',
      objective: { text: 'Restarted child' },
      availableActions: { start: true },
      replayConfirmation: { required: true, confirmed: false, sourceTaskId: 'task-orig' },
      actionRequirements: { start: { confirmReplay: true } },
    }
    const probe = createDrivenBody({ fetchImpl: fake.fetch })
    const cordisT = locale === 'zh' ? probe.dicts.zh : probe.dicts.en
    probe.runner.unmount()
    const { runner, dicts } = createDrivenBody({ fetchImpl: fake.fetch, t: translatorFrom(cordisT) })
    const labels = dicts[locale]
    runner.flush()
    await runner.settle()
    walk(runner.tree, node => node.type === 'button' && textOf(node).includes('task-orig'))[0].props.onClick()
    await runner.settle()
    walk(runner.tree, node => node.props?.['data-task-action'] === 'restart')[0].props.onClick()
    await runner.settle()

    const startPosts = () => fake.calls.filter(entry => entry.method === 'POST' && entry.parsed.pathname === '/intelligence/tasks/start')
    const startButton = walk(runner.tree, node => node.props?.['data-task-action'] === 'start')[0]
    assert.equal(startButton.props.disabled, false, `${locale}: projected start action is available`)
    startButton.props.onClick()
    runner.flush()
    await runner.settle(1)
    assert.equal(startPosts().length, 0, `${locale}: Start on deferred restart never sends an unconfirmed start`)
    const panel = () => walk(runner.tree, node => node.props?.['data-replay-confirmation'] === 'task-child')[0]
    assert.ok(panel(), `${locale}: confirmation panel is scoped to restarted child taskId`)
    assert.ok(textOf(panel()).includes('task-child'))
    assert.ok(textOf(panel()).includes(labels.replayConfirmRequired), `${locale}: replay confirmation copy is localized`)

    const checkbox = walk(panel(), node => node.type === 'input' && node.props?.type === 'checkbox')[0]
    assert.ok(checkbox, `${locale}: explicit acknowledgement checkbox rendered`)
    checkbox.props.onChange({ target: { checked: true } })
    runner.flush()
    const confirm = walk(panel(), node => node.props?.['data-replay-confirm'] === 'start')[0]
    assert.equal(confirm.props.disabled, false)
    confirm.props.onClick()
    await runner.settle()
    assert.equal(startPosts().length, 1, `${locale}: confirmed start posts once`)
    assert.deepEqual(startPosts()[0].body, { taskId: 'task-child', confirmReplay: true })
    assert.ok(!('start' in startPosts()[0].body), 'start confirmation does not misuse restart start flag')
    runner.unmount()
  }
})

test('Controls consume kernel availability and retry collects repositoryState while surfacing actionable 4xx errors', async () => {
  let task = {
    taskId: 'task-write', status: 'FAILED', executionStatus: 'FAILED',
    objective: { text: 'Write recovery' },
    definition: { nodes: [{ id: 'w', access: 'write' }] },
    availableActions: { retry: false, pause: true },
    actionRequirements: { retry: { repositoryState: { required: true, satisfied: false, message: 'Supply current repository revision' } } },
  }
  const fake = createFakeFetch(entry => {
    const path = entry.parsed.pathname
    if (path === '/intelligence/tasks' && entry.method === 'GET') return { tasks: [task] }
    if (path === '/intelligence/tasks/inspect') return { task }
    if (path === '/intelligence/tasks/retry' && entry.method === 'POST') {
      if (!entry.body.repositoryState) {
        return { __httpStatus: 400, body: { error: 'Current repositoryState is required for write retry', code: 'repository-state-required' } }
      }
      task = { ...task, status: 'RUNNING', executionStatus: 'RUNNING', availableActions: { pause: true, cancel: true } }
      return { task }
    }
    throw new Error(`unexpected request ${entry.method} ${path}`)
  })
  const { runner, dicts } = createDrivenBody({ fetchImpl: fake.fetch })
  const en = dicts.en
  runner.flush()
  await runner.settle()
  walk(runner.tree, node => node.type === 'button' && textOf(node).includes('task-write'))[0].props.onClick()
  await runner.settle()
  const retryButton = () => walk(runner.tree, node => node.props?.['data-task-action'] === 'retry')[0]
  assert.equal(retryButton().props.disabled, true, 'kernel availableActions.retry=false overrides FAILED status heuristic')
  const pauseButton = walk(runner.tree, node => node.props?.['data-task-action'] === 'pause')[0]
  assert.equal(pauseButton.props.disabled, false, 'kernel-advertised pause remains available')
  assert.ok(textOf(runner.tree).includes('Supply current repository revision'), 'unmet prerequisite detail is shown')

  task = { ...task, availableActions: { retry: true } }
  findButton(runner.tree, en.refresh).props.onClick()
  await runner.settle()
  assert.equal(retryButton().props.disabled, false)
  const repoInput = () => walk(runner.tree, node => node.type === 'input' && node.props?.['aria-label'] === en.repositoryStateLabel)[0]
  assert.ok(repoInput(), 'repositoryState input exposed for write retry')

  retryButton().props.onClick()
  await runner.settle()
  const alert = () => walk(runner.tree, node => node.props?.role === 'alert' && textOf(node).includes('HTTP 400'))[0]
  assert.ok(alert(), 'missing repository prerequisite renders actionable HTTP 400 instead of a generic failure')
  assert.ok(textOf(alert()).includes('Current repositoryState is required for write retry'))

  repoInput().props.onChange({ target: { value: 'commit-abc123' } })
  runner.flush()
  retryButton().props.onClick()
  await runner.settle()
  const retryPosts = fake.calls.filter(entry => entry.method === 'POST' && entry.parsed.pathname === '/intelligence/tasks/retry')
  assert.deepEqual(retryPosts.at(-1).body, { taskId: 'task-write', repositoryState: 'commit-abc123' })
  runner.unmount()
})

test('Exact reconciliation uses projected recovery targets and exact attempt/nodeRun identity', async () => {
  let projectedTargets = [{ nodeId: 'u-9', nodeRunId: 'nr-9', attemptId: 'att-9' }]
  let reconcileAvailable = true
  const taskRecord = () => ({
    taskId: 'task-recover', status: 'WAITING_APPROVAL', executionStatus: 'WAITING_APPROVAL',
    availableActions: { reconcile: reconcileAvailable, approve: false },
    reconcileNodes: projectedTargets,
    nodes: [
      { nodeId: 'u-9', status: 'BLOCKED', nodeRunId: 'nr-9', approval: { required: true, reason: 'reconcile-unknown-outcome' } },
      { nodeId: 'u-other', status: 'UNKNOWN', nodeRunId: 'nr-other' },
    ],
    attempts: [
      { attemptId: 'att-old', nodeId: 'u-9', nodeRunId: 'nr-9', attemptNumber: 1, status: 'UNKNOWN' },
      { attemptId: 'att-9', nodeId: 'u-9', nodeRunId: 'nr-9', attemptNumber: 2, status: 'UNKNOWN' },
      { attemptId: 'att-other', nodeId: 'u-other', nodeRunId: 'nr-other', attemptNumber: 1, status: 'UNKNOWN' },
    ],
  })
  const fake = createFakeFetch(entry => {
    const path = entry.parsed.pathname
    if (path === '/intelligence/tasks' && entry.method === 'GET') return { tasks: [{ taskId: 'task-recover', status: 'WAITING_APPROVAL' }] }
    if (path === '/intelligence/tasks/inspect') return { task: taskRecord() }
    if (path === '/intelligence/tasks/reconcile' && entry.method === 'POST') return { task: taskRecord() }
    throw new Error(`unexpected request ${entry.method} ${path}`)
  })
  const { runner, dicts } = createDrivenBody({ fetchImpl: fake.fetch })
  const en = dicts.en
  runner.flush()
  await runner.settle()
  walk(runner.tree, node => node.type === 'button' && textOf(node).includes('task-recover'))[0].props.onClick()
  await runner.settle()

  const form = () => walk(runner.tree, node => node.props?.['data-reconcile-form'] === 'true')[0]
  assert.ok(form(), 'projected reconcileNodes drives the exact reconciliation form')
  const select = walk(form(), node => node.type === 'select')[0]
  const options = walk(select, node => node.type === 'option').map(node => node.props.value)
  assert.deepEqual(options, ['', 'u-9'], 'only kernel-projected reconcileNodes are offered, not arbitrary UNKNOWN or approval nodes')
  assert.equal(walk(runner.tree, node => node.props?.['data-pending-approval'] === 'u-9').length, 0, 'reconcile-blocked nodes are never ordinary approvals')

  select.props.onChange({ target: { value: 'u-9' } })
  runner.flush()
  const attemptInput = walk(form(), node => node.props?.['aria-label'] === en.reconcileAttemptIdLabel)[0]
  const nodeRunInput = walk(form(), node => node.props?.['aria-label'] === en.reconcileNodeRunIdLabel)[0]
  assert.equal(attemptInput.props.value, 'att-9', 'latest/projected attemptId is prefilled from exact identity')
  assert.equal(nodeRunInput.props.value, 'nr-9')
  attemptInput.props.onChange({ target: { value: 'attempt-from-another-run' } })
  nodeRunInput.props.onChange({ target: { value: 'other-node-run' } })
  runner.flush()
  setReconcileOutcome(runner, form(), en, 'SUCCEEDED')
  walk(form(), node => node.props?.['aria-label'] === en.reconcileResultLabel)[0].props.onChange({ target: { value: 'verified output' } })
  runner.flush()
  form().props.onSubmit({ preventDefault() {} })
  await runner.settle()
  const posts = fake.calls.filter(entry => entry.method === 'POST' && entry.parsed.pathname === '/intelligence/tasks/reconcile')
  assert.equal(posts.length, 1)
  assert.deepEqual(posts[0].body, {
    taskId: 'task-recover', nodeId: 'u-9', outcome: { status: 'SUCCEEDED', text: 'verified output' },
    nodeRunId: 'nr-9', attemptId: 'att-9',
  })

  projectedTargets = []
  reconcileAvailable = false
  findButton(runner.tree, en.refresh).props.onClick()
  await runner.settle()
  assert.equal(walk(runner.tree, node => node.props?.['data-reconcile-form'] === 'true').length, 0, 'no local reconcile form when projection removes recovery targets and disables action')
  runner.unmount()
})

function setReconcileOutcome(runner, form, en, value) {
  walk(form, node => node.props?.['aria-label'] === en.reconcileOutcomeLabel)[0].props.onChange({ target: { value } })
  runner.flush()
}

test('Large result projections render bounded previews and load lazy pages without retaining redundant envelopes', async () => {
  const tailMarker = 'UNBOUNDED-TAIL-MUST-NOT-RENDER'
  const hugeText = `preview body ${'x'.repeat(200_000)}${tailMarker}`
  const detail = {
    nodeId: 'big', availability: 'available',
    content: hugeText, text: hugeText,
    structured: { payload: 's'.repeat(200_000), tail: tailMarker },
    blocks: Array.from({ length: 500 }, (_, index) => ({ type: 'text', text: `block-${index}-${'b'.repeat(2000)}` })),
    preview: { text: 'Bounded preview text', structured: { summary: 'bounded summary' }, truncated: true },
    contentSize: 1_500_000, persistedContentSize: 400_000, truncated: false, partial: true,
  }
  const fake = createFakeFetch(entry => {
    const path = entry.parsed.pathname
    if (path === '/intelligence/tasks' && entry.method === 'GET') return { tasks: [{ taskId: 'task-big', status: 'COMPLETED' }] }
    if (path === '/intelligence/tasks/inspect') {
      return { task: { taskId: 'task-big', status: 'COMPLETED', executionStatus: 'SUCCEEDED', nodes: [{ nodeId: 'big', status: 'SUCCEEDED' }], outputs: { big: detail }, resultDetails: { big: detail } } }
    }
    if (path === '/intelligence/tasks/result' && entry.method === 'GET') {
      const offset = Number(entry.parsed.searchParams.get('offset'))
      return {
        result: {
          content: offset === 0 ? 'FIRST-LAZY-PAGE' : 'SECOND-LAZY-PAGE',
          offset, nextOffset: offset === 0 ? 11 : null, totalSize: 22,
          persistedContentSize: 400_000, truncated: false, partial: true,
          redundantEcho: `echo-${tailMarker}-${'e'.repeat(200_000)}`,
        },
      }
    }
    throw new Error(`unexpected request ${entry.method} ${path}`)
  })
  const { runner, dicts } = createDrivenBody({ fetchImpl: fake.fetch })
  const en = dicts.en
  runner.flush()
  await runner.settle()
  walk(runner.tree, node => node.type === 'button' && textOf(node).includes('task-big'))[0].props.onClick()
  await runner.settle()

  const outputCard = () => walk(runner.tree, node => node.props?.['data-output-node'] === 'big')[0]
  const initialText = textOf(outputCard())
  assert.ok(initialText.length < 32_000, `initial projection stays bounded, got ${initialText.length} characters`)
  assert.ok(initialText.includes('Bounded preview text'))
  assert.ok(!initialText.includes(tailMarker), 'unbounded tail and redundant blocks are not rendered from detail envelope')

  const loadPage = walk(outputCard(), node => node.props?.['data-result-page-load'] === 'big')[0]
  loadPage.props.onClick()
  await runner.settle()
  assert.ok(textOf(outputCard()).includes('FIRST-LAZY-PAGE'))
  assert.ok(!textOf(outputCard()).includes(tailMarker), 'paged result never renders redundant full envelopes')
  const next = walk(outputCard(), node => node.props?.['data-result-page-next'] === 'big')[0]
  assert.ok(next)
  next.props.onClick()
  await runner.settle()
  const pageCalls = fake.calls.filter(entry => entry.parsed.pathname === '/intelligence/tasks/result')
  assert.deepEqual(pageCalls.map(call => [call.parsed.searchParams.get('offset'), call.parsed.searchParams.get('limit')]), [['0', '65536'], ['11', '65536']])
  assert.ok(textOf(outputCard()).includes('SECOND-LAZY-PAGE'))
  runner.unmount()
})

test('Safe deferred restarts start without replay prompt and server 409 replay denials reopen task-scoped confirmation', async () => {
  let safeTask = {
    taskId: 'safe-child', status: 'READY', executionStatus: 'PENDING',
    availableActions: { start: true }, replayConfirmation: { required: false, confirmed: false },
  }
  const legacyTask = {
    taskId: 'legacy-restart-child', status: 'READY', executionStatus: 'PENDING',
    availableActions: { start: true },
  }
  const safeSource = { taskId: 'safe-source', status: 'COMPLETED', executionStatus: 'SUCCEEDED', availableActions: { restart: true } }
  const tasksById = { [safeSource.taskId]: safeSource, [safeTask.taskId]: safeTask, [legacyTask.taskId]: legacyTask }
  let legacyStarts = 0
  const fake = createFakeFetch(entry => {
    const path = entry.parsed.pathname
    if (entry.method === 'GET' && path === '/intelligence/tasks') return { tasks: Object.values(tasksById) }
    if (entry.method === 'GET' && path === '/intelligence/tasks/inspect') {
      const id = entry.parsed.searchParams.get('taskId')
      return { task: id === 'safe-child' ? safeTask : tasksById[id] }
    }
    if (entry.method === 'POST' && path === '/intelligence/tasks/restart') {
      assert.deepEqual(entry.body, { taskId: 'safe-source', start: false })
      return { task: safeTask }
    }
    if (entry.method === 'POST' && path === '/intelligence/tasks/start') {
      if (entry.body.taskId === 'safe-child') {
        assert.deepEqual(entry.body, { taskId: 'safe-child' }, 'server says replayConfirmation.required=false so local deferred tracking cannot add friction')
        safeTask = { ...safeTask, status: 'RUNNING', executionStatus: 'RUNNING', availableActions: { pause: true } }
        return { task: safeTask }
      }
      if (entry.body.taskId === 'legacy-restart-child') {
        legacyStarts += 1
        if (entry.body.confirmReplay !== true) {
          return { __httpStatus: 409, body: { error: 'Starting this restart requires confirmReplay: true', code: 'restart-confirmation-required' } }
        }
        tasksById[legacyTask.taskId] = { ...legacyTask, status: 'RUNNING', executionStatus: 'RUNNING', availableActions: { pause: true } }
        return { task: tasksById[legacyTask.taskId] }
      }
    }
    throw new Error(`unexpected request ${entry.method} ${path}`)
  })
  const { runner, dicts } = createDrivenBody({ fetchImpl: fake.fetch })
  const en = dicts.en
  runner.flush()
  await runner.settle()
  walk(runner.tree, node => node.type === 'button' && textOf(node).includes('safe-source'))[0].props.onClick()
  await runner.settle()
  walk(runner.tree, node => node.props?.['data-task-action'] === 'restart')[0].props.onClick()
  await runner.settle()
  walk(runner.tree, node => node.props?.['data-task-action'] === 'start')[0].props.onClick()
  await runner.settle()
  assert.equal(safeTask.status, 'RUNNING')

  // Simulate selecting a deferred restart child whose projection omitted replayConfirmation before Start 409 arrives.
  tasksById['legacy-restart-child'] = legacyTask
  runner.flush()
  walk(runner.tree, node => node.type === 'button' && textOf(node).includes('legacy-restart-child'))[0].props.onClick()
  await runner.settle()
  walk(runner.tree, node => node.props?.['data-task-action'] === 'start')[0].props.onClick()
  await runner.settle()
  assert.equal(legacyStarts, 1)
  const panel = walk(runner.tree, node => node.props?.['data-replay-confirmation'] === 'legacy-restart-child')[0]
  assert.ok(panel, '409 replay denial opens confirmation scoped to intended task after legacy Start POST')

  // Switching to a different task discards the pending prompt so it can never confirm the old taskId.
  tasksById['third-task'] = { taskId: 'third-task', status: 'READY', executionStatus: 'PENDING', availableActions: { start: true } }
  findButton(runner.tree, en.refresh).props.onClick()
  await runner.settle()
  walk(runner.tree, node => node.type === 'button' && textOf(node).includes('third-task'))[0].props.onClick()
  await runner.settle()
  assert.equal(walk(runner.tree, node => node.props?.['data-replay-confirmation']).length, 0, 'task switch clears pending replay confirmation')
  runner.unmount()
})

test('Unconfirmed replay projection offers scoped confirmation even when ordinary Start is not advertised', async () => {
  let child = {
    taskId: 'restart-gated-child', status: 'READY', executionStatus: 'PENDING',
    availableActions: { start: false },
    replayConfirmation: { required: true, confirmed: false },
  }
  const fake = createFakeFetch(entry => {
    const path = entry.parsed.pathname
    if (entry.method === 'GET' && path === '/intelligence/tasks') return { tasks: [child] }
    if (entry.method === 'GET' && path === '/intelligence/tasks/inspect') return { task: child }
    if (entry.method === 'POST' && path === '/intelligence/tasks/start') {
      assert.deepEqual(entry.body, { taskId: 'restart-gated-child', confirmReplay: true })
      child = { ...child, status: 'RUNNING', executionStatus: 'RUNNING', availableActions: { pause: true }, replayConfirmation: { required: true, confirmed: true } }
      return { task: child }
    }
    throw new Error(`unexpected request ${entry.method} ${path}`)
  })
  const { runner, dicts } = createDrivenBody({ fetchImpl: fake.fetch })
  const en = dicts.en
  runner.flush()
  await runner.settle()
  walk(runner.tree, node => node.type === 'button' && textOf(node).includes('restart-gated-child'))[0].props.onClick()
  await runner.settle()
  assert.equal(walk(runner.tree, node => node.props?.['data-task-action'] === 'start')[0].props.disabled, true)
  const panel = walk(runner.tree, node => node.props?.['data-replay-confirmation'] === 'restart-gated-child')[0]
  assert.ok(panel, 'kernel replayConfirmation projection directly exposes confirmation control')
  const checkbox = walk(panel, node => node.type === 'input' && node.props?.type === 'checkbox')[0]
  checkbox.props.onChange({ target: { checked: true } })
  runner.flush()
  walk(runner.tree, node => node.props?.['data-replay-confirm'] === 'start')[0].props.onClick()
  await runner.settle()
  assert.equal(child.status, 'RUNNING')
  assert.equal(findButton(runner.tree, en.pause).props.disabled, false)
  runner.unmount()
})

test('Paused unconfirmed restart resume stays blocked until explicit acknowledgement and posts resume confirmReplay', async () => {
  let task = {
    taskId: 'paused-restart-child', status: 'PAUSED', executionStatus: 'PAUSED',
    availableActions: { start: false, resume: true, pause: true, cancel: true },
    actionRequirements: { start: { confirmReplay: true }, resume: { confirmReplay: true }, retry: {} },
    replayConfirmation: { required: true, confirmed: false, sourceTaskId: 'paused-restart-source' },
  }
  const fake = createFakeFetch(entry => {
    const path = entry.parsed.pathname
    if (entry.method === 'GET' && path === '/intelligence/tasks') return { tasks: [task] }
    if (entry.method === 'GET' && path === '/intelligence/tasks/inspect') return { task }
    if (entry.method === 'POST' && path === '/intelligence/tasks/resume') {
      assert.deepEqual(entry.body, { taskId: 'paused-restart-child', confirmReplay: true })
      task = {
        ...task, status: 'RUNNING', executionStatus: 'RUNNING',
        availableActions: { pause: true, cancel: true },
        actionRequirements: { start: {}, resume: {}, retry: {} },
        replayConfirmation: { ...task.replayConfirmation, confirmed: true },
      }
      return { task }
    }
    throw new Error(`unexpected request ${entry.method} ${path}`)
  })
  const { runner, dicts } = createDrivenBody({ fetchImpl: fake.fetch })
  const en = dicts.en
  runner.flush()
  await runner.settle()
  walk(runner.tree, node => node.type === 'button' && textOf(node).includes('paused-restart-child'))[0].props.onClick()
  await runner.settle()

  const panel = () => walk(runner.tree, node => node.props?.['data-replay-confirmation'] === 'paused-restart-child')[0]
  assert.ok(panel(), 'unconfirmed restart replay prompt remains visible after PAUSED projection')
  assert.ok(walk(panel(), node => node.props?.['data-replay-confirm'] === 'resume')[0], 'active prompt is bound to resume for PAUSED restart')
  const resumePosts = () => fake.calls.filter(entry => entry.method === 'POST' && entry.parsed.pathname === '/intelligence/tasks/resume')

  walk(panel(), node => node.props?.['data-replay-confirm'] === 'resume')[0].props.onClick()
  await runner.settle(1)
  assert.equal(resumePosts().length, 0, 'invoking prompt action before acknowledgement sends no resume')

  const resumeButton = walk(runner.tree, node => node.props?.['data-task-action'] === 'resume')[0]
  assert.equal(resumeButton.props.disabled, false)
  resumeButton.props.onClick()
  runner.flush()
  assert.ok(walk(panel(), node => node.props?.['data-replay-confirm'] === 'resume')[0])
  await runner.settle(1)
  assert.equal(resumePosts().length, 0, 'Resume button opens prompt without sending unconfirmed resume')

  const checkbox = walk(panel(), node => node.type === 'input' && node.props?.type === 'checkbox')[0]
  checkbox.props.onChange({ target: { checked: true } })
  runner.flush()
  walk(panel(), node => node.props?.['data-replay-confirm'] === 'resume')[0].props.onClick()
  await runner.settle()

  assert.equal(resumePosts().length, 1)
  assert.deepEqual(resumePosts()[0].body, { taskId: 'paused-restart-child', confirmReplay: true })
  assert.equal(fake.calls.filter(entry => entry.method === 'POST' && entry.parsed.pathname === '/intelligence/tasks/start').length, 0)
  assert.equal(task.replayConfirmation.confirmed, true)
  assert.equal(panel(), undefined, 'confirmed replay prompt closes after authoritative task response')
  runner.unmount()
})
