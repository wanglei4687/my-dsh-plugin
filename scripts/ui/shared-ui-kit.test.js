'use strict'

// Synthetic DOM/hook checks for the canonical shared client kit. These tests do
// not claim browser layout coverage; they exercise interaction contracts only.
const test = require('node:test')
const assert = require('node:assert/strict')
const fs = require('node:fs')
const vm = require('node:vm')
const path = require('node:path')

function findHost(tree, predicate) {
  if (!tree || typeof tree !== 'object') return null
  if (typeof tree.type === 'string' && predicate(tree)) return tree
  for (const child of tree.props?.children ?? []) {
    const found = findHost(child, predicate)
    if (found) return found
  }
  return null
}

function hostNodes(tree, output = []) {
  if (!tree || typeof tree !== 'object') return output
  if (typeof tree.type === 'string') output.push(tree)
  for (const child of tree.props?.children ?? []) hostNodes(child, output)
  return output
}

function createRuntime({ mobile = false } = {}) {
  let current = null
  const listeners = new Map()
  const document = {
    activeElement: null,
    addEventListener(type, fn, capture) { listeners.set(type + (capture ? '|capture' : '|bubble'), fn) },
    removeEventListener(type, fn, capture) { const key = type + (capture ? '|capture' : '|bubble'); if (listeners.get(key) === fn) listeners.delete(key) },
  }
  const mediaListeners = new Set()
  const window = {
    innerWidth: mobile ? 700 : 1200,
    matchMedia() {
      return {
        matches: mobile,
        addEventListener(_type, fn) { mediaListeners.add(fn) },
        removeEventListener(_type, fn) { mediaListeners.delete(fn) },
      }
    },
  }
  const resizeObservers = []
  class ResizeObserver {
    constructor(cb) { this.cb = cb; resizeObservers.push(this) }
    observe(el) { this.el = el }
    disconnect() {}
    notify(width) { this.cb([{ contentRect: { width } }]) }
  }
  const React = {
    Fragment: Symbol('Fragment'),
    createElement(type, props, ...children) {
      return { type, props: { ...(props ?? {}), children: children.length ? children.flat(Infinity) : [props?.children].flat(Infinity) } }
    },
    useState(initial) { return current.useState(initial) },
    useRef(initial) { return current.useRef(initial) },
    useEffect(fn, deps) { return current.useEffect(fn, deps) },
    useCallback(fn, deps) {
      const ref = current.useRef(null)
      if (!ref.current || deps.some((v,i) => v !== ref.current.deps[i])) ref.current = {fn,deps}
      return ref.current.fn
    },
  }

  function render(component, initialProps) {
    const hooks = []
    let props = initialProps
    let tree = null
    let hookIndex = 0
    let pending = []
    const api = {
      useState(initial) {
        const index = hookIndex++
        if (!hooks[index]) hooks[index] = { value: typeof initial === 'function' ? initial() : initial }
        return [hooks[index].value, update => {
          hooks[index].value = typeof update === 'function' ? update(hooks[index].value) : update
        }]
      },
      useRef(initial) {
        const index = hookIndex++
        if (!hooks[index]) hooks[index] = { current: initial }
        return hooks[index]
      },
      useEffect(fn, deps) {
        const index = hookIndex++
        const previous = hooks[index]
        const changed = !previous || !deps || deps.length !== previous.deps?.length
          || deps.some((value, i) => !Object.is(value, previous.deps[i]))
        hooks[index] = { ...previous, deps }
        if (changed) pending.push({ index, fn })
      },
    }
    function commit() {
      const nodes = hostNodes(tree)
      for (const element of nodes) {
        const dom = {
          isConnected: true,
          focus() { document.activeElement = dom },
          getClientRects() { return [{}] },
        }
        element.dom = dom
        if (element.props.ref && typeof element.props.ref === 'object') element.props.ref.current = dom
      }
      const root = nodes.find(element => element.props.role === 'dialog')
      if (root) {
        root.dom.querySelectorAll = () => nodes
          .filter(element => ['button', 'a', 'input', 'select', 'textarea'].includes(element.type))
          .filter(element => !element.props.disabled)
          .map(element => element.dom)
      }
      const effects = pending
      pending = []
      for (const effect of effects) hooks[effect.index].cleanup?.()
      for (const effect of effects) {
        if (!hooks[effect.index]) throw new Error('Missing hook ' + effect.index + '; pending=' + effects.map(item => item.index).join(',') + '; hooks=' + Object.keys(hooks).join(','))
        hooks[effect.index].cleanup = effect.fn()
      }
    }
    return {
      render(nextProps = props) {
        props = nextProps
        current = api
        hookIndex = 0
        tree = component(props)
        current = null
        commit()
        return tree
      },
      get tree() { return tree },
      unmount() {
        for (const hook of hooks) hook?.cleanup?.()
      },
    }
  }
  return { React, window, document, listeners, render, ResizeObserver, resizeObservers }
}

