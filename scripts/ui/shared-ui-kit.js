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
