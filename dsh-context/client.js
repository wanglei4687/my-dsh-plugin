window.__ModuleLoader__.load({
  id: '@local/dsh-context',
  factory(require) {
    const React = require('react')
    const h = React.createElement
    const { useState, useEffect, useRef } = React

// Inlined verbatim from scripts/ui/shared-ui-kit.js
// ---- DSH plugin UI kit (Phase 1) ----
// Canonical source. Inline this file verbatim into each plugin client.
// Scope: h, React, useState, useEffect, useRef must be in scope.
// No imports, JSX, fixed brand palette, or factory-level side effects.

// ---- theme tokens ----

const UI = {
  ok: 'var(--dsw-alias-state-success-primary, #30a46c)',
  fail: 'var(--dsw-alias-state-error-primary, #e5484d)',
  warn: 'var(--dsw-alias-state-warn-primary, #f5a623)',
  idle: 'var(--dsw-alias-state-idle-primary, #687076)',
  accent: 'var(--dsw-alias-brand-primary, #3e63dd)',
  accentSoft: 'color-mix(in srgb, var(--dsw-alias-brand-primary, #3e63dd) 12%, transparent)',
  text: 'var(--dsw-alias-label-primary, CanvasText)',
  text2: 'var(--dsw-alias-label-secondary, rgba(128,128,128,.75))',
  border: 'var(--dsw-alias-border-l1, rgba(128,128,128,.28))',
  borderStrong: 'var(--dsw-alias-border-l2, rgba(128,128,128,.45))',
  surface: 'var(--dsw-alias-bg-layer-1, rgba(128,128,128,.06))',
  bg: 'var(--dsw-alias-bg-base, Canvas)',
}
const UI_MONO = 'ui-monospace, SFMono-Regular, Menlo, Consolas, monospace'

// ---- formatting helpers ----

function uiInterp(template, params) {
  return String(template).replace(/\{(\w+)\}/g, (_, k) =>
    params && params[k] != null ? String(params[k]) : `{${k}}`)
}
function uiFmtNum(n) {
  return Number.isFinite(n) ? n.toLocaleString() : '—'
}
function uiFmtTokens(v) {
  if (v == null || !Number.isFinite(v)) return '—'
  if (v >= 1e6) return (v / 1e6).toFixed(v % 1e6 === 0 ? 0 : 1) + 'M'
  if (v >= 1e3) return (v / 1e3).toFixed(1) + 'k'
  return String(v)
}
function uiFmtMs(v) {
  if (v == null || !Number.isFinite(v)) return '—'
  if (v < 1000) return Math.round(v) + 'ms'
  return (v / 1000).toFixed(1) + 's'
}
function uiFmtTime(iso) {
  if (!iso) return '—'
  const d = new Date(iso)
  return Number.isNaN(d.getTime()) ? '—' : d.toLocaleTimeString()
}
function uiFmtDate(iso) {
  if (!iso) return '—'
  const d = new Date(iso)
  return Number.isNaN(d.getTime()) ? '—' : d.toLocaleString()
}
function uiFmtRelative(iso, labels) {
  if (!iso) return '—'
  const d = new Date(iso)
  if (Number.isNaN(d.getTime())) return '—'
  const s = Math.max(0, (Date.now() - d.getTime()) / 1000)
  if (s < 60) return labels?.justNow ?? 'just now'
  if (s < 3600) return uiInterp(labels?.min ?? '{n}m ago', { n: Math.floor(s / 60) })
  if (s < 86400) return uiInterp(labels?.hour ?? '{n}h ago', { n: Math.floor(s / 3600) })
  return uiInterp(labels?.day ?? '{n}d ago', { n: Math.floor(s / 86400) })
}
function uiShortId(id, n) {
  if (!id) return '—'
  const max = n ?? 26
  return id.length > max ? id.slice(0, Math.max(1, max - 1)) + '…' : id
}

// ---- primitives ----

const uiBtnStyle = {
  display: 'inline-flex', alignItems: 'center', justifyContent: 'center', gap: '6px',
  fontSize: '13px', fontFamily: 'inherit', lineHeight: 1.35, minHeight: '36px',
  padding: '6px 12px', borderRadius: '8px', cursor: 'pointer',
  border: '1px solid ' + UI.borderStrong, background: 'transparent', color: 'inherit',
}
function uiBtn(label, onClick, opts) {
  const o = opts || {}
  return h('button', {
    type: 'button', onClick, disabled: o.disabled, title: o.title,
    'aria-label': o.ariaLabel, 'aria-pressed': o.active == null ? undefined : !!o.active,
    'aria-expanded': o.expanded == null ? undefined : !!o.expanded,
    style: { ...uiBtnStyle,
      background: o.active ? UI.accentSoft : (o.background ?? 'transparent'),
      color: o.active ? UI.accent : o.color,
      borderColor: o.active ? UI.accent : undefined,
      opacity: o.disabled ? .45 : 1,
      cursor: o.disabled ? 'default' : 'pointer',
      ...o.style },
  }, label)
}
function uiCard(children, opts) {
  const o = opts || {}
  return h('div', {
    role: o.role, 'aria-label': o.ariaLabel,
    style: {
      padding: o.padding ?? '16px', borderRadius: '12px',
      border: '1px solid ' + UI.border, background: o.background ?? UI.surface,
      display: 'flex', flexDirection: 'column', gap: o.gap ?? 12,
      minWidth: 0, ...o.style,
    },
  }, children)
}
function uiSectionTitle(label, right) {
  return h('div', {
    style: { display: 'flex', alignItems: 'center', justifyContent: 'space-between', flexWrap: 'wrap', overflowWrap: 'anywhere', gap: 8 },
  },
    h('span', { style: { fontSize: '14px', fontWeight: 600 } }, label),
    right ?? null)
}
function uiMetric(label, value, opts) {
  const o = opts || {}
  return h('div', { title: o.title, style: { minWidth: 0 } },
    h('div', { style: { fontSize: '12px', color: UI.text2 } }, label),
    h('div', { style: { fontSize: '22px', fontWeight: 650, lineHeight: 1.25, marginTop: '4px',
      fontVariantNumeric: 'tabular-nums', overflowWrap: 'anywhere' } }, value ?? '—'),
    o.hint ? h('div', { style: { fontSize: '12px', color: UI.text2, marginTop: '4px' } }, o.hint) : null)
}
function uiChip(text, opts) {
  const o = opts || {}
  return h('span', {
    title: o.title,
    style: {
      display: 'inline-flex', alignItems: 'center', minHeight: '24px',
      padding: '2px 8px', borderRadius: '999px', fontSize: '12px', lineHeight: 1.35,
      border: '1px solid ' + UI.border, background: UI.surface, color: o.color,
      maxWidth: '100%', overflowWrap: 'anywhere', ...o.style,
    },
  }, text)
}
function uiStatusColor(status) {
  return status === 'ok' ? UI.ok : status === 'fail' ? UI.fail
    : status === 'warn' ? UI.warn : UI.idle
}
function uiStatusDot(status) {
  const color = uiStatusColor(status)
  return h('span', {
    'aria-hidden': 'true',
    style: {
      display: 'inline-block', width: '8px', height: '8px', borderRadius: '50%',
      background: color, flexShrink: 0,
    },
  })
}
function uiStatusBadge(status, label) {
  return h('span', {
    style: { display: 'inline-flex', alignItems: 'center', gap: '6px', fontSize: '12px',
      color: UI.text, minWidth: 0, maxWidth: '100%', overflowWrap: 'anywhere' },
  }, uiStatusDot(status), label)
}
function uiEmpty(text) {
  return h('div', {
    style: {
      padding: '32px 16px', textAlign: 'center', color: UI.text2, fontSize: '13px',
      border: '1px dashed ' + UI.border, borderRadius: '12px',
    },
  }, text)
}
function uiErrorBox(text) {
  return h('div', {
    role: 'alert',
    style: {
      fontSize: '13px', color: UI.fail, padding: '12px', borderRadius: '8px',
      border: '1px solid ' + UI.fail, overflowWrap: 'anywhere',
    },
  }, text)
}
function uiLoading(text) {
  return h('div', { role: 'status', style: { fontSize: '13px', color: UI.text2, padding: '8px 0' } }, text)
}
// Two-line session cell: title on top, truncated monospace ID below, full ID on hover.
function uiSessionCell(id, titles) {
  if (!id) return '—'
  const title = titles && titles[id]
  return h('span', { title: id, style: { display: 'block', maxWidth: '26ch', overflow: 'hidden' } },
    h('span', {
      style: {
        display: 'block', whiteSpace: 'nowrap', overflow: 'hidden', fontSize: '12px',
        textOverflow: 'ellipsis', fontWeight: title ? 500 : 400, opacity: title ? 1 : .55,
      },
    }, title ?? '—'),
    h('span', {
      style: {
        display: 'block', fontFamily: UI_MONO, fontSize: '12px', opacity: .55,
        whiteSpace: 'nowrap', overflow: 'hidden', textOverflow: 'ellipsis',
      },
    }, id))
}

// ---- Phase 1 page composition ----

function uiPageHeader({ title, subtitle, actions, meta }) {
  return h('header', { style: { display: 'flex', alignItems: 'flex-start', justifyContent: 'space-between',
    gap: '16px', flexWrap: 'wrap', minWidth: 0 } },
    h('div', { style: { minWidth: 0, flex: '1 1 320px' } },
      h('h1', { style: { margin: 0, fontSize: '28px', lineHeight: 1.2, fontWeight: 650,
        overflowWrap: 'anywhere' } }, title),
      subtitle ? h('div', { style: { marginTop: '6px', color: UI.text2, fontSize: '13px', lineHeight: 1.5,
        overflowWrap: 'anywhere' } }, subtitle) : null,
      meta ? h('div', { style: { marginTop: '6px', color: UI.text2, fontSize: '12px', overflowWrap: 'anywhere' } }, meta) : null),
    actions ? h('div', { style: { display: 'flex', gap: '8px', alignItems: 'center', flexWrap: 'wrap' } }, actions) : null)
}

function uiMetrics(items) {
  return h('div', { style: { display: 'grid', gridTemplateColumns: 'repeat(auto-fit,minmax(min(100%,180px),1fr))',
    gap: '12px', minWidth: 0 } },
    (items ?? []).map((item, index) => h('div', {
      key: item.key ?? index,
      title: item.title,
      style: { padding: '14px 16px', border: '1px solid ' + UI.border, borderRadius: '12px',
        background: UI.surface, minWidth: 0 },
    },
      h('div', { style: { color: UI.text2, fontSize: '12px', overflowWrap: 'anywhere' } }, item.label),
      h('div', { style: { color: item.tone ? uiStatusColor(item.tone) : UI.text, fontSize: '26px', lineHeight: 1.2,
        fontWeight: 650, marginTop: '6px', fontVariantNumeric: 'tabular-nums', overflowWrap: 'anywhere' } },
        item.value ?? '—'),
      item.hint ? h('div', { style: { color: UI.text2, fontSize: '12px', lineHeight: 1.45, marginTop: '6px', overflowWrap: 'anywhere' } }, item.hint) : null)))
}

function uiSegmented({ label, value, options, onChange, disabled }) {
  return h('div', { role: 'group', 'aria-label': label, style: { display: 'inline-flex', alignItems: 'center',
    flexWrap: 'wrap', gap: '2px', padding: '2px', border: '1px solid ' + UI.border, borderRadius: '10px',
    minHeight: '36px' } },
    (options ?? []).map(option => h('button', {
      key: option.value, type: 'button', disabled: disabled || option.disabled,
      'aria-pressed': value === option.value, onClick: () => onChange(option.value),
      style: { ...uiBtnStyle, minHeight: '36px', padding: '5px 10px', border: 'none', borderRadius: '7px',
        background: value === option.value ? UI.accentSoft : 'transparent',
        color: value === option.value ? UI.accent : UI.text2,
        opacity: disabled || option.disabled ? .45 : 1,
        cursor: disabled || option.disabled ? 'default' : 'pointer' },
    }, option.label, option.count == null ? null : ' · ' + option.count)))
}

function uiSearch({ value, onCommit, label, placeholder, disabled }) {
  const [draft, setDraft] = useState(value ?? '')
  const [composing, setComposing] = useState(false)
  const callback = useRef(onCommit)
  callback.current = onCommit
  useEffect(() => { if (!composing) setDraft(value ?? '') }, [value])
  useEffect(() => {
    if (disabled || composing || draft === (value ?? '')) return undefined
    const timer = setTimeout(() => callback.current?.(draft), 180)
    return () => clearTimeout(timer)
  }, [draft, value, disabled, composing])
  const commit = () => { if (!composing) callback.current?.(draft) }
  return h('label', { style: { display: 'flex', flexDirection: 'column', gap: '5px', minWidth: 'min(100%,220px)',
    flex: '1 1 260px', color: UI.text2, fontSize: '12px' } },
    label,
    h('input', {
      type: 'search', value: draft, disabled, placeholder, 'aria-label': label,
      onChange: event => setDraft(event.target.value),
      onCompositionStart: () => { setComposing(true) },
      onCompositionEnd: event => { setComposing(false); setDraft(event.target.value) },
      onBlur: commit,
      onKeyDown: event => {
        if (event.key === 'Enter' && !event.isComposing && event.keyCode !== 229) { event.preventDefault(); commit() }
        if (event.key === 'Escape' && draft && !event.isComposing && event.keyCode !== 229) {
          event.stopPropagation(); setDraft(''); callback.current?.('')
        }
      },
      style: { width: '100%', boxSizing: 'border-box', minHeight: '36px', padding: '6px 10px',
        border: '1px solid ' + UI.borderStrong, borderRadius: '8px', background: UI.bg, color: UI.text,
        font: 'inherit', fontSize: '14px', opacity: disabled ? .45 : 1 },
    }))
}

function uiListRow({ title, meta, status, leading, trailing, onOpen, selected, ariaLabel }) {
  return h('div', { role: 'listitem', style: { minWidth: 0 } },
    h('button', {
      type: 'button', onClick: onOpen, 'aria-label': ariaLabel, 'aria-haspopup': 'dialog',
      'aria-expanded': !!selected,
      style: { width: '100%', minHeight: '56px', boxSizing: 'border-box', display: 'flex', alignItems: 'center', flexWrap: 'wrap',
        gap: '12px', padding: '12px 14px', textAlign: 'left', font: 'inherit', color: UI.text,
        border: '1px solid ' + (selected ? UI.accent : UI.border), borderRadius: '10px',
        background: selected ? UI.accentSoft : 'transparent', cursor: 'pointer' },
    },
      leading ?? null,
      h('span', { style: { display: 'flex', flexDirection: 'column', gap: '5px', flex: '1 1 180px', minWidth: 0 } },
        h('span', { style: { fontSize: '14px', fontWeight: 600, lineHeight: 1.4, overflowWrap: 'anywhere' } }, title),
        meta ? h('span', { style: { fontSize: '12px', color: UI.text2, lineHeight: 1.45, overflowWrap: 'anywhere' } }, meta) : null),
      status ? h('span', { style: { flex: '0 1 auto', fontSize: '12px', minWidth: 0, overflowWrap: 'anywhere' } }, status) : null,
      trailing ?? null))
}

// Render as h(uiDetailDrawer, props), not as a direct function call.
// Desktop (>=900px) is non-modal; narrow viewports are modal and trap focus.
function uiDetailDrawer({ open, onClose, title, children, closeLabel, fallbackFocusRef, width, hostRef }) {
  const [mobile, setMobile] = useState(() => typeof window !== 'undefined' && window.innerWidth < 900)
  const rootRef = useRef(null)
  const titleRef = useRef(null)
  const returnFocus = useRef(null)
  const closeRef = useRef(onClose)
  closeRef.current = onClose
  useEffect(() => {
    // Measure the HOST panel/container width (ResizeObserver), not the window,
    // so a narrow panel hosted in a wide window still renders modal. Fall back
    // to matchMedia when a host element or ResizeObserver is unavailable.
    const host = hostRef?.current
    if (host && typeof ResizeObserver === 'function') {
      if (typeof host.clientWidth === 'number' && host.clientWidth > 0) setMobile(host.clientWidth < 900)
      const ro = new ResizeObserver(entries => {
        const w = entries && entries.length ? entries[entries.length - 1].contentRect?.width ?? 0 : 0
        if (w > 0) setMobile(w < 900)
      })
      ro.observe(host)
      return () => ro.disconnect()
    }
    if (typeof window === 'undefined' || typeof window.matchMedia !== 'function') return undefined
    const media = window.matchMedia('(max-width: 899px)')
    const update = () => setMobile(media.matches)
    update()
    if (media.addEventListener) media.addEventListener('change', update)
    else media.addListener?.(update)
    return () => {
      if (media.removeEventListener) media.removeEventListener('change', update)
      else media.removeListener?.(update)
    }
  }, [])
  useEffect(() => {
    if (!open) return undefined
    returnFocus.current = document.activeElement
    titleRef.current?.focus()
    return () => {
      const target = returnFocus.current
      setTimeout(() => {
        if (target?.isConnected && typeof target.focus === 'function') target.focus()
        else if (fallbackFocusRef?.current?.isConnected) fallbackFocusRef.current.focus()
      }, 0)
    }
  }, [open])
  useEffect(() => {
    if (!open) return undefined
    // Escape closes in BUBBLE phase so a nested (inner) modal can stopPropagation
    // in CAPTURE phase and win — innermost-first close. The Tab trap stays in
    // capture so it intercepts before default focus handling.
    const onEscape = event => {
      // Non-modal (wide host) never intercepts Escape — it belongs to the host
      // composer. IME composition (isComposing / keyCode 229) and already-handled
      // events (defaultPrevented) are never treated as a close intent.
      if (!mobile) return
      if (event.key === 'Escape' && !event.isComposing && !event.defaultPrevented && event.keyCode !== 229) {
        event.preventDefault(); event.stopPropagation(); closeRef.current?.(); return
      }
    }
    const onKey = event => {
      if (event.key === 'Escape') return
      if (event.key !== 'Tab' || !mobile || !rootRef.current) return
      const items = [...rootRef.current.querySelectorAll('button:not([disabled]),a[href],input:not([disabled]),select:not([disabled]),textarea:not([disabled]),[tabindex]:not([tabindex="-1"])')]
        .filter(node => node.getClientRects().length > 0)
      if (!items.length) { event.preventDefault(); titleRef.current?.focus(); return }
      const first = items[0], last = items[items.length - 1], active = document.activeElement
      const indexed = items.includes(active)
      if (event.shiftKey && (active === first || !indexed)) { event.preventDefault(); last.focus() }
      else if (!event.shiftKey && (active === last || !indexed)) { event.preventDefault(); first.focus() }
    }
    document.addEventListener('keydown', onKey, true)
    document.addEventListener('keydown', onEscape)
    return () => {
      document.removeEventListener('keydown', onKey, true)
      document.removeEventListener('keydown', onEscape)
    }
  }, [open, mobile])
  if (!open) return null
  return h('div', {
    ref: rootRef, role: 'dialog', 'aria-modal': mobile ? 'true' : undefined,
    'aria-label': typeof title === 'string' ? title : closeLabel ?? 'Details',
    style: { position: 'fixed', zIndex: 1000, top: 0, right: 0, bottom: 0,
      width: mobile ? '100%' : 'min(' + (width ?? 520) + 'px,100vw)', boxSizing: 'border-box',
      display: 'flex', flexDirection: 'column', background: UI.bg, color: UI.text,
      borderLeft: mobile ? 'none' : '1px solid ' + UI.borderStrong,
      boxShadow: mobile ? 'none' : '-12px 0 32px rgba(0,0,0,.16)' },
  },
    h('div', { style: { display: 'flex', alignItems: 'flex-start', gap: '12px', padding: '16px',
      borderBottom: '1px solid ' + UI.border, flexShrink: 0 } },
      h('h2', { ref: titleRef, tabIndex: -1, style: { margin: 0, flex: 1, minWidth: 0, fontSize: '20px',
        lineHeight: 1.35, overflowWrap: 'anywhere', outline: 'none' } }, title),
      uiBtn(closeLabel ?? 'Close', () => closeRef.current?.(), { ariaLabel: closeLabel ?? 'Close' })),
    h('div', { style: { flex: 1, minHeight: 0, overflowY: 'auto', padding: '16px' } }, children))
}

function uiAsyncState({ loading, error, empty, hasData, stale, onRetry, labels, children }) {
  const text = labels ?? {}
  const retry = onRetry ? uiBtn(text.retry ?? 'Retry', onRetry) : null
  if (loading && !hasData) {
    return h('div', { 'aria-busy': 'true' }, uiLoading(text.loading ?? 'Loading…'),
      [0, 1, 2].map(i => h('div', { key: i, 'aria-hidden': 'true', style: { height: '56px', marginTop: '8px',
        borderRadius: '10px', background: UI.surface, border: '1px solid ' + UI.border } })))
  }
  if (error && !hasData) return h('div', { style: { display: 'grid', gap: '10px', justifyItems: 'start' } },
    uiErrorBox((text.error ?? 'Load failed') + (typeof error === 'string' ? ' · ' + error : '')), retry)
  return h(React.Fragment, null,
    error || stale ? h('div', { role: 'alert', style: { display: 'flex', gap: '10px', alignItems: 'center',
      flexWrap: 'wrap', padding: '10px 12px', border: '1px solid ' + UI.warn, borderRadius: '8px',
      color: UI.warn, fontSize: '13px' } },
      h('span', null, error ? (text.staleError ?? 'Refresh failed; showing stale data') + ' · ' + error : (text.stale ?? 'Data may be stale')), retry) : null,
    loading && hasData ? uiLoading(text.refreshing ?? text.loading ?? 'Refreshing…') : null,
    empty ? uiEmpty(text.empty ?? 'No records in this scope.') : children)
}

// ---- table styles ----

const uiTableCell = { padding: '9px 10px', verticalAlign: 'top', whiteSpace: 'nowrap', fontSize: '12px' }
const uiTableNum = { ...uiTableCell, textAlign: 'right', fontVariantNumeric: 'tabular-nums' }

    const labels = {
      title:['Context','上下文'], refresh:['Refresh','刷新'], retry:['Retry','重试'], close:['Close','关闭'],
      session:['Session','会话'], select:['Open a conversation to inspect its context.','打开会话后可查看上下文。'],
      loading:['Reading context…','正在读取上下文…'], measured:['Measured','测量时间'], refreshed:['Refreshed','刷新时间'],
      denied:['Owner access required.','仅会话所有者可查看。'], failed:['Could not load context.','无法加载上下文。'],
      stale:['Refresh failed. Showing the last measurement.','刷新失败，当前显示上次的测量结果。'],
      unavailable:['No current estimate. Check again after the next step.','暂无有效估算，请在下一步执行后刷新。'],
      'scope-changed':['Session changed. Wait for a new step.','会话范围已变化，请等待下一步测量。'],
      'model-limits-changed':['Model or limits changed. Wait for a new step.','模型或额度已变化，请等待下一步测量。'],
      observe:['Observe','观察'], shadow:['Preview','预览'], readonly:['Read-only','只读'],
      healthy:['Healthy','充足'], normal:['Normal','正常'], elevated:['Elevated','压力上升'], high:['High pressure','压力高'], critical:['Critical','压力极高'],
      threshold:['Preview threshold reached','已达到预览阈值'], left:['Input tokens left','剩余输入 Token'],
      used:['Input budget used','输入预算使用率'], reserve:['Output reserve','输出预留'], budget:['Input budget','输入预算'],
      input:['Measured input','估算输入'], window:['Model window','模型窗口'], over:['Tokens over budget','超出预算的 Token'],
      full:['No room left','输入预算已用尽'], tokens:['tokens','Token'], details:['Details','详情'],
      estimate:['Includes pending messages. Final request usage and child budgets may differ.','包含待发送消息。实际请求用量和子 Agent 预算可能不同。'],
      preview:['Preview','预览'], observing:['Observation only. No preview requested.','仅观察，未请求预览。'],
      none:['Below the preview threshold.','尚未达到预览阈值。'], 'turn-unverified':['Current turn could not be verified.','无法确认当前轮次。'],
      missing:['Preview unavailable.','暂无有效预览。'], candidates:['Candidates','候选数'], savings:['Estimated reduction','预计减少'],
      partial:['Partial scan','仅扫描部分内容'], fallback:['Prune requested. Selective writes unavailable. Preview only.','已请求压缩，但不支持定向写入，仅提供预览。'],
      unchanged:['Context leaves history unchanged. Desktop may compact independently.','本插件不修改历史记录，Desktop 可能独立执行压缩。'],
      recovery:['Recovery','原文读取'], enabled:['Reader enabled','已启用读取'], disabled:['Reader disabled','未启用读取'],
      pages:['Pages read','已读取页数'], reads:['Estimated read tokens','读取 Token 估算'], pairs:['Measured replacement pairs','已测量替换对数'],
      growth:['Estimated growth','预计增加'], unknown:['Measurement unavailable','暂无测量数据'],
      recover:['In this conversation, use context_status to find an available result, then context_read to read it. Some originals may be unavailable.','在当前会话中通过 context_status 查询可用结果，再用 context_read 读取。部分原文可能无法恢复。'],
      pins:['Memory pins','固定记忆'], included:['Included','已包含'], omitted:['Omitted','已省略'],
      pinNote:['These counts cannot confirm delivery to the model.','计数无法确认模型是否收到这些记忆。'],
      composition:['Input composition','输入构成'],
      compositionAllocation:['Measured input allocation','已测量输入分配'],
      compositionMissing:['Breakdown unavailable for this measurement.','本次测量暂无分类明细。'],
      compositionCoverage:['Host estimate · {scanned} of {total} messages scanned','宿主估算 · 已扫描 {scanned}/{total} 条消息'],
      compositionUsage:['Calibrated with prior model usage','使用历史模型用量校准'],
      compositionEstimated:['Estimated baseline','估算基线'], compositionNone:['No prior baseline','无历史基线'],
      compositionSystem:['System messages','系统消息'], compositionConversation:['Conversation messages','对话消息'],
      compositionToolResults:['Tool results','工具结果'], compositionOther:['Other messages','其他消息'],
      compositionUnscanned:['Unscanned messages','未扫描消息'], compositionPending:['Pending input','待发送输入'],
      compositionUnattributed:['Unattributed estimate','未归因估算'],
      compositionNote:['Whole-message estimates can include framing and embedded material. Output reserve is shown separately.','整条消息的估算可能包含格式开销和嵌入内容。输出预留单独计量。'],
      history:['History','历史'],
    }
    const count = n => Number.isSafeInteger(n) && n >= 0
    function valid(d) {
      return d?.available === true && [d.tokens,d.budget,d.window,d.reserve,d.remaining,d.measuredAt].every(count) &&
        d.measuredAt > 0 && d.budget > 0 && d.window-d.reserve === d.budget &&
        d.remaining === Math.max(0,d.budget-d.tokens)
    }
    const historyModes = ['observe','shadow'], historyActions = ['none','unavailable','turn-unverified','proposed','no-gain']
    const historyBands = ['healthy','normal','elevated','high','critical'], historyPressures = ['normal','high']
    function historyRecord(record) {
      if (!record || typeof record !== 'object' || Array.isArray(record)) return null
      const { measuredAt,mode,action,band,pressure,tokens,budget,reserve,window,remaining } = record
      if (![measuredAt,tokens,budget,reserve,window,remaining].every(count) || !measuredAt || !budget ||
          !historyModes.includes(mode) || !historyActions.includes(action) || !historyBands.includes(band) ||
          !historyPressures.includes(pressure) || window-reserve !== budget ||
          remaining !== Math.max(0,budget-tokens)) return null
      return { measuredAt,mode,action,band,pressure,tokens,budget,reserve,window,remaining }
    }
    function historyEntries(d) {
      if (!Array.isArray(d?.history) || d.history.length > 16) return []
      return d.history.map(historyRecord).filter(Boolean)
    }
    function summary(d, t, open, choose, stale) {
      const num = uiFmtNum
      const label = (key,value) => t(key)+' · '+value
      const unit = n => num(n)+' '+t('tokens')
      const note = text => h('div',{style:{fontSize:'13px',color:UI.text2,lineHeight:1.55}},text)
      const row = (key,meta) => uiListRow({title:t(key),meta,selected:open===key,
        trailing:'›',onOpen:()=>choose(key)})
      const available = valid(d)
      const a = d.accounting
      const reader = d.safety?.recovery
      const usage = a ? [label('pages',num(a.pages)),label('reads',num(a.readTokens))].join(' · ') : t('unknown')
      const delta = Number.isSafeInteger(a?.reductionTokens)
        ? label(a.reductionTokens<0?'growth':'savings',unit(Math.abs(a.reductionTokens))) : t('unknown')
      const p = d.proposal
      const preview = d.mode==='observe' ? t('observing')
        : p && ['proposed','no-gain'].includes(d.action) ? [label('candidates',num(p.count)),
          label('savings',unit(p.estimatedSavings)),p.partial && t('partial')].filter(Boolean).join(' · ')
        : d.action==='turn-unverified' ? t('turn-unverified')
        : d.action==='none' && d.pressure==='normal' ? t('none') : t('missing')
      const fallback = d.fallback==='no-scoped-adapter'
      const composition = d.composition
      const buckets = {system:'compositionSystem',conversation:'compositionConversation',toolResults:'compositionToolResults',
        other:'compositionOther',unscannedSurface:'compositionUnscanned',pending:'compositionPending',unattributed:'compositionUnattributed'}
      const pieces = Object.keys(buckets).map(key=>composition?.[key])
      const basis = { usage:'compositionUsage',estimated:'compositionEstimated',none:'compositionNone' }
      const showComposition = available && composition?.source==='host-token-meter' &&
        Object.hasOwn(basis,composition.basis) && count(composition.totalNodes) &&
        composition.scannedNodes===Math.min(256,composition.totalNodes) &&
        (composition.scannedNodes<composition.totalNodes || composition.unscannedSurface===0) && pieces.every(count) &&
        pieces.reduce((sum,value)=>sum+value,0)===d.tokens
      // Only divide the measured input, never the model window or output reserve.
      // Seven ordered tones derived from the host theme; the adjacent legend carries exact values.
      const shades = [UI.accent, 'color-mix(in srgb, '+UI.accent+' 70%, '+UI.text+')',
        UI.idle, 'color-mix(in srgb, '+UI.idle+' 55%, '+UI.bg+')', UI.text2,
        'color-mix(in srgb, '+UI.accent+' 45%, '+UI.bg+')', UI.text]
      const allocation = showComposition ? Object.entries(buckets).map(([key,text],index)=>
        ({key,text,value:composition[key],color:shades[index]}))
        .filter(part=>part.key!=='unscannedSurface' || composition.scannedNodes<composition.totalNodes) : []
      const breakdown = h('section',{ 'aria-label':t('composition'),style:{display:'grid',gap:'8px'} },
        h('strong',null,t('composition')),
        showComposition ? h(React.Fragment,null,
          note(uiInterp(t('compositionCoverage'),{scanned:num(composition.scannedNodes),total:num(composition.totalNodes)}) +
            ' · '+t(basis[composition.basis])),
          d.tokens>0 && h('div',{role:'img','aria-label':t('compositionAllocation')+' · '+unit(d.tokens),
            style:{display:'flex',height:'14px',overflow:'hidden',borderRadius:'5px',border:'1px solid '+UI.borderStrong}},
            allocation.filter(part=>part.value>0).map(part=>h('span',{key:part.key,'aria-hidden':true,
              style:{flexGrow:part.value,flexBasis:0,minWidth:0,background:part.color}}))),
          h('div',{role:'list',style:{display:'grid',gap:'6px',minWidth:0}},
            allocation.map(part=>h('div',{key:part.key,role:'listitem',style:{display:'flex',alignItems:'center',
              justifyContent:'space-between',gap:'8px',flexWrap:'wrap',fontSize:'13px',minWidth:0}},
              h('span',{style:{display:'inline-flex',alignItems:'center',gap:'8px',minWidth:0}},
                h('span',{'aria-hidden':true,style:{width:'9px',height:'9px',background:part.color,border:'1px solid '+UI.borderStrong,flexShrink:0,borderRadius:'2px'}},null),
                t(part.text)),
              h('strong',{style:{fontVariantNumeric:'tabular-nums',overflowWrap:'anywhere'}},unit(part.value))))),
          note(t('compositionNote'))) : note(t('compositionMissing')))
      const details = {
        budget:[label('window',unit(d.window)),label('reserve',unit(d.reserve)),label('budget',unit(d.budget)),
          label('input',unit(d.tokens)),label('left',unit(d.remaining)),t('estimate'),breakdown],
        preview:[preview,fallback && t('fallback'),t('unchanged')],
        recovery:[a && label('pairs',num(a.pairs)),a && delta,a?.partial && t('partial'),usage,t('recover')],
      }
      const tone = d.tokens>d.budget ? 'fail' : ['critical','high','elevated'].includes(d.band) ? 'warn' : 'ok'
      const color = tone==='ok' ? UI.accent : uiStatusColor(tone)
      const percent = available ? (Number(BigInt(d.tokens)*1000n/BigInt(d.budget))/10).toLocaleString()+'%' : null
      const fraction = available && num(d.tokens)+' / '+unit(d.budget)
      const badgeStyle = {display:'flex',gap:'8px',alignItems:'center',flexWrap:'wrap'}
      const stack = {display:'grid',gap:'12px',minWidth:0,overflowWrap:'anywhere'}
      const pins = d.memory
      const entries = available ? historyEntries(d) : []
      const history = entries.length ? uiCard(h('div',{style:stack},
        uiSectionTitle(t('history')),
        h('div',{role:'list',style:{display:'grid',gap:'8px',minWidth:0}},
          entries.map((entry,index)=>h('div',{key:index,role:'listitem',
            style:{display:'flex',flexWrap:'wrap',gap:'8px',alignItems:'center',minWidth:0,
              padding:'8px 10px',border:'1px solid '+UI.border,borderRadius:'8px',fontSize:'12px'}},
            uiChip(t(entry.mode)),
            uiStatusBadge(entry.tokens>entry.budget?'fail':['critical','high','elevated'].includes(entry.band)?'warn':'ok',t(entry.band)),
            h('span',{style:{color:UI.text2}},uiFmtTime(entry.measuredAt)),
            h('span',null,[label('input',unit(entry.tokens)),label('budget',unit(entry.budget)),
              label('left',unit(entry.remaining))].join(' · '))))))) : null
      const content = h('div',{style:stack},
        h('div',{style:badgeStyle},
          available && uiChip(t(d.mode)), available && uiStatusBadge(tone,t(d.band)),
          d.safety?.mutation==='none' && uiChip(t('readonly')),
          available && d.mode==='shadow' && d.pressure==='high' && uiChip(t('threshold'),{color:UI.warn})),
        available ? uiMetrics([
          {key:'left',label:t('left'),value:unit(d.remaining)},
          {key:'used',label:t('used'),value:percent},
          {key:'reserve',label:t('reserve'),value:unit(d.reserve)},
        ]) : uiEmpty(t(d.invalidated || 'unavailable')),
        available && uiCard(h('div',{style:stack},
          uiSectionTitle(t('budget'),!stale && uiBtn(t('details'),()=>choose('budget'),{ariaLabel:t('budget')+' · '+t('details')})),
          h('strong',null,fraction),
          h('meter',{'aria-label':t('budget'),'aria-valuetext':fraction+' · '+percent,min:0,max:d.budget,
            value:Math.min(d.tokens,d.budget),style:{width:'100%',height:'14px',accentColor:color}}),
          d.tokens>=d.budget && h('strong',{style:{color}},d.tokens===d.budget?t('full'):label('over',num(d.tokens-d.budget))),
          note(label('window',unit(d.window))))),
        !stale && (available || reader!=null) && uiCard(h('div',{style:stack},
          available && fallback && note(t('fallback')),
          h('div',{role:'list',style:stack},
            available && d.mode==='shadow' && row('preview',preview),
            reader && row('recovery',t('enabled')+' · '+usage)),
          available && d.mode==='observe' && note(preview),
          reader===false && note(t('disabled')),
          available && count(pins?.included) && count(pins.omitted) && note(
            [t('pins'),label('included',num(pins.included)),label('omitted',num(pins.omitted)),t('pinNote')].join(' · ')))),
        history)
      return {content,detail:open && !stale && h('div',{style:stack},
        details[open].map((line,i)=>line && h('div',{key:i},line)))}
    }

    function apply(ctx) {
      const ns = 'dsh-context'
      ctx.effect(()=>{
        const off = ['en','zh'].map((lang,i)=>ctx.locale.register(ns,lang,
          Object.fromEntries(Object.entries(labels).map(([key,v])=>[key,v[i]]))))
        return ()=>off.forEach(fn=>fn?.())
      },'context: locale')
      const t = ctx.locale.bind(ns)
      function Panel({sessionId}) {
        const [state,setState] = useState({loading:true})
        const [open,choose] = useState(null)
        const [,tick] = useState(0)
        const pending = useRef(null), host = useRef(null), focus = useRef(null)
        useEffect(()=>ctx.on?.('locale/change',()=>tick(n=>n+1)),[])
        async function load(){
          if (!sessionId || pending.current) return
          const controller = new AbortController()
          pending.current = controller
          choose(null)
          setState(old=>({...old,loading:true}))
          const timer = setTimeout(()=>{
            if (pending.current!==controller) return
            pending.current=null
            controller.abort()
            choose(null)
            setState(old=>({...old,loading:false,error:'failed'}))
          },15000)
          controller.signal.addEventListener('abort',()=>clearTimeout(timer),{once:true})
          try {
            const response = await fetch('/context-status/session?sessionId='+encodeURIComponent(sessionId),
              {signal:controller.signal,cache:'no-store'})
            if (pending.current!==controller) return
            if (!response.ok) {
              choose(null)
              if ([401,403].includes(response.status)) return setState({error:'denied'})
              throw Error()
            }
            const data = await response.json()
            if (pending.current!==controller) return
            choose(null)
            if (data?.sessionId!==sessionId) return setState({error:'failed'})
            setState({data,time:Date.now()})
          } catch {
            if (pending.current===controller) {
              choose(null)
              setState(old=>({...old,loading:false,error:'failed'}))
            }
          } finally {
            clearTimeout(timer)
            if (pending.current===controller) pending.current=null
          }
        }
        useEffect(()=>{
          load()
          return ()=>{ pending.current?.abort(); pending.current=null }
        },[sessionId])
        if (!sessionId) return uiEmpty(t('select'))
        const {data:d,loading,error,time} = state
        const view = d && summary(d,t,open,choose,!!error)
        return h('section',{ref:host,style:{height:'100%',overflowY:'auto',boxSizing:'border-box',padding:'16px',color:UI.text}},
          h('div',{style:{display:'grid',gap:'16px',maxWidth:'960px',margin:'0 auto',overflowWrap:'anywhere'}},
            uiPageHeader({title:t('title'),subtitle:h('span',{style:{fontFamily:UI_MONO}},
              t('session')+' '+uiShortId(sessionId,32)+(count(d?.version)?' · v'+d.version:'')),
              meta:valid(d) && t('measured')+' '+uiFmtTime(d.measuredAt),
              actions:h('div',{ref:focus,tabIndex:-1},uiBtn(t(error?'retry':'refresh'),load,{disabled:loading}))}),
            uiAsyncState({loading,hasData:!!d,error:!d && !!error,stale:!!error && !!d,
              labels:{loading:t('loading'),error:error && t(error),stale:t('stale')},children:view?.content}),
            h('div',{role:'status','aria-live':'polite',style:{fontSize:'12px',color:UI.text2}},
              time && t('refreshed')+' '+uiFmtTime(time))),
          h(uiDetailDrawer,{open:!!view?.detail,title:open && t(open),closeLabel:t('close'),onClose:()=>choose(null),
            fallbackFocusRef:focus,hostRef:host},view?.detail))
      }
      ctx.slots.inject('conversation.view',()=>ctx.slots.register({
        name:'conversation.view',id:'context-status',order:35,label:()=>t('title'),locale:ns,
      },({sessionId})=>h(Panel,{key:sessionId,sessionId})))
    }
    return {inject:['slots','locale'],apply}
  },
})