function loadKit(runtime) {
  const filename = path.join(__dirname, 'shared-ui-kit.js')
  const source = fs.readFileSync(filename, 'utf8')
    + '\n;globalThis.__kit = { uiMetrics, uiSectionTitle, uiSearch, uiDetailDrawer, uiListRow, uiSegmented, uiAsyncState, uiStatusBadge, uiPageHeader }'
  const context = {
    React: runtime.React,
    h: runtime.React.createElement,
    useState: runtime.React.useState,
    useRef: runtime.React.useRef,
    useEffect: runtime.React.useEffect,
    window: runtime.window,
    document: runtime.document,
    ResizeObserver: runtime.ResizeObserver,
    setTimeout,
    clearTimeout,
  }
  vm.createContext(context)
  vm.runInContext(source, context, { filename })
  return context.__kit
}

test('uiSearch holds debounced commits during IME composition', async () => {
  const runtime = createRuntime()
  const kit = loadKit(runtime)
  const commits = []
  const renderer = runtime.render(kit.uiSearch, {
    value: '', label: 'Search loaded records', onCommit: value => commits.push(value),
  })
  renderer.render()
  const input = () => findHost(renderer.tree, element => element.type === 'input').props
  input().onCompositionStart()
  renderer.render()
  input().onChange({ target: { value: '中文' } })
  input().onKeyDown({ key: 'Enter', isComposing: true, preventDefault() {} })
  renderer.render()
  await new Promise(resolve => setTimeout(resolve, 220))
  assert.deepEqual(commits, [])
  input().onCompositionEnd({ target: { value: '中文' } })
  renderer.render()
  await new Promise(resolve => setTimeout(resolve, 220))
  assert.deepEqual(commits, ['中文'])
  renderer.unmount()
})

test('uiDetailDrawer traps narrow-screen Tab, uses latest onClose, and returns focus', async () => {
  const runtime = createRuntime({ mobile: true })
  const kit = loadKit(runtime)
  const trigger = { isConnected: true, focus() { runtime.document.activeElement = trigger } }
  runtime.document.activeElement = trigger
  let firstClose = 0
  let latestClose = 0
  const renderer = runtime.render(kit.uiDetailDrawer, { open: false, onClose: () => { firstClose++ } })
  const content = runtime.React.createElement('button', { type: 'button' }, 'Action')
  renderer.render({ open: true, onClose: () => { firstClose++ }, title: 'Record', closeLabel: 'Close', children: content })
  assert.equal(runtime.document.activeElement, findHost(renderer.tree, element => element.type === 'h2').dom)
  renderer.render({ open: true, onClose: () => { latestClose++ }, title: 'Record', closeLabel: 'Close', children: content })
  const escapeKeydown = runtime.listeners.get('keydown|bubble')
  const tabKeydown = runtime.listeners.get('keydown|capture')
  assert.equal(typeof escapeKeydown, 'function')
  assert.equal(typeof tabKeydown, 'function')
  escapeKeydown({ key: 'Escape', isComposing: false, preventDefault() {}, stopPropagation() {} })
  assert.equal(firstClose, 0)
  assert.equal(latestClose, 1)

  const buttons = hostNodes(renderer.tree).filter(element => element.type === 'button')
  runtime.document.activeElement = buttons[0].dom
  let prevented = false
  tabKeydown({ key: 'Tab', shiftKey: true, preventDefault() { prevented = true } })
  assert.equal(prevented, true)
  assert.equal(runtime.document.activeElement, buttons.at(-1).dom)

  renderer.render({ open: false, onClose: () => { latestClose++ }, title: 'Record', closeLabel: 'Close', children: content })
  await new Promise(resolve => setTimeout(resolve, 5))
  assert.equal(runtime.document.activeElement, trigger)
  renderer.unmount()
})

test('uiDetailDrawer measures host panel width via ResizeObserver (narrow panel in wide window)', () => {
  // window.innerWidth is 1200 (wide) but the host panel is 360px; the drawer must
  // still render modal because the AVAILABLE panel width is what matters.
  const runtime = createRuntime({ mobile: false })
  const kit = loadKit(runtime)
  const host = { clientWidth: 360 }
  const hostRef = { current: host }
  const renderer = runtime.render(kit.uiDetailDrawer, { open: false, onClose() {} })
  renderer.render({ open: true, onClose() {}, title: 'Record', closeLabel: 'Close', hostRef })
  renderer.render({ open: true, onClose() {}, title: 'Record', closeLabel: 'Close', hostRef })
  const dialog = findHost(renderer.tree, element => element.type === 'div' && element.props.role === 'dialog')
  assert.equal(dialog.props['aria-modal'], 'true')
  assert.equal(dialog.props.style.width, '100%')
  renderer.unmount()
})

