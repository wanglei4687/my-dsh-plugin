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
      return { type, props: { ...(props ?? {}), children: children.flat(Infinity) } }
    },
    useState(initial) { return current.useState(initial) },
    useRef(initial) { return current.useRef(initial) },
    useEffect(fn, deps) { return current.useEffect(fn, deps) },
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
    + '\n;globalThis.__kit = { uiSearch, uiDetailDrawer, uiListRow, uiSegmented, uiAsyncState }'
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