test('non-modal (wide host) drawer does not intercept the host composer Escape', () => {
  const runtime = createRuntime({ mobile: false })
  const kit = loadKit(runtime)
  let closed = 0
  const renderer = runtime.render(kit.uiDetailDrawer, { open: false, onClose() {} })
  renderer.render({ open: true, onClose() { closed++ }, title: 'Record', closeLabel: 'Close' })
  const escapeKeydown = runtime.listeners.get('keydown|bubble')
  assert.equal(typeof escapeKeydown, 'function')
  escapeKeydown({ key: 'Escape', isComposing: false, keyCode: 27, preventDefault() {}, stopPropagation() {} })
  assert.equal(closed, 0)
  renderer.unmount()
})

test('uiSearch ignores keyCode 229 (IME processing) even when isComposing is false', () => {
  const runtime = createRuntime()
  const kit = loadKit(runtime)
  const commits = []
  const renderer = runtime.render(kit.uiSearch, { value: '', label: 'Search', onCommit: v => commits.push(v) })
  renderer.render()
  const input = () => findHost(renderer.tree, element => element.type === 'input').props
  input().onChange({ target: { value: 'abc' } })
  renderer.render()
  let prevented = false
  input().onKeyDown({ key: 'Enter', isComposing: false, keyCode: 229, preventDefault() { prevented = true } })
  assert.equal(prevented, false)
  assert.deepEqual(commits, [])
  renderer.unmount() // cancels the debounce timer before it commits
})

test('uiListRow is a native keyboard-operable button with expanded state', () => {
  const runtime = createRuntime()
  const kit = loadKit(runtime)
  const tree = kit.uiListRow({ title: 'A', meta: 'B', selected: true, onOpen() {}, ariaLabel: 'Open A' })
  const button = findHost(tree, element => element.type === 'button')
  assert.equal(button.props.type, 'button')
  assert.equal(button.props['aria-haspopup'], 'dialog')
  assert.equal(button.props['aria-expanded'], true)
  assert.equal(button.props['aria-label'], 'Open A')
})

test('uiSegmented option buttons meet the 36px pointer-target floor', () => {
  const runtime = createRuntime()
  const kit = loadKit(runtime)
  const tree = kit.uiSegmented({ label: 'Status', value: 'all', onChange() {}, options: [
    { value: 'all', label: 'All' }, { value: 'failed', label: 'Failed' },
  ] })
  const buttons = hostNodes(tree).filter(element => element.type === 'button')
  assert.equal(buttons.length, 2)
  for (const button of buttons) {
    assert.ok(Number.parseFloat(button.props.style.minHeight) >= 36)
  }
})

// Exercise registered conversation components with controlled HTTP completion order.
function conversation(plugin, lang) {
  const dictionaries = {}
  const runtime = createRuntime()
  const requests = []
  let spec, tab
  function fetch(url, options = {}) {
    if (url.includes('locale')) return Promise.resolve({ok:true,json:async()=>({})})
    const req = Promise.withResolvers()
    requests.push({url, ...options, respond(status, data) {
      req.resolve({ok:status === 200, status, json:async () => data})
    }})
    return req.promise
  }
  const file = path.join(__dirname,'../..',plugin,'client.js')
  vm.runInNewContext(fs.readFileSync(file,'utf8'), {
    window:{__ModuleLoader__:{load(value){spec=value}}},fetch,AbortController,URLSearchParams,setTimeout,clearTimeout,
  })
  spec.factory(() => runtime.React).apply({
    effect(fn){fn()}, locale:{register(ns,code,dict){dictionaries[code]=dict},bind(){return key=>lang ? dictionaries[lang][key] : key}},
    slots:{register(opts,component){return component},inject(name,fn){if(name==='conversation.view') tab=fn()}},
  })
  const root = runtime.render(tab,{sessionId:'A'})
  root.render()
  const panel = typeof root.tree.type === 'function' ? runtime.render(root.tree.type,root.tree.props) : root
  if (panel !== root) panel.render()
  return {panel,requests,root,dictionaries}
}
function locate(node, match) {
  if (!node || typeof node !== 'object') return
  if (match(node)) return node
  for (const child of Object.values(node)) {
    const found = locate(child,match)
    if (found) return found
  }
}
const button = (panel,label) => locate(panel.tree,n=>n.type==='button' && n.props?.children?.includes(label)).props
const settle = () => new Promise(resolve=>setImmediate(resolve))

test('Memory drops both cached reads immediately when either endpoint denies access', async()=>{
  for (const denied of [0,1]) {
    const {requests,panel} = conversation('dsh-memory')
    requests[0].respond(200,{lastSearch:{query:'private-recall'}})
    requests[1].respond(200,{summary:'private-snapshot'})
    await settle()
    assert.match(JSON.stringify(panel.render()),/private-recall/)
    button(panel,'refresh').onClick()
    requests[2+denied].respond(denied ? 401 : 403)
    await settle()
    const html = JSON.stringify(panel.render())
    assert.match(html,/owner_required/)
    assert.doesNotMatch(html,/private-/)
    assert.ok(requests[3-denied].signal.aborted)
    button(panel,'retry').onClick()
    requests[4].respond(200,{lastSearch:{query:'authorized-recall'}})
    requests[5].respond(200,{})
    requests[3-denied].respond(200,{lastSearch:{query:'private-late'},summary:'private-late'})
    await settle()
    assert.match(JSON.stringify(panel.render()),/authorized-recall/)
    assert.doesNotMatch(JSON.stringify(panel.tree),/private-/)
    panel.unmount()
  }
})

async function openRouting() {
  const view = conversation('dsh-model-routing')
  const data = {delegations:[{status:'completed',recommendationId:'r1',summary:'private-route'}],rows:[]}
  view.requests[0].respond(200,data)
  await settle()
  locate(view.panel.render(),n=>n.type?.name==='uiListRow').props.onOpen()
  view.panel.render()
  return {...view,data}
}

test('Routing serializes verdicts per recommendation and denial invalidates a pending refresh', async()=>{
  const {requests,panel,data} = await openRouting()
  button(panel,'refresh').onClick()
  panel.render()
  button(panel,'verdict_accept').onClick()
  button(panel,'verdict_rework').onClick()
  assert.equal(requests.length,3)
  requests[2].respond(403)
  await settle()
  assert.match(JSON.stringify(panel.render()),/owner_required/)
  assert.equal(requests[1].signal.aborted,true)
  requests[1].respond(200,data)
  await settle()
  assert.doesNotMatch(JSON.stringify(panel.render()),/private-route|feedback_saved/)
  assert.equal(requests.length,3)
  button(panel,'feedback_retry').onClick()
  panel.render()
  requests[3].respond(200,data)
  await settle()
  assert.equal(locate(panel.render(),n=>n.type?.name==='uiDetailDrawer').props.open,false)
  panel.unmount()
})

test('Routing state denial invalidates a pending verdict without an automatic reload',async()=>{
  const {requests,panel} = await openRouting()
  button(panel,'verdict_rework').onClick()
  button(panel,'refresh').onClick()
  panel.render()
  requests[2].respond(401)
  await settle()
  assert.match(JSON.stringify(panel.render()),/owner_required/)
  assert.equal(requests[1].signal.aborted,true)
  requests[1].respond(200,{ok:true})
  await settle()
  assert.doesNotMatch(JSON.stringify(panel.render()),/private-route|feedback_saved/)
  assert.equal(requests.length,3)
  panel.unmount()
})

test('Memory retains same-session activity on a transient error and resets on session change',async()=>{
  const {requests,panel,root} = conversation('dsh-memory')
  requests[0].respond(200,{lastSearch:{query:'previous-activity'}})
  requests[1].respond(200,{summary:'previous-snapshot'})
  await settle()
  panel.render()
  button(panel,'refresh').onClick()
  requests[2].respond(503)
  requests[3].respond(200,{summary:'latest-snapshot'})
  await settle()
  const tree = JSON.stringify(panel.render())
  assert.match(tree,/previous-activity/)
  assert.match(tree,/HTTP 503/)
  assert.match(tree,/latest-snapshot/)
  button(panel,'refresh').onClick()
  const firstKey = root.tree.props.key
  assert.notEqual(root.render({sessionId:'B'}).props.key,firstKey)
  panel.unmount()
  assert.ok(requests[4].signal.aborted && requests[5].signal.aborted)
})

test('Routing retries the exact failed verdict and refreshes only after success',async()=>{
  const {requests,panel} = await openRouting()
  button(panel,'verdict_rework').onClick()
  requests[1].respond(503)
  await settle()
  assert.match(JSON.stringify(panel.render()),/feedback_failed/)
  assert.equal(requests.length,2)
  button(panel,'feedback_retry').onClick()
  assert.equal(requests[2].body,requests[1].body)
  assert.deepEqual(JSON.parse(requests[2].body),{recommendationId:'r1',verdict:'rework'})
  requests[2].respond(200,{ok:true})
  await settle()
  assert.match(JSON.stringify(panel.render()),/feedback_saved/)
  assert.equal(requests.length,4)
  assert.match(requests[3].url,/model-routing\/state/)
  panel.unmount()
})

test('Routing hides previous data and closes details before a changed query completes',async()=>{
  const {requests,panel,data} = await openRouting()
  button(panel,'refresh').onClick()
  panel.render()
  requests[1].respond(200,{...data,nextCursor:123})
  await settle()
  panel.render()
  button(panel,'older').onClick()
  assert.doesNotMatch(JSON.stringify(panel.render()),/private-route/)
  assert.match(requests[2].url,/before=123/)
  requests[2].respond(200,data)
  await settle()
  assert.equal(locate(panel.render(),n=>n.type?.name==='uiDetailDrawer').props.open,false)
  panel.unmount()
})

const contextData = {sessionId:'A',version:4,available:true,measuredAt:1000,mode:'shadow',action:'proposed',
  budget:10000,tokens:7500,window:14096,reserve:4096,remaining:2500,pressure:'high',band:'elevated',
  proposal:{count:3,estimatedSavings:900,partial:true},memory:{included:0,omitted:1},
  safety:{mutation:'none',recovery:true},accounting:{pairs:3,partial:true,reductionTokens:-120,pages:2,readTokens:320}}

test('Context embeds the canonical kit, translates both locales and opens local details',async()=>{
  const read=file=>fs.readFileSync(path.join(__dirname,file),'utf8')
  assert.ok(read('../../dsh-context/client.js').includes(read('shared-ui-kit.js')))
  for(const lang of ['en','zh']){
    const {panel,requests,dictionaries}=conversation('dsh-context',lang)
    assert.deepEqual(Object.keys(dictionaries.zh),Object.keys(dictionaries.en))
    assert.ok(Object.values(dictionaries[lang]).every(Boolean))
    assert.equal(requests[0].url,'/context-status/session?sessionId=A')
    requests[0].respond(200,contextData)
    await settle()
    const text=JSON.stringify(panel.render())
    const dict=dictionaries[lang]
    for(const k of ['threshold','elevated','partial','pins','readonly']) assert.ok(text.includes(dict[k]),k)
    locate(panel.tree,n=>n.type==='button' && JSON.stringify(n).includes(dict.recovery)).props.onClick()
    const drawer=JSON.stringify(panel.render())
    assert.ok(drawer.includes(dict.growth))
    assert.match(drawer,/120/)
    assert.equal(requests.length,1)
    panel.unmount()
  }
})

test('Context refresh coalesces reads, limits stale data and clears denial before manual retry',async()=>{
  for(const code of [401,403]){
    const {requests,panel}=conversation('dsh-context')
    requests[0].respond(200,contextData)
    await settle()
    panel.render()
    const click=button(panel,'refresh').onClick
    click();click()
    assert.equal(requests.length,2)
    requests[1].respond(500,{error:'secret'})
    await settle()
    const stale=JSON.stringify(panel.render())
    assert.match(stale,/stale/)
    assert.match(stale,/75%/)
    assert.doesNotMatch(stale,/secret|candidates|pins|pages/)
    button(panel,'retry').onClick()
    requests[2].respond(code)
    await settle()
    const denied=JSON.stringify(panel.render())
    assert.match(denied,/denied/)
    assert.doesNotMatch(denied,/75%|measured|pins|pages|candidates/)
    button(panel,'retry').onClick()
    requests[3].respond(200,{sessionId:'A',available:false,invalidated:'scope-changed'})
    await settle()
    assert.match(JSON.stringify(panel.render()),/scope-changed/)
    panel.unmount()
  }
})

test('Context clamps the meter only and rejects inconsistent or wrong-session estimates',async()=>{
  for(const tokens of [0,9000,10000,10500,123]){
    const {panel,requests}=conversation('dsh-context')
    requests[0].respond(200,{...contextData,tokens,remaining:tokens===123?0:Math.max(0,10000-tokens)})
    await settle()
    const tree=panel.render()
    const meter=locate(tree,n=>n.type==='meter')
    if(tokens===123) assert.equal(meter,undefined)
    else assert.equal(meter.props.value,Math.min(tokens,10000))
    if(tokens===10500) assert.match(JSON.stringify(tree),/105%/)
    if(tokens===10000) assert.match(JSON.stringify(tree),/full/)
    button(panel,'refresh').onClick()
    requests[1].respond(200,{...contextData,sessionId:'B'})
    await settle()
    assert.doesNotMatch(JSON.stringify(panel.render()),/75%|measured|candidates/)
    panel.unmount()
  }
})

test('Context changes panel identity and aborts a late response on unmount',async()=>{
  const {panel,requests,root}=conversation('dsh-context')
  assert.equal(root.render({sessionId:'B'}).props.key,'B')
  panel.unmount()
  assert.equal(requests[0].signal.aborted,true)
  requests[0].respond(200,contextData)
  await settle()
  assert.doesNotMatch(JSON.stringify(panel.render()),/75%/)
})

test('Context shows safety without a measurement and removes invalidated preview evidence',async()=>{
  const {requests,panel}=conversation('dsh-context','zh')
  requests[0].respond(200,{...contextData,fallback:'no-scoped-adapter'})
  await settle()
  assert.match(JSON.stringify(panel.render()),/不支持定向写入/)
  button(panel,'刷新').onClick()
  requests[1].respond(200,{...contextData,action:'unavailable',proposal:undefined})
  await settle()
  const changed=JSON.stringify(panel.render())
  assert.match(changed,/暂无有效预览/)
  assert.doesNotMatch(changed,/候选数|预计减少/)
  button(panel,'刷新').onClick()
  requests[2].respond(200,{sessionId:'A',available:false,safety:{mutation:'none',recovery:false}})
  await settle()
  const empty=JSON.stringify(panel.render())
  assert.match(empty,/只读/)
  assert.match(empty,/未启用读取/)
  assert.doesNotMatch(empty,/75%|固定记忆|预计减少/)
  button(panel,'刷新').onClick()
  requests[3].respond(200,{...contextData,mode:'observe',action:'none',memory:null,proposal:undefined})
  await settle()
  const observe=JSON.stringify(panel.render())
  assert.match(observe,/仅观察/)
  assert.doesNotMatch(observe,/预览阈值|固定记忆|候选数/)
  panel.unmount()
})


test('all four clients embed exactly the canonical responsive kit', () => {
  const kit = fs.readFileSync(path.join(__dirname,'shared-ui-kit.js'),'utf8').trim()
  for (const plugin of ['memory','context','model-routing','observability']) {
    const source=fs.readFileSync(path.join(__dirname,'../../dsh-'+plugin+'/client.js'),'utf8')
    assert.ok(source.includes(kit),plugin+' must embed the complete canonical kit')
  }
})

test('metrics retain the fourth card and rows permit wrapping at narrow panel widths', () => {
  const runtime=createRuntime(), kit=loadKit(runtime)
  const metrics=kit.uiMetrics(['active','archived','total','expired'].map(key=>({key,label:key,value:0})))
  assert.equal(metrics.props.children.length,4)
  assert.match(JSON.stringify(metrics),/expired/)
  const row=kit.uiListRow({title:'long'.repeat(80),status:'status'.repeat(50),onOpen(){}})
  const button=findHost(row,n=>n.type==='button')
  assert.equal(button.props.style.flexWrap,'wrap')
  assert.equal(kit.uiSectionTitle('Title').props.style.flexWrap,'wrap')
})

test('status text uses the theme label rather than a low-contrast state fill and long labels wrap', () => {
  const kit = loadKit(createRuntime())
  for (const tone of ['idle','ok','warn','fail']) {
    const badge = kit.uiStatusBadge(tone, 'long-status'.repeat(30))
    assert.match(badge.props.style.color, /dsw-alias-label-primary/)
    assert.equal(badge.props.style.overflowWrap, 'anywhere')
    assert.match(badge.props.children[0].props.style.background, /dsw-alias-state-/)
  }
  const meta = 'session-'.repeat(100)
  const header = kit.uiPageHeader({title:'Context',meta})
  assert.equal(findHost(header, n => n.props.children?.includes(meta)).props.style.overflowWrap, 'anywhere')
})

test('Routing loaded-decision search and reset stay local and close incompatible details',async()=>{
  const {panel,requests}=await openRouting()
  const drawer=locate(panel.tree,n=>n.type?.name==='uiDetailDrawer')
  assert.equal(drawer.props.hostRef,panel.tree.props.ref)
  const search=locate(panel.tree,n=>n.type?.name==='uiSearch' && n.props.label==='decision_search')
  search.props.onCommit('no-matching-model')
  let tree=panel.render()
  assert.equal(requests.length,1)
  assert.match(JSON.stringify(tree),/decision_no_matches/)
  assert.equal(locate(tree,n=>n.type?.name==='uiDetailDrawer').props.open,false)
  button(panel,'clear_filters').onClick()
  tree=panel.render()
  assert.ok(locate(tree,n=>n.type?.name==='uiListRow'))
  assert.equal(requests.length,1)
  panel.unmount()
})

test('Routing evidence controls have bilingual parity and denial clears search',async()=>{
  const {panel,requests,dictionaries}=await openRouting()
  for(const key of ['model_mismatch','mismatch_hint','decision_search','evidence_filter','evidence_all',
    'evidence_match','evidence_mismatch','evidence_unknown','decision_matches','decision_no_matches',
    'request_mode','mode_strict','mode_alias','mode_preferred','mode_auto']) {
    assert.equal(typeof dictionaries.en[key],'string',key)
    assert.equal(typeof dictionaries.zh[key],'string',key)
  }
  locate(panel.tree,n=>n.type?.name==='uiSearch').props.onCommit('private-search')
  panel.render()
  button(panel,'refresh').onClick();panel.render()
  requests[1].respond(403)
  await settle()
  assert.doesNotMatch(JSON.stringify(panel.render()),/private-search|private-route/)
  panel.unmount()
})


test('Routing keeps decision filters resettable when refresh returns zero loaded records',async()=>{
  const {panel,requests}=await openRouting()
  locate(panel.tree,n=>n.type?.name==='uiSearch').props.onCommit('query')
  panel.render()
  button(panel,'refresh').onClick();panel.render()
  requests[1].respond(200,{delegations:[],rows:[]})
  await settle()
  panel.render()
  assert.ok(locate(panel.tree,n=>n.type?.name==='uiSearch'))
  button(panel,'clear_filters').onClick()
  panel.render()
  assert.equal(locate(panel.tree,n=>n.type?.name==='uiSearch').props.value,'')
  panel.unmount()
})

test('Context Budget details show localized composition without a second read',async()=>{
  for (const lang of ['en','zh']) {
    const {panel,requests,dictionaries}=conversation('dsh-context',lang)
    const dict=dictionaries[lang]
    const composition={source:'host-token-meter',basis:'usage',scannedNodes:256,totalNodes:260,
      system:500,conversation:3500,toolResults:2000,other:0,unscannedSurface:100,pending:1000,unattributed:400}
    requests[0].respond(200,{...contextData,composition})
    await settle()
    panel.render()
    button(panel,dict.details).onClick()
    const tree=panel.render()
    const chart=locate(tree,n=>n.props?.role==='img' && n.props['aria-label']?.startsWith(dict.compositionAllocation))
    assert.ok(chart,'validated nonzero input renders allocation')
    const segments=chart.props.children
    assert.equal(segments.length,6,'zero bucket has no visual segment')
    assert.equal(segments.reduce((sum,segment)=>sum+segment.props.style.flexGrow,0),contextData.tokens)
    const view=JSON.stringify(tree)
    for (const key of ['composition','compositionUsage','compositionSystem','compositionUnscanned','compositionUnattributed','compositionOther']) {
      assert.ok(view.includes(dict[key]),key)
    }
    assert.equal(requests.length,1)
    button(panel,dict.refresh).onClick()
    requests[1].respond(200,{...contextData,composition:{...composition,pending:900}})
    await settle()
    panel.render()
    button(panel,dict.details).onClick()
    const invalid=panel.render()
    assert.ok(JSON.stringify(invalid).includes(dict.compositionMissing))
    assert.equal(locate(invalid,n=>n.props?.role==='img' && n.props['aria-label']?.startsWith(dict.compositionAllocation)),undefined)
    panel.unmount()
  }
})

test('Context renders history from one response, refreshes it and clears it on denial',async()=>{
  const entry=(tokens,band)=>({measuredAt:1000+tokens,mode:'shadow',action:'none',band,pressure:'normal',
    tokens,budget:10000,reserve:4096,window:14096,remaining:10000-tokens})
  for(const lang of ['en','zh']){
    const {requests,panel,dictionaries}=conversation('dsh-context',lang)
    const dict=dictionaries[lang]
    requests[0].respond(200,{...contextData,
      history:[{...entry(6421,'critical'),privateText:'history-canary'}]})
    await settle()
    let html=JSON.stringify(panel.render())
    assert.ok(html.includes(dict.history),'history label '+lang)
    assert.ok(html.indexOf(dict.recovery)<html.indexOf(dict.history),'current recovery before history '+lang)
    assert.ok(html.includes(dict.critical),'history band '+lang)
    assert.ok(html.includes((6421).toLocaleString()),'history tokens '+lang)
    assert.ok(html.includes((10000-6421).toLocaleString()),'history remaining '+lang)
    assert.doesNotMatch(html,/history-canary/)
    assert.equal(requests.length,1)
    button(panel,dict.refresh).onClick()
    requests[1].respond(503)
    await settle()
    html=JSON.stringify(panel.render())
    assert.ok(html.includes(dict.history),'stale history retained '+lang)
    assert.ok(html.includes(dict.critical),'stale band retained '+lang)
    assert.ok(html.includes(dict.stale),'stale marker '+lang)
    assert.equal(requests.length,2)
    button(panel,dict.retry).onClick()
    requests[2].respond(200,{...contextData,history:[entry(6421,'normal'),entry(7333,'high')]})
    await settle()
    html=JSON.stringify(panel.render())
    assert.ok(html.includes(dict.high),'updated history band '+lang)
    assert.ok(html.includes((7333).toLocaleString()),'updated history tokens '+lang)
    assert.equal(requests.length,3)
    button(panel,dict.refresh).onClick()
    requests[3].respond(403)
    await settle()
    html=JSON.stringify(panel.render())
    assert.ok(html.includes(dict.denied),'denial '+lang)
    assert.ok(!html.includes(dict.history),'denial clears history '+lang)
    assert.ok(!html.includes((6421).toLocaleString()) && !html.includes((7333).toLocaleString()),'denial clears values '+lang)
    assert.equal(requests.length,4)
    button(panel,dict.retry).onClick()
    requests[4].respond(200,{...contextData,history:[entry(8123,'healthy')]})
    await settle()
    html=JSON.stringify(panel.render())
    assert.ok(html.includes((8123).toLocaleString()),'manual retry restores history '+lang)
    assert.equal(requests.length,5)
    panel.unmount()
  }
})

test('Routing exposes all four evidence stages in list rows without a detail request',async()=>{
  for(const lang of ['en','zh']){
    const {panel,requests,dictionaries}=conversation('dsh-model-routing',lang)
    const models={requestedModel:{provider:'p',model:'requested'},route:{provider:'p',model:'recommended'},
      childRequestedModel:{provider:'p',model:'dispatched'}}
    requests[0].respond(200,{delegations:[{status:'completed',recommendationId:'r',summary:'job',...models}],rows:[]})
    await settle()
    const row=locate(panel.render(),n=>n.type?.name==='uiListRow')
    const label=row.props.ariaLabel
    for(const [key,value] of [['fact_requested','p/requested'],['fact_recommended','p/recommended'],['fact_dispatched','p/dispatched'],['fact_responded','—']])
      assert.ok(label.includes(dictionaries[lang][key]+' '+value),label)
    assert.equal(requests.length,1)
    panel.unmount()
  }
})

test('Memory renders session metrics before recall and activity without additional reads',async()=>{
  const {panel,requests}=conversation('dsh-memory')
  requests[0].respond(200,{savedCount:3,callCount:6,events:[]})
  requests[1].respond(200,{})
  await settle()
  const html=JSON.stringify(panel.render())
  assert.ok(html.indexOf('memories_saved_here')<html.indexOf('recent_recall'))
  assert.ok(html.indexOf('recent_recall')<html.indexOf('recent_activity'))
  assert.equal(requests.length,2)
  panel.unmount()
})

test('Context allocation stays separate from budget reserve, and disappears during stale or denied reads',async()=>{
  const {panel,requests,dictionaries}=conversation('dsh-context','en')
  const dict=dictionaries.en
  const composition={source:'host-token-meter',basis:'estimated',scannedNodes:1,totalNodes:1,
    system:0,conversation:contextData.tokens,toolResults:0,other:0,unscannedSurface:0,pending:0,unattributed:0}
  requests[0].respond(200,{...contextData,composition})
  await settle()
  panel.render()
  button(panel,dict.details).onClick()
  const chartIn=tree=>locate(tree,n=>n.props?.role==='img' && n.props['aria-label']?.startsWith(dict.compositionAllocation))
  assert.ok(chartIn(panel.render()))
  assert.equal(requests.length,1)
  button(panel,dict.refresh).onClick()
  requests[1].respond(503)
  await settle()
  assert.equal(chartIn(panel.render()),undefined)
  button(panel,dict.retry).onClick()
  requests[2].respond(200,{...contextData,composition:{...composition,conversation:contextData.tokens-1,unscannedSurface:1}})
  await settle()
  panel.render()
  button(panel,dict.details).onClick()
  assert.equal(chartIn(panel.render()),undefined,'fully scanned attribution cannot hide a positive unscanned bucket')
  button(panel,dict.refresh).onClick()
  requests[3].respond(403)
  await settle()
  assert.equal(chartIn(panel.render()),undefined)
  assert.doesNotMatch(JSON.stringify(panel.tree),new RegExp(dict.compositionAllocation))
  panel.unmount()
})

test('Routing registry lists configuration and aliases without inferring task eligibility or adding requests',async()=>{
  for(const lang of ['en','zh']){
    const {panel,requests,dictionaries}=conversation('dsh-model-routing',lang)
    const dict=dictionaries[lang]
    const routes=[
      {provider:'fixture',model:'configured-a',enabled:true,tier:'frontier',tools:true,images:false,local:false,contextWindow:128000},
      {provider:'fixture',model:'configured-b',enabled:false,tools:false,local:true,contextWindow:null},
    ]
    requests[0].respond(200,{delegations:[],rows:[],routes,modelAliases:{'fixture-alias':'fixture/configured-a'}})
    await settle()
    const tree=panel.render()
    const registry=locate(tree,n=>n.type==='details'&&JSON.stringify(n.props.children[0]).includes(dict.registry))
    assert.ok(registry)
    const html=JSON.stringify(registry)
    for(const value of [dict.registry_hint,dict.registry_aliases,'fixture/configured-a','fixture/configured-b','fixture-alias',dict.registry_images+' · '+dict.registry_unknown,dict.registry_state+' · '+dict.registry_no,(128000).toLocaleString()])
      assert.ok(html.includes(value),value)
    assert.ok(html.includes(dict.registry_count.replace('{n}','2').replace('{enabled}','1')))
    assert.equal(requests.length,1)
    button(panel,dict.refresh).onClick()
    panel.render()
    requests[1].respond(403)
    await settle()
    assert.doesNotMatch(JSON.stringify(panel.render()),/fixture\/(configured-a|configured-b)|fixture-alias/)
    assert.equal(requests.length,2)
    panel.unmount()
  }
})
