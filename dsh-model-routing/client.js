// DSH client artifact for @local/dsh-model-routing.
//
// Registers a "Routing" conversation tab through the host's browser module
// loader (id = package name). The factory is side-effect free: it returns
// { inject, apply } and the host calls apply(ctx) with a client Cordis
// context. React comes from the host's browser module table; there is no JSX
// in this file.
window.__ModuleLoader__.load({
  id: '@local/dsh-model-routing',
  factory(require) {
    const React = require('react')
    const h = React.createElement
    const { useState, useEffect, useRef } = React

    const NS = 'dsh-model-routing'

    // ---- inlined from scripts/ui/shared-ui-kit.js — edit the canonical file, then re-sync ----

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

    const en = {
      tab_label: 'Routing', refresh: 'Refresh', refreshing: 'Refreshing…',
      cannot_reach: 'Could not load routing events', scope_session: 'This session', scope_all: 'All sessions',
      total: 'Events', observed: 'Observed only', auxiliary: 'Auxiliary events', delegations: 'Delegation events',
      blocks: 'Blocked', tokens: 'Reported tokens', usage_hint: 'Sum of token totals reported by calls in this scope.',
      last_activity: 'Last activity', all: 'All events', col_time: 'Time', col_event: 'Event', col_model: 'Model',
      col_action: 'Routing action', col_outcome: 'Finish reason', col_tokens: 'Tokens', col_elapsed: 'Call duration',
      col_session: 'Session', no_records: 'No routing events in this scope.', no_matches: 'No events match this filter.',
      no_routes_hint: 'Configure routes to see model suggestions.', no_decisions: 'No routing decisions recorded yet.',
      clear_filters: 'Clear filters',
      r2_facts: 'Locality & execution', request_locality_requirement: 'Request locality', inheritance_reason: 'Inheritance reason',
      inheritance_source: 'Inheritance source', inherited_locality_requirement: 'Inherited locality', execution_state: 'Execution state',
      unknown: 'Unknown', exec_none: 'None', exec_off: 'Off', exec_on: 'On',
      exec_strategy: 'Strategy', exec_fallback: 'Fallback', exec_exclusions: 'Exclusions', exec_locality: 'Locality',
      kind_shadow: 'Observation', kind_auxiliary: 'Auxiliary',
      kind_delegation_call: 'Child call', kind_delegation_recommendation: 'Child model selection',
      kind_delegation_start: 'Child start', kind_delegation_turn: 'Child turn', kind_privacy_block: 'Privacy check',
      purpose_chat: 'Chat', dispatched: 'Dispatched', no_dispatch: 'No dispatch', recommended: 'Recommended',
      no_candidate: 'No eligible model', started: 'Started', original: 'Original model', blocked: 'Blocked',
      suggested: 'Suggested model', retry: 'Retry scheduled', requested: 'Requested model', turn_n: 'Turn {n}',
      reason_unknown: 'Reason unavailable', reason_no_routes: 'No routes configured', reason_skipped: 'Purpose excluded from evaluation',
      reason_aborted: 'Call aborted before evaluation', showing: 'Showing {count} of {total} matching events',
      newer: 'Newer events', older: 'Older events', database: 'Database',
      policy: 'Current policy', routes_loaded: 'Loaded routes', routes_none: 'No routes loaded',
      registry: 'Configured models', registry_hint: 'Configuration only; enabled does not establish eligibility for this task.',
      registry_count: '{n} configured · {enabled} enabled', registry_aliases: 'Declared aliases',
      registry_state: 'Enabled in routing configuration', registry_tier: 'Tier', registry_tools: 'Tools',
      registry_images: 'Images', registry_local: 'Local', registry_window: 'Context window (tokens)',
      registry_yes: 'Yes', registry_no: 'No', registry_unknown: 'Unknown', registry_no_aliases: 'No aliases declared',
      task_model: 'Task → model',
      host_selection: 'Host subagent models', host_unavailable: 'Host subagent model selection service unavailable.',
      host_disabled: 'Host subagent model selection is disabled (default). Enable it in Settings → Sub-agents → Sub-agent model selection and select models to allow active delegation.',
      host_empty: 'Host subagent model selection is enabled but has no allowed models.',
      host_disabled_short: 'Disabled', host_empty_short: 'No allowed models',
      host_ready_short: 'Enabled', host_error_short: 'Host model service error', details: 'Details',
      host_bypassed: 'bypassed (respectHostAuthorization: false) — selection uses the configured routes only; current host state:',
      stale_policy: 'Recorded under a previous policy',
      delegation_recommended: 'Recommended, no start recorded yet',
      delegation_started: 'Started', delegation_completed: 'Completed', delegation_turns: '{n} turns',
      delegation_not_delegated: 'Not delegated',
      reject_images_required: 'no image input support', reject_metadata_unavailable: 'failed to read model info',
      reject_context_too_small: 'context window too small', reject_tools_required: 'no tool call support',
      reject_unauthorized: 'not authorized', reject_not_local: 'not a local model',
      reject_context_unknown: 'context window unknown', reject_effort_unsupported: 'reasoning effort unsupported',
      reject_model_disabled: 'disabled',
      requested_model: 'Requested model', recommended_model: 'Recommended model',
      preferred_target: 'Preferred target', preferred_not_selected: 'not selected',
      pin_status: 'Specified {requested} → recommended {recommended} ({reason})',
      estimate_usd: 'Est. USD', timing: 'Mean latency',
      excluded_budget: 'budget or price unknown', excluded_cooldown: 'endpoint cooldown', excluded_quality: 'below quality floor',
      excluded_tier: 'below tier floor', excluded_strict: 'different required endpoint', excluded_structured: 'structured output unavailable',
      learning: 'Feedback by executed endpoint', ranking: 'Candidate ranking', applied: 'Child configuration', executed: 'Reported execution', score: 'Score', coverage: 'Profile coverage',
      quality: 'Quality', cost: 'Cost', latency: 'Latency', reliability: 'Reliability', preference: 'Preference',
      rework_escalation: 'Escalated after rework', edit_routine: 'Routine edit', edit_complex: 'Complex edit', scope_caller: 'Declared by lead agent', scope_summary: 'Estimated from summary',
      decision_cost: 'Routing decision cost',
      pin_not_configured: 'pin not configured',
      first_rejection: 'First actionable rejection', next_action: 'Next action', action_review: 'review routing configuration',
      action_budget: 'configure pricing/budget', action_cooldown: 'retry after cooldown', action_quality: 'lower the quality floor',
      action_tier: 'raise the tier floor', action_strict: 'match the requested endpoint', action_structured: 'enable structured output',
      action_rework: 'review rework escalation policy', action_images: 'choose a model with image support',
      action_metadata: 'refresh model metadata', action_context: 'choose a larger-context model', action_tools: 'choose a model with tool support',
      action_unauthorized: 'authorize the model', action_not_local: 'choose a local model or change the locality requirement',
      action_context_unknown: 'provide context-window metadata', action_effort: 'choose a supported reasoning effort',
      action_model_disabled: 'enable the model', action_pin: 'configure the pin',
      disabled: 'disabled', strategy_priority: 'priority', strategy_ranked: 'ranked',
      fallback_eligible: 'fallback: eligible', fallback_none: 'fallback: none', fallback_used: 'fallback used',
      actual_strategy: 'actual strategy', strategy_tier: 'tier', candidates_label: 'candidates',
      not_observed: 'Not observed', shadow_simulated: 'Simulated by tier', task_selected: 'Selected by task',
      context_unverified: 'supports images, context capacity unverified', outcome: 'Outcome',
      verdict_accept: 'Accept', verdict_rework: 'Needs rework', samples: 'samples', effective_samples: 'Age-weighted samples', model_revision: 'Revision', accepted: 'accepted',
      accept_rate: 'accept rate', outcomes_by_task: 'All owner verdicts by task',
      feedback_quality: 'Verified feedback by task', feedback_scope: 'Latest 128 recommendations. Only completed executions with attributable verdicts count.',
      feedback_ratio: 'Judged / recommended', feedback_interval: 'Acceptance · 95% Wilson interval', view_timeline: 'Timeline',
      decisions_title: 'Decisions', decisions_subtitle: 'Routing decisions with their execution evidence; observed calls are listed below.',
      loaded_scope: 'Loaded: {n} decisions', funnel_recommended: 'Recommended', funnel_launched: 'Launch evidence',
      funnel_responded: 'Response known', funnel_recommended_hint: 'of {n} loaded decisions',
      funnel_launched_hint: 'of {n} recommended', funnel_responded_hint: 'of {n} launched',
      model_mismatch: 'Model mismatch', mismatch_hint: 'The recorded response model differs from the requested, recommended or dispatched endpoint. Review the execution evidence.',
      decision_search: 'Search loaded decisions', decision_search_hint: 'Task, model or decision ID', evidence_filter: 'Execution evidence',
      evidence_all: 'All', evidence_match: 'Matched response', evidence_mismatch: 'Mismatch', evidence_unknown: 'Unconfirmed', evidence_failed: 'Failed execution', execution_failed: 'Execution failed',
      decision_matches: '{matching} of {loaded} loaded decisions', decision_no_matches: 'No loaded decisions match these filters.',
      request_mode: 'Selection intent', mode_strict: 'Exact model', mode_alias: 'Exact alias', mode_preferred: 'Preference', mode_auto: 'Automatic',
      fact_requested: 'Requested', fact_recommended: 'Recommended', fact_dispatched: 'Dispatched', fact_responded: 'Responded',
      model_unknown: 'model unknown', recommended_no_launch: 'Recommended · no launch evidence',
      dispatched_no_response: 'Dispatched · response model unknown', responded_status: 'Responded', no_launch: 'No launch evidence',
      owner_required: 'Owner access required', feedback_saving: 'Saving…', feedback_saved: 'Saved',
      feedback_failed: 'Feedback failed', feedback_retry: 'Retry', reason: 'Reason', stale: 'Data may be stale',
      stale_error: 'Refresh failed; showing stale data',
      candidate_rejections: 'Candidate rejections', pool_rejections: 'Pool rejections',
      v2_weights: 'V2 weights (configured priors)',
      shadow_comparison: 'Shadow comparison (V1 is the selection)', observed_calls: 'Observed calls',
      observed_filter_hint: 'Filters below apply only to observed events', close: 'Close',
    }

    const zh = {
      tab_label: '路由', refresh: '刷新', refreshing: '刷新中…',
      cannot_reach: '无法加载路由事件', scope_session: '本会话', scope_all: '全部会话',
      total: '事件', observed: '仅观察', auxiliary: '辅助路由事件', delegations: '委派事件',
      blocks: '已拦截', tokens: '已上报 Tokens', usage_hint: '当前范围内各次调用上报的 Token 总数之和。',
      last_activity: '最近活动', all: '全部事件', col_time: '时间', col_event: '事件', col_model: '模型',
      col_action: '路由动作', col_outcome: '结束原因', col_tokens: 'Tokens', col_elapsed: '调用耗时',
      col_session: '会话', no_records: '当前范围内暂无路由事件。', no_matches: '没有符合筛选条件的事件。',
      no_routes_hint: '配置路由后可查看候选模型。', no_decisions: '尚未记录任何路由决策。',
      clear_filters: '清除筛选',
      r2_facts: '本地化与执行', request_locality_requirement: '请求本地化要求', inheritance_reason: '继承原因',
      inheritance_source: '继承来源', inherited_locality_requirement: '继承的本地化要求', execution_state: '执行状态',
      unknown: '未知', exec_none: '无', exec_off: '关', exec_on: '开',
      exec_strategy: '策略', exec_fallback: '回退', exec_exclusions: '排除', exec_locality: '本地化',
      kind_shadow: '观察', kind_auxiliary: '辅助调用',
      kind_delegation_call: '子代理调用', kind_delegation_recommendation: '子代理模型选择',
      kind_delegation_start: '子代理启动', kind_delegation_turn: '子代理轮次', kind_privacy_block: '隐私检查',
      purpose_chat: '主对话', dispatched: '已派发', no_dispatch: '未派发', recommended: '已推荐',
      no_candidate: '无符合条件的模型', started: '已启动', original: '沿用请求模型', blocked: '已拦截',
      suggested: '候选模型', retry: '将重试', requested: '请求模型', turn_n: '第 {n} 轮',
      reason_unknown: '原因未记录', reason_no_routes: '未配置路由', reason_skipped: '该用途不参与评估',
      reason_aborted: '调用在评估前取消', showing: '符合条件的 {total} 条事件中显示 {count} 条',
      newer: '较新事件', older: '较早事件', database: '数据库',
      policy: '当前策略', routes_loaded: '已加载候选', routes_none: '未加载候选模型',
      registry: '已配置模型', registry_hint: '仅展示配置；已启用不代表符合当前任务的选择条件。',
      registry_count: '已配置 {n} 个 · 已启用 {enabled} 个', registry_aliases: '已声明别名',
      registry_state: '路由配置中已启用', registry_tier: '层级', registry_tools: '工具',
      registry_images: '图片', registry_local: '本地', registry_window: '上下文窗口（Token）',
      registry_yes: '是', registry_no: '否', registry_unknown: '未知', registry_no_aliases: '未声明别名',
      task_model: '任务 → 模型',
      host_selection: '宿主子代理模型', host_unavailable: '宿主未提供子代理模型选择服务。',
      host_disabled: '宿主子代理模型选择未开启（默认关闭）。请在 设置 → 子代理 → 子代理模型选择 中开启并勾选模型，以允许主动委派。',
      host_empty: '宿主子代理模型选择已开启，但未配置任何允许的模型。',
      host_disabled_short: '未开启', host_empty_short: '未配置允许模型',
      host_ready_short: '已开启', host_error_short: '宿主模型服务出错', details: '详情',
      host_bypassed: '已旁路（respectHostAuthorization: false）——选择器只使用上方路由候选；当前宿主状态：',
      stale_policy: '该记录来自旧策略',
      delegation_recommended: '已推荐，尚未收到启动记录',
      delegation_started: '已启动', delegation_completed: '已完成', delegation_turns: '{n} 轮',
      delegation_not_delegated: '未委派',
      reject_images_required: '不支持图片输入', reject_metadata_unavailable: '读取模型信息失败',
      reject_context_too_small: '上下文窗口不足', reject_tools_required: '不支持工具调用',
      reject_unauthorized: '未授权', reject_not_local: '非本地模型',
      reject_context_unknown: '上下文窗口未知', reject_effort_unsupported: '不支持所选推理档',
      reject_model_disabled: '已停用',
      requested_model: '请求的模型', recommended_model: '推荐的模型',
      preferred_target: '偏好目标', preferred_not_selected: '未选中',
      pin_status: '指定 {requested} → 推荐 {recommended}（{reason}）',
      estimate_usd: '预估费用（USD）', timing: '平均耗时',
      excluded_budget: '超出预算或费用未知', excluded_cooldown: '端点冷却中', excluded_quality: '低于质量门槛',
      excluded_tier: '低于档位下限', excluded_strict: '不符合指定端点', excluded_structured: '缺少结构化输出支持',
      learning: '按实际执行模型统计反馈', ranking: '候选排名', applied: '子会话配置', executed: '实际执行模型', score: '总分', coverage: '画像覆盖率',
      quality: '质量', cost: '成本', latency: '延迟', reliability: '可靠性', preference: '偏好',
      rework_escalation: '返工后升级', edit_routine: '常规编辑', edit_complex: '复杂编辑', scope_caller: '主 Agent 指定', scope_summary: '按摘要估计',
      decision_cost: '路由决策成本',
      pin_not_configured: '未配置该 pin',
      first_rejection: '首个可行动拒绝', next_action: '下一步操作', action_review: '检查路由配置',
      action_budget: '配置价格/预算', action_cooldown: '冷却结束后重试', action_quality: '降低质量门槛',
      action_tier: '提高档位下限', action_strict: '匹配指定端点', action_structured: '启用结构化输出',
      action_rework: '检查返工升级策略', action_images: '选择支持图片的模型',
      action_metadata: '刷新模型元数据', action_context: '选择上下文更大的模型', action_tools: '选择支持工具调用的模型',
      action_unauthorized: '授权该模型', action_not_local: '选择本地模型或调整本地化要求',
      action_context_unknown: '提供上下文窗口元数据', action_effort: '选择受支持的推理档',
      action_model_disabled: '启用该模型', action_pin: '配置该 pin',
      disabled: '已停用', strategy_priority: '优先级', strategy_ranked: '排序',
      fallback_eligible: '回退：eligible', fallback_none: '回退：none', fallback_used: '已触发回退',
      actual_strategy: '实际策略', strategy_tier: '档位', candidates_label: '候选',
      not_observed: '未观测到', shadow_simulated: '按档位模拟', task_selected: '按任务选模',
      context_unverified: '支持图像，上下文容量未验证', outcome: '结果',
      verdict_accept: '接受', verdict_rework: '需返工', samples: '样本', effective_samples: '时间加权样本数', model_revision: '模型版本', accepted: '已接受',
      accept_rate: '接受率', outcomes_by_task: '全部用户评价（按任务）',
      feedback_quality: '按任务核验反馈', feedback_scope: '最近 128 条推荐，仅统计执行完成且评价可归属的记录。',
      feedback_ratio: '已核验评价 / 推荐', feedback_interval: '接受率 · 95% Wilson 区间', view_timeline: '时间线',
      decisions_title: '决策', decisions_subtitle: '模型路由决策及其执行证据；观测到的调用见下方列表。',
      loaded_scope: '已加载：{n} 条决策', funnel_recommended: '已推荐', funnel_launched: '启动证据',
      funnel_responded: '已知响应', funnel_recommended_hint: '共加载 {n} 条决策',
      funnel_launched_hint: '在 {n} 条已推荐中', funnel_responded_hint: '在 {n} 条已启动中',
      model_mismatch: '模型不一致', mismatch_hint: '记录的响应模型与请求、推荐或派发的端点不一致，请检查执行证据。',
      decision_search: '搜索已加载决策', decision_search_hint: '任务、模型或决策 ID', evidence_filter: '执行证据',
      evidence_all: '全部', evidence_match: '响应匹配', evidence_mismatch: '不一致', evidence_unknown: '尚未确认', evidence_failed: '执行失败', execution_failed: '执行失败',
      decision_matches: '已加载 {loaded} 条，匹配 {matching} 条', decision_no_matches: '已加载决策中没有匹配结果。',
      request_mode: '选模意图', mode_strict: '精确模型', mode_alias: '精确别名', mode_preferred: '偏好', mode_auto: '自动',
      fact_requested: '请求', fact_recommended: '推荐', fact_dispatched: '已派发', fact_responded: '已响应',
      model_unknown: '模型未知', recommended_no_launch: '已推荐 · 无启动证据',
      dispatched_no_response: '已派发 · 响应模型未知', responded_status: '已响应', no_launch: '无启动证据',
      owner_required: '需要所有者权限', feedback_saving: '保存中…', feedback_saved: '已保存',
      feedback_failed: '反馈保存失败', feedback_retry: '重试', reason: '原因', stale: '数据可能已过期',
      stale_error: '刷新失败，显示旧数据',
      candidate_rejections: '候选排除', pool_rejections: '候选池排除',
      v2_weights: 'V2 权重（配置先验）',
      shadow_comparison: '影子对比（V1 为实际选择）', observed_calls: '观测到的调用',
      observed_filter_hint: '以下筛选仅作用于观测到的事件', close: '关闭',
    }

    const KIND_KEYS = {
      'shadow': 'kind_shadow',
      'auxiliary': 'kind_auxiliary',
      'delegation-call': 'kind_delegation_call',
      'delegation-recommendation': 'kind_delegation_recommendation',
      'delegation-start': 'kind_delegation_start',
      'delegation-turn': 'kind_delegation_turn',
      'privacy-block': 'kind_privacy_block',
    }

    const failureOutcomes = new Set(['error', 'failed', 'aborted', 'interrupted', 'thrown', 'no-eligible-route'])
    const proposalReasons = {
      'no-routes': 'reason_no_routes', 'purpose-skipped': 'reason_skipped',
      aborted: 'reason_aborted', 'no-eligible-route': 'no_candidate',
    }
    const rejectionReasons = {
      'budget': 'excluded_budget', 'cooldown': 'excluded_cooldown', 'quality': 'excluded_quality', 'tier': 'excluded_tier',
      'strict-model': 'excluded_strict', 'structured-output-required': 'excluded_structured', 'rework-escalation': 'rework_escalation',
      'images-required': 'reject_images_required',
      'metadata-unavailable': 'reject_metadata_unavailable',
      'context-too-small': 'reject_context_too_small',
      'tools-required': 'reject_tools_required',
      'unauthorized': 'reject_unauthorized',
      'not-local': 'reject_not_local',
      'context-unknown': 'reject_context_unknown',
      'effort-unsupported': 'reject_effort_unsupported',
      'model-disabled': 'reject_model_disabled',
      'pin-not-configured': 'pin_not_configured',
      'preferred-not-selected': 'preferred_not_selected',
    }
    // U5: each actionable rejection maps to a localized "next action" so the UI
    // can tell the user what to change, not just what was rejected.
    const rejectionActions = {
      'budget': 'action_budget', 'cooldown': 'action_cooldown', 'quality': 'action_quality', 'tier': 'action_tier',
      'strict-model': 'action_strict', 'structured-output-required': 'action_structured', 'rework-escalation': 'action_rework',
      'images-required': 'action_images', 'metadata-unavailable': 'action_metadata', 'context-too-small': 'action_context',
      'tools-required': 'action_tools', 'unauthorized': 'action_unauthorized', 'not-local': 'action_not_local',
      'context-unknown': 'action_context_unknown', 'effort-unsupported': 'action_effort',
      'model-disabled': 'action_model_disabled', 'pin-not-configured': 'action_pin',
    }
    function formatDate(iso, part) {
      if (!iso) return '—'
      const date = new Date(iso)
      if (Number.isNaN(date.getTime())) return '—'
      if (part === 'day') return date.toLocaleDateString()
      if (part === 'time') return date.toLocaleTimeString()
      return date.toLocaleString()
    }

    function fmtPair(pair) {
      return pair && pair.provider && pair.model ? pair.provider + '/' + pair.model : '—'
    }

    // Render a task/edit binding in its normalized form: a legacy pin string, a
    // {provider,model} object, or a multi-candidate strategy object.
    function fmtBinding(value) {
      if (typeof value === 'string') return value
      if (value && Array.isArray(value.candidates)) {
        return value.candidates.join(', ') + ' · ' + value.strategy
          + (value.fallback ? ' + ' + value.fallback : '')
      }
      return fmtPair(value)
    }

    function badge(text, title) {
      return h('span', { title, style: { fontSize: '12px', opacity: .6, marginLeft: '6px', fontStyle: 'italic' } }, text)
    }

    // Pure, framework-free classification of a loaded decision from recorded
    // event evidence only. Exposed (via `__test`) so the contract below can be
    // exercised against synthetic data without a DOM. A recommendation is never
    // a dispatch; a dispatch without an executed model is an unknown response,
    // never a fabricated model.
    function classifyDecision(item) {
      const candidates = Array.isArray(item?.selection?.candidates) ? item.selection.candidates : []
      const route = item?.route ?? null
      const dispatched = !!item?.childRequestedModel
      const validPair = pair => typeof pair?.provider === 'string' && pair.provider.trim() && typeof pair?.model === 'string' && pair.model.trim()
      const responded = !!validPair(item?.executed)
      const expected = [item?.childRequestedModel, item?.route,
        ...(['strict', 'alias'].includes(item?.requestMode) ? [item?.requestedModel] : [])].filter(validPair)
      const mismatch = responded && expected.some(pair => pair.provider !== item.executed.provider || pair.model !== item.executed.model)
      const matched = responded && expected.length > 0 && !mismatch
      const recommended = !!route
      const selectedIndex = route
        ? candidates.findIndex(c => c.provider === route.provider && c.model === route.model)
        : -1
      return {
        recommended,
        dispatched,
        responded, mismatch, matched, failed: failureOutcomes.has(item?.lastOutcome),
        fallbackUsed: !!item?.selection?.fallbackUsed,
        candidateCount: candidates.length,
        selectedIndex,
        candidateRejectionCount: (item?.selection?.candidateRejections ?? []).length,
        evidence: mismatch ? 'mismatch' : responded ? 'responded'
          : dispatched ? 'dispatched-unknown'
          : recommended ? 'recommended-no-launch'
          : 'not-delegated',
      }
    }

    function filterDecisions(items, query = '', evidence = 'all') {
      const words = query.trim().toLocaleLowerCase().split(/\s+/).filter(Boolean)
      return items.filter(item => {
        const state = classifyDecision(item)
        if (evidence === 'match' && !state.matched) return false
        if (evidence === 'mismatch' && !state.mismatch) return false
        if (evidence === 'failed' && !state.failed) return false
        if (evidence === 'unknown' && (state.matched || state.mismatch || state.failed)) return false
        const text = [item.summary,item.task,item.recommendationId,item.eventId,item.childSessionId,
          ...[item.requestedModel,item.route,item.childRequestedModel,item.executed].map(pair => pair ? pair.provider+'/'+pair.model : '')]
          .filter(Boolean).join(' ').toLocaleLowerCase()
        return words.every(word => text.includes(word))
      })
    }

    // U5: first candidate/pool rejection whose reason has a known label. Returns
    // { model, reason } or null; unknown reasons are skipped, never fabricated.
    function firstActionableRejection(item) {
      const list = (Array.isArray(item?.selection?.candidateRejections) ? item.selection.candidateRejections : [])
        .concat(Array.isArray(item?.selection?.poolRejections) ? item.selection.poolRejections : [])
      for (const c of list) {
        if (c && rejectionReasons[c.reason]) return { model: c, reason: c.reason }
      }
      return null
    }

    // R2 executionState defensive formatter (m00807). Objects become a structured
    // summary (strategy/fallback/exclusions/locality); null→"None", false→"Off",
    // true→"On", any-case "unknown"→"Unknown". Never emits `[object Object]`.
    function executionStateSummary(v, t) {
      const label = k => (typeof t === 'function' ? t(k) : k)
      if (v == null || v === '') return label('exec_none')
      if (v === false) return label('exec_off')
      if (v === true) return label('exec_on')
      if (typeof v === 'string') return /^unknown$/i.test(v.trim()) ? label('unknown') : v
      if (Array.isArray(v)) return v.length ? v.map(x => executionStateSummary(x, t)).join(', ') : label('exec_none')
      if (typeof v === 'object') {
        const parts = []
        for (const k of ['strategy', 'fallback', 'exclusions', 'locality']) {
          if (v[k] === undefined) continue
          parts.push(label('exec_' + k) + ': ' + executionStateSummary(v[k], t))
        }
        for (const k of Object.keys(v)) {
          if (['strategy', 'fallback', 'exclusions', 'locality'].includes(k)) continue
          parts.push(k + ': ' + executionStateSummary(v[k], t))
        }
        return parts.length ? parts.join(' · ') : label('exec_none')
      }
      return String(v)
    }

    function apply(ctx) {
      ctx.effect(() => {
        const offEn = ctx.locale.register(NS, 'en', en)
        const offZh = ctx.locale.register(NS, 'zh', zh)
        return () => { offEn?.(); offZh?.() }
      }, 'model-routing: locale')
      const t = ctx.locale.bind(NS)

      function useLocaleTick() {
        const [, setTick] = useState(0)
        useEffect(() => {
          if (typeof ctx.on !== 'function') return undefined
          const off = ctx.on('locale/change', () => setTick(x => x + 1))
          return () => { if (typeof off === 'function') off() }
        }, [])
      }

      function kindLabel(kind) {
        return KIND_KEYS[kind] ? t(KIND_KEYS[kind]) : kind
      }

      function disclosure(label, detail) {
        return h('details', null, h('summary', { style: { cursor: 'pointer' } }, label),
          h('div', { style: { marginTop: '4px', fontSize: '12px', overflowWrap: 'anywhere', whiteSpace: 'normal' } }, detail))
      }

      function delegationStatus(status) {
        if (status === 'recommended') return t('delegation_recommended')
        if (status === 'started') return t('delegation_started')
        if (status === 'completed') return t('delegation_completed')
        if (status === 'not-delegated') return t('delegation_not_delegated')
        return status
      }

      // Map an actualStrategy value to its display label; unknown values fall back
      // to the raw string so new strategies degrade gracefully.
      function strategyLabel(strategy) {
        if (strategy === 'priority') return t('strategy_priority')
        if (strategy === 'ranked') return t('strategy_ranked')
        if (strategy === 'tier') return t('strategy_tier')
        return strategy
      }

      function rankingDetail(v2) {
        if (!v2) return null
        if (v2.error) return h('div', null, 'V2 · ' + v2.error)
        const label = 'V2 ' + v2.mode + ' · ' + fmtPair(v2.route) + ' · ' + v2.profile.task + ' / ' + v2.profile.complexity
        const header = ['col_model','model_revision','score','quality','cost','latency','reliability','preference','coverage','samples','effective_samples','estimate_usd','timing']
        return disclosure(label, h('div', { style: { overflowX: 'auto' } },
          h('div', null, 'V1 · ' + fmtPair(v2.baseline) + '  |  V2 · ' + uiFmtMs(v2.elapsedMs)),
          v2.weights && h('div', null, t('v2_weights') + ' · '
            + Object.entries(v2.weights).map(([k, v]) => t(k) + ' ' + v).join(' · ')),
          h('div', null, v2.profile.source + ' · ' + v2.profile.reasons.join(', ') + (v2.escalated ? ' · ' + t('rework_escalation') : '') + ' · ' + t('quality') + ' ≥ ' + v2.threshold),
          h('table', null, h('caption', null, t('ranking')), h('thead', null, h('tr', null,
            header.map(k => h('th', { key: k }, t(k))))),
          h('tbody', null, v2.ranking.map(r => h('tr', { key: fmtPair(r) },
            h('td', null, fmtPair(r) + (r.reasons.length ? ' (' + r.reasons.map(reason => t(rejectionReasons[reason] ?? 'reason_unknown')).join(', ') + ')' : '')),
            h('td', {translate:'no'}, r.revision ?? '—'),
            [r.score, ...['quality','cost','latency','reliability','preference'].map(k => r.components[k])].map((v,i) =>
              h('td', { key: i }, v.toFixed(1))),
            h('td', { title: Object.entries(r.sources).map(([k,v]) => k + ': ' + v).join(', ') }, r.coverage + '%'), h('td', null, String(r.samples) + (r.learned ? ' ✓' : '')),
            h('td', null, Number.isFinite(r.effectiveSamples) ? r.effectiveSamples.toFixed(2) : '—'),
            h('td', null, r.costUsd == null ? '—' : r.costUsd.toPrecision(3)), h('td', null, uiFmtMs(r.latencyMs))))))))
      }

      function decisionEvidence(item) {
        const cls = classifyDecision(item)
        if (cls.mismatch) return { tone: 'fail', label: t('model_mismatch') + ' · ' + fmtPair(item.executed) }
        if (cls.failed) return { tone: 'fail', label: t('execution_failed') + ' · ' + item.lastOutcome }
        if (cls.evidence === 'responded') return { tone: cls.matched ? 'ok' : 'idle', label: t('responded_status') + ' · ' + fmtPair(item.executed) }
        if (cls.evidence === 'dispatched-unknown') return { tone: 'warn', label: t('dispatched_no_response') }
        if (cls.evidence === 'recommended-no-launch') return { tone: 'idle', label: t('recommended_no_launch') }
        return { tone: 'idle', label: delegationStatus(item.status) }
      }

      function factSection(title, children) {
        return h('div', { style: { display: 'grid', gap: '6px', padding: '12px', borderRadius: '10px',
          border: '1px solid ' + UI.border, background: UI.surface } },
          h('div', { style: { fontSize: '12px', fontWeight: 600, opacity: .8 } }, title),
          children)
      }

      function monoPair(pair) {
        return h('span', { style: { fontFamily: UI_MONO, overflowWrap: 'anywhere' }, translate: 'no' }, fmtPair(pair))
      }

      function factMissing(label) {
        return h('span', { style: { opacity: .65, fontStyle: 'italic' } }, label)
      }

      function outcomeControls(item, outcome, onOutcome) {
        if (item.status !== 'completed' || !item.recommendationId) return null
        const state = outcome?.[item.recommendationId]
        const buttons = h('div', { style: { display: 'flex', gap: '6px', marginTop: '2px' } },
          uiBtn(t('verdict_accept'), () => onOutcome(item.recommendationId, 'accepted'), { disabled: state?.status === 'pending' }),
          uiBtn(t('verdict_rework'), () => onOutcome(item.recommendationId, 'rework'), { disabled: state?.status === 'pending' }))
        const saved = state?.status === 'saved'
          ? h('span', { style: { fontSize: '12px', color: UI.ok } },
              t('feedback_saved') + ' · ' + (state.verdict === 'accepted' ? t('verdict_accept') : t('verdict_rework')))
          : null
        const failed = state?.status === 'failed'
          ? h('div', { role: 'alert', style: { display: 'grid', gap: '6px', justifyItems: 'start', fontSize: '12px', color: UI.fail } },
              h('span', null, t('feedback_failed') + (state.error ? ' · ' + state.error : '')),
              uiBtn(t('feedback_retry'), () => onOutcome(item.recommendationId, state.verdict)))
          : null
        if (state?.status === 'pending') return h('div', { style: { display: 'grid', gap: '4px' } },
          h('span', { style: { fontSize: '12px', color: UI.text2 } }, t('feedback_saving')), buttons)
        return h('div', { style: { display: 'grid', gap: '4px' } }, buttons, saved, failed)
      }

      function decisionDetail(item, titles, outcome, onOutcome) {
        const selection = item.selection
        const requested = item.requestedModel ? monoPair(item.requestedModel) : factMissing(t('not_observed'))
        // A resolved preferred target is shown where strict/alias requests show
        // their requested endpoint. An unresolved preference has requestedModel
        // null and stays an explicit missing value instead of an exact model.
        const requestedRow = item.requestMode === 'preferred' && item.requestedModel
          ? h('div', { style: { fontSize: '12px' } },
              h('span', { style: { opacity: .7 } }, t('preferred_target') + ' · '),
              monoPair(item.requestedModel))
          : requested
        const pinNote = item.requestedModel && item.route && item.pinStatus &&
          (item.requestedModel.provider !== item.route.provider || item.requestedModel.model !== item.route.model)
          ? h('div', { style: { fontSize: '12px', opacity: .75 } },
              uiInterp(t('pin_status'), {
                requested: fmtPair(item.requestedModel), recommended: fmtPair(item.route),
                reason: item.pinStatus === 'pin-not-configured' ? t('pin_not_configured')
                  : t(rejectionReasons[item.pinStatus] ?? 'reason_unknown'),
              }))
          : null
        const recommended = item.route ? monoPair(item.route) : factMissing(t('no_candidate'))
        const reason = item.reason != null
          ? h('div', { style: { fontSize: '12px' }, translate: 'no' }, h('span', { style: { opacity: .7 } }, t('reason') + ' · '), item.reason)
          : null
        const selectionSummary = selection && (selection.configuredStrategy || selection.configuredFallback || selection.actualStrategy || selection.fallbackUsed)
          ? h('div', { style: { fontSize: '12px' } }, [selection.configuredStrategy
              ? t(selection.configuredStrategy === 'priority' ? 'strategy_priority' : 'strategy_ranked') : null,
            selection.actualStrategy ? t('actual_strategy') + ' ' + strategyLabel(selection.actualStrategy) : null,
            selection.configuredFallback ? t(selection.configuredFallback === 'eligible' ? 'fallback_eligible' : 'fallback_none') : null,
            selection.fallbackUsed ? t('fallback_used') : null].filter(Boolean).join(' · '))
          : null
        const candidateOrder = Array.isArray(selection?.candidates) && selection.candidates.length
          ? h('div', { style: { fontSize: '12px' } },
              h('span', { style: { opacity: .7 } }, t('candidates_label') + ' · '),
              h('span', { style: { fontFamily: UI_MONO, overflowWrap: 'anywhere' } }, selection.candidates.map(fmtPair).join(' → ')))
          : null
        const candidateRejectionRows = Array.isArray(selection?.candidateRejections) && selection.candidateRejections.length
          ? h('div', { style: { display: 'grid', gap: '2px', fontSize: '12px' } },
              h('div', { style: { opacity: .7 } }, t('candidate_rejections')),
              selection.candidateRejections.map((c, i) => h('div', { key: 'crej-' + i },
                fmtPair(c) + ' · ' + t(rejectionReasons[c.reason] ?? 'reason_unknown'))))
          : null
        const poolRejectionRows = Array.isArray(selection?.poolRejections) && selection.poolRejections.length
          ? h('div', { style: { display: 'grid', gap: '2px', fontSize: '12px' } },
              h('div', { style: { opacity: .7 } }, t('pool_rejections')),
              selection.poolRejections.map((c, i) => h('div', { key: 'prej-' + i },
                fmtPair(c) + ' · ' + t(rejectionReasons[c.reason] ?? 'reason_unknown'))))
          : null
        const shadow = item.v2
          ? h('div', { style: { display: 'grid', gap: '4px' } },
              h('div', { style: { fontSize: '12px', opacity: .75, fontStyle: 'italic' } }, t('shadow_comparison')),
              rankingDetail(item.v2))
          : null
        const dispatched = item.childRequestedModel
          ? monoPair(item.childRequestedModel)
          : factMissing(item.route ? t('recommended_no_launch') : t('no_launch'))
        const responded = item.executed
          ? monoPair(item.executed)
          : factMissing(item.childRequestedModel ? t('model_unknown') : t('not_observed'))
        // R2 locality/execution fields, rendered DEFENSIVELY: scalar R2 fields are
        // shown only when the backend supplies a non-empty value; "Unknown"/"unknown"
        // (any case) is localized as t('unknown'), never conflated with '—'.
        const scalarR2 = [
          ['request_locality_requirement', item.requestLocalityRequirement],
          ['inheritance_reason', item.inheritanceReason],
          ['inheritance_source', item.inheritanceSource],
          ['inherited_locality_requirement', item.inheritedLocalityRequirement],
        ].filter(([, v]) => v != null && v !== '')
          .map(([key, v]) => h('div', { key, style: { fontSize: '12px' } },
            h('span', { style: { opacity: .7 } }, t(key) + ' · '),
            h('span', { style: { overflowWrap: 'anywhere' } },
              (typeof v === 'string' && /^unknown$/i.test(v.trim())) ? t('unknown') : String(v))))
        // executionState is an OBJECT in R2: render a structured summary. Absent
        // (undefined) stays hidden; null→"None", false→"Off", object→summary.
        const execField = item.executionState !== undefined
          ? h('div', { key: 'execution_state', style: { fontSize: '12px' } },
              h('span', { style: { opacity: .7 } }, t('execution_state') + ' · '),
              h('span', { style: { overflowWrap: 'anywhere' } }, executionStateSummary(item.executionState, t)))
          : null
        const r2Fields = [...scalarR2, execField].filter(Boolean)
        const r2Section = r2Fields.length
          ? factSection(t('r2_facts'), h('div', { style: { display: 'grid', gap: '4px' } }, r2Fields))
          : null
        // U5: surface the FIRST actionable rejection with a localized next action
        // (derived from candidateRejections then poolRejections); the full
        // candidate ranking remains expandable above.
        const firstRej = firstActionableRejection(item)
        const actionable = firstRej
          ? h('div', { style: { display: 'grid', gap: '2px', padding: '8px 10px', border: '1px solid ' + UI.warn,
              borderRadius: '8px', background: UI.surface, fontSize: '12px', minWidth: 0 } },
              h('div', { style: { overflowWrap: 'anywhere' } },
                h('span', { style: { opacity: .7 } }, t('first_rejection') + ' · '),
                fmtPair(firstRej.model) + ' · ' + t(rejectionReasons[firstRej.reason] ?? 'reason_unknown')),
              h('div', { style: { opacity: .85, overflowWrap: 'anywhere' } },
                h('span', { style: { opacity: .7 } }, t('next_action') + ' · '),
                t(rejectionActions[firstRej.reason] ?? 'action_review')))
          : null
        const timeline = item.childSessionId
          ? h('a', { href: '/observability/timeline?session=' + encodeURIComponent(item.childSessionId),
              style: { fontSize: '12px' } }, t('view_timeline'))
          : null
        return h('div', { style: { display: 'grid', gap: '10px' } },
          classifyDecision(item).mismatch && uiErrorBox(t('model_mismatch') + ' · ' + t('mismatch_hint')),
          h('div', { style: { fontSize: '12px' } }, t('request_mode') + ' · ' +
            t(({strict:'mode_strict',alias:'mode_alias',preferred:'mode_preferred'})[item.requestMode] ?? (item.requestMode === null ? 'mode_auto' : 'unknown'))),
          factSection(t('fact_requested'), h('div', { style: { display: 'grid', gap: '4px' } }, requestedRow, pinNote)),
          factSection(t('fact_recommended'), h('div', { style: { display: 'grid', gap: '4px' } },
            recommended, reason, selectionSummary, candidateOrder, candidateRejectionRows, poolRejectionRows, shadow)),
          factSection(t('fact_dispatched'), dispatched),
          factSection(t('fact_responded'), responded),
          r2Section,
          actionable,
          h('div', { style: { display: 'grid', gap: '4px', fontSize: '12px', opacity: .8 } },
            item.time && h('div', null, formatDate(item.time)),
            item.childSessionId && h('div', null, uiSessionCell(item.childSessionId, titles)),
            timeline,
            item.turnCount != null && h('div', null, uiInterp(t('delegation_turns'), { n: item.turnCount })),
            item.lastOutcome != null && h('div', { style: failureOutcomes.has(item.lastOutcome) ? { color: UI.fail } : undefined },
              t('col_outcome') + ' · ' + item.lastOutcome),
            item.decisionCostUsd != null && h('div', null, t('decision_cost') + ' · ' + item.decisionCostUsd + ' USD'),
            item.verdict != null && h('div', null, t('outcome') + ' · ' + (item.verdict === 'accepted' ? t('verdict_accept') : t('verdict_rework'))),
            item.editScope && h('div', null, t('edit_' + item.editScope) + ' · ' + t('scope_' + item.editScopeSource))),
          outcomeControls(item, outcome, onOutcome))
      }

      function decisionList(items, titles, outcome, onOutcome, selectedId, onSelect) {
        if (!Array.isArray(items) || !items.length) return null
        return h('div', { role: 'list', style: { display: 'grid', gap: '8px', minWidth: 0 } },
          items.map(item => {
            const evidence = decisionEvidence(item)
            const id = item.recommendationId ?? item.eventId
            const facts = [
              [t('fact_requested'),fmtPair(item.requestedModel)],
              [t('fact_recommended'),fmtPair(item.route)],
              [t('fact_dispatched'),fmtPair(item.childRequestedModel)],
              [t('fact_responded'),fmtPair(item.executed)],
            ]
            return h(uiListRow, {
              key: id, selected: selectedId === id, onOpen: () => onSelect(id),
              ariaLabel: [item.summary ?? item.task ?? '', ...facts.map(([label,value])=>label+' '+value), evidence.label].join(' · '),
              leading: uiStatusDot(evidence.tone),
              title: h('span', { translate: 'no' }, item.summary ?? item.task ?? '—'),
              meta: h('span',{style:{display:'grid',gridTemplateColumns:'repeat(auto-fit,minmax(min(100%,160px),1fr))',gap:'4px 12px'}},
                ...facts.map(([label,value])=>h('span',{key:label,style:{minWidth:0}},
                  h('span',{style:{display:'block',color:UI.text2}},label),
                  h('span',{translate:'no',style:{display:'block',fontFamily:UI_MONO,color:UI.text,overflowWrap:'anywhere'}},value))),
                item.time && h('span',{style:{gridColumn:'1 / -1'}},formatDate(item.time))),
              status: h('span', { style: { color: UI.text, textAlign: 'right', maxWidth: '22ch', overflowWrap: 'anywhere' } }, evidence.label),
            })
          }))
      }

      // Render one task binding: a pin is a single 'task → provider/model' line; a
      // strategy binding is an ordered candidate list with strategy and fallback
      // alongside it (design line 83). Bindings arrive pre-normalized by
      // formatTaskBinding: pins are strings, strategies are { candidates, strategy, fallback }.
      function policyBinding(task, binding) {
        if (binding && typeof binding === 'object' && !Array.isArray(binding) && Array.isArray(binding.candidates)) {
          return h('div', { key: task, style: { display: 'grid', gap: '2px' } },
            h('div', null,
              h('span', { style: { fontWeight: 600 }, translate: 'no' }, task),
              h('span', { style: { opacity: .75 } }, ' · ' + strategyLabel(binding.strategy)
                + ' · ' + t(binding.fallback === 'eligible' ? 'fallback_eligible' : 'fallback_none'))),
            binding.candidates.map((c, i) => h('div', { key: i, style: { fontFamily: UI_MONO, opacity: .85 } },
              String(i + 1) + '. ' + (typeof c === 'string' ? c : fmtPair(c)))))
        }
        return h('div', { key: task, style: { fontFamily: UI_MONO } }, task + ' → ' + fmtBinding(binding))
      }

      function modelRegistry(data) {
        const routes = Array.isArray(data.routes) ? data.routes : null
        const aliases = data.modelAliases && typeof data.modelAliases==='object' && !Array.isArray(data.modelAliases)
          ? Object.entries(data.modelAliases) : null
        const yesNo = value => t(value===true?'registry_yes':value===false?'registry_no':'registry_unknown')
        const enabled = routes && routes.every(r=>typeof r?.enabled==='boolean')
          ? routes.filter(r=>r.enabled).length : null
        const counts = routes ? uiInterp(t('registry_count'),{n:routes.length,enabled:enabled ?? '—'}) : t('registry_unknown')
        return h('details',{style:{border:'1px solid '+UI.border,borderRadius:'8px',padding:'10px 12px',minWidth:0}},
          h('summary',{style:{cursor:'pointer',fontSize:'13px',fontWeight:600,overflowWrap:'anywhere'}},t('registry')+' · '+counts),
          h('div',{style:{display:'grid',gap:'10px',marginTop:'10px',minWidth:0}},
            h('small',{style:{color:UI.text2}},t('registry_hint')),
            routes?.length ? h('div',{role:'list',style:{display:'grid',gap:'8px',minWidth:0}},
              routes.map((r,i)=>h('div',{key:i,role:'listitem',style:{border:'1px solid '+UI.border,borderRadius:'8px',
                padding:'10px',display:'grid',gap:'6px',minWidth:0,overflowWrap:'anywhere'}},
                h('div',{style:{fontFamily:UI_MONO,fontWeight:600},translate:'no'},fmtPair(r)),
                h('div',{style:{display:'flex',gap:'6px',flexWrap:'wrap'}},
                  uiChip(t('registry_state')+' · '+yesNo(r?.enabled)),
                  uiChip(t('registry_tier')+' · '+(r?.tier ?? '—')),
                  uiChip(t('registry_tools')+' · '+yesNo(r?.tools)),
                  uiChip(t('registry_images')+' · '+yesNo(r?.images)),
                  uiChip(t('registry_local')+' · '+yesNo(r?.local))),
                h('div',{style:{fontSize:'12px',color:UI.text2}},t('registry_window')+' · '+uiFmtNum(r?.contextWindow)),
                r?.description && h('small',{translate:'no',style:{color:UI.text2}},r.description))))
              : uiEmpty(routes ? t('routes_none') : t('registry_unknown')),
            h('strong',{style:{fontSize:'13px'}},t('registry_aliases')),
            aliases?.length ? h('div',{style:{display:'grid',gap:'6px'}},
              aliases.map(([name,target])=>h('div',{key:name,translate:'no',
                style:{fontFamily:UI_MONO,fontSize:'12px',overflowWrap:'anywhere'}},name+' → '+fmtBinding(target))))
              : h('small',{style:{color:UI.text2}},t(aliases?'registry_no_aliases':'registry_unknown'))))
      }

      function policyStatus(data) {
        if (!data) return null
        const host = data.hostSelection
        const pins = Object.entries(data.taskModel ?? {})
        for (const [scope, model] of Object.entries(data.editModels ?? {})) {
          pins.push([t('edit_' + scope), model])
        }
        let hostTone = 'warn', hostText = t('host_unavailable'), hostDetail = null
        if (host && host.available) {
          if (host.error) {
            hostTone = 'fail'
            hostText = t('host_error_short')
            hostDetail = host.error
          } else if (!host.enabled) {
            hostTone = 'idle'
            hostText = t('host_disabled_short')
            hostDetail = t('host_disabled')
          } else if (!host.allowedRoutes.length) {
            hostTone = 'fail'
            hostText = t('host_empty_short')
            hostDetail = t('host_empty')
          } else {
            hostTone = 'ok'
            hostText = t('host_ready_short')
          }
        }
        const bypassed = data.respectHostAuthorization === false
        const hostDetails = h('div', { style: { display: 'grid', gap: '2px' } },
          bypassed && h('div', null, t('host_bypassed')),
          hostDetail && h('div', null, hostDetail))
        return uiCard(h(React.Fragment, null,
          h('div', { style: { fontSize: '12px' } },
            h('span', { style: { opacity: .7 } }, t('policy') + ' · '),
            h('span', { style: { fontFamily: UI_MONO } }, (data.engineVersion ?? 'v1') + ' · ' + (data.policyId ?? '—'))),
          modelRegistry(data),
          pins.length > 0 && h('div', { style: { fontSize: '12px', display: 'grid', gap: '6px' } },
            h('div', { style: { opacity: .7 } }, t('task_model')),
            pins.map(([task, model]) => policyBinding(task, model))),
          h('div', { style: { fontSize: '12px', display: 'grid', gap: '4px' } },
            h('div', { style: { display: 'flex', flexWrap: 'wrap', alignItems: 'center', gap: '6px' } },
              h('span', { style: { opacity: .7 } }, t('host_selection')),
              uiStatusDot(hostTone),
              h('span', null, hostText),
              hostTone === 'ok' && host.allowedRoutes.map((m, i) =>
                React.cloneElement(uiChip(fmtPair(m)), { key: i }))),
            (hostDetail || bypassed) && disclosure(t('details'), hostDetails))),
        { gap: 4 })
      }

      function eventCells(row) {
        const purpose = row.purpose ?? t('purpose_chat')
        let event = kindLabel(row.kind), action = '—', model = row.requested
        switch (row.kind) {
          case 'shadow': {
            event = purpose
            const detail = row.proposed
              ? t('suggested') + ' · ' + fmtPair(row.proposed)
                + (row.proposed.contextVerified === false ? ' · ' + t('context_unverified') : '')
              : t(proposalReasons[row.proposalReason] ?? 'reason_unknown')
            action = disclosure(h('span', null, t('observed'), badge(t('shadow_simulated'))), detail)
            break
          }
          case 'auxiliary':
            event = row.purpose ?? event
            model = row.dispatched
            action = model ? disclosure(t('dispatched'), t('requested') + ' · ' + fmtPair(row.requested)) : t('no_dispatch')
            break
          case 'delegation-recommendation':
            model = row.route
            action = model ? h('span', null, t('recommended'), badge(t('task_selected'))) : t('no_candidate')
            if (row.task || row.reason) action = disclosure(action, [row.task, row.reason].filter(Boolean).join(' · '))
            break
          case 'delegation-call':
            action = t('original')
            if (row.purpose) event = disclosure(event, purpose)
            break
          case 'delegation-start':
            action = t('started')
            break
          case 'delegation-turn':
            if (row.turn != null) event = uiInterp(t('turn_n'), { n: row.turn })
            break
          case 'privacy-block':
            action = t('blocked')
            event = disclosure(event, purpose)
            break
        }
        return { event, action, model: fmtPair(model) }
      }

      function eventTable(rows, allSessions, currentPolicyId, sessionTitles) {
        const columns = ['col_time', 'col_event', 'col_model', 'col_action', 'col_outcome', 'col_tokens', 'col_elapsed']
        if (allSessions) columns.splice(1, 0, 'col_session')
        let previousDay
        const body = []
        for (const [i, row] of rows.entries()) {
          const stale = currentPolicyId != null && row.policyId != null && row.policyId !== currentPolicyId
          const day = formatDate(row.time, 'day')
          if (day !== previousDay) {
            body.push(h('tr', { key: 'day-' + i }, h('td', { colSpan: columns.length,
              style: { padding: '10px', fontWeight: 600, background: UI.surface } }, day)))
            previousDay = day
          }
          const { event, action, model } = eventCells(row)
          const failed = failureOutcomes.has(row.outcome)
          body.push(h('tr', { key: row.id ?? 'row-' + i, style: { borderBottom: '1px solid ' + UI.border } },
            h('td', { style: uiTableCell, title: (stale ? t('stale_policy') + ' · ' + row.policyId + ' — ' : '') + formatDate(row.time) },
              h('span', null, stale && h('span', { title: t('stale_policy') + ' · ' + row.policyId,
                style: { marginRight: '5px', opacity: .55, fontSize: '12px' } }, '◌'), formatDate(row.time, 'time'))),
            allSessions && h('td', { style: uiTableCell }, uiSessionCell(row.sessionId, sessionTitles)),
            h('td', { style: uiTableCell }, event),
            h('td', { style: { ...uiTableCell, width: '100%', minWidth: '16ch', whiteSpace: 'normal', overflowWrap: 'anywhere', fontFamily: UI_MONO, fontSize: '12px' }, translate: 'no' }, model),
            h('td', { style: { ...uiTableCell, color: row.kind === 'privacy-block' ? UI.fail : undefined } }, action),
            h('td', { style: { ...uiTableCell, color: failed ? UI.fail : undefined } },
              failed
                ? h('span', { style: { display: 'inline-flex', alignItems: 'center', gap: '5px' } }, uiStatusDot('fail'), row.outcome ?? '—')
                : (row.outcome ?? '—'),
              row.retry && h('div', null, t('retry'))),
            h('td', { style: uiTableNum, title: String(row.usage?.totalTokens ?? '') }, uiFmtTokens(row.usage?.totalTokens)),
            h('td', { style: uiTableNum }, uiFmtMs(row.elapsedMs))))
        }
        return h('div', { style: { maxWidth: '100%', overflowX: 'auto' } },
          h('table', { 'aria-label': t('tab_label'), style: { width: '100%', borderCollapse: 'collapse', fontSize: '13px', textAlign: 'left' } },
            h('thead', null, h('tr', null, columns.map(key => h('th', { key, scope: 'col',
              style: key === 'col_tokens' || key === 'col_elapsed' ? uiTableNum : uiTableCell }, t(key))))),
            h('tbody', null, body)))
      }

      function toggle(label, active, onClick, key) {
        const button = uiBtn(label, onClick, { active })
        return key == null ? button : React.cloneElement(button, { key })
      }

      const toolbar = { display: 'flex', gap: '8px', flexWrap: 'wrap', alignItems: 'center' }

      function RoutingTab({ sessionId }) {
        useLocaleTick()
        const [scope, setScope] = useState('session')
        const allSessions = !sessionId || scope === 'all'
        return h(EventView, { key: allSessions ? 'all' : 'session-' + sessionId,
          sessionId: allSessions ? null : sessionId,
          scopeControls: h(React.Fragment, null,
            sessionId && toggle(t('scope_session'), !allSessions, () => setScope('session')),
            toggle(t('scope_all'), allSessions, () => setScope('all'))) })
      }

      function EventView({ sessionId, scopeControls }) {
        const [selected, setSelected] = useState([])
        const [cursors, setCursors] = useState([])
        const [revision, setRevision] = useState(0)
        const [result, setResult] = useState(null)
        const [outcome, setOutcome] = useState({})
        const [selectedId, setSelectedId] = useState(null)
        const [decisionQuery, setDecisionQuery] = useState('')
        const [evidenceFilter, setEvidenceFilter] = useState('all')
        // U7: stable focus-restore target (the observed-events block, never
        // unmounted by a selection change) so drawer close returns focus here
        // instead of racing the selection-clear cleanup.
        const listRef = useRef(null)
        const hostRef = useRef(null)
        const params = new URLSearchParams()
        if (sessionId) params.set('sessionId', sessionId)
        if (selected.length) params.set('kind', selected.join(','))
        if (cursors.length) params.set('before', cursors.at(-1))
        const query = params.toString()
        const readRequest = useRef(null)
        const writes = useRef(new Map())
        const denied = useRef(false)
        function cancelRequests() {
          readRequest.current?.abort()
          for (const request of writes.current.values()) request.abort()
          writes.current.clear()
        }
        useEffect(() => cancelRequests, [])
        function denyAccess() {
          denied.current = true
          cancelRequests()
          setCursors([])
          setSelected([])
          setSelectedId(null)
          setOutcome({})
          setDecisionQuery('')
          setEvidenceFilter('all')
          setResult({owner:true})
        }
        useEffect(() => {
          if (denied.current) return
          const controller = new AbortController()
          readRequest.current = controller
          async function load() {
            try {
              const res = await fetch('/model-routing/state?' + query, { signal: controller.signal })
              if (res.status === 401 || res.status === 403) {
                if (!controller.signal.aborted) denyAccess()
                return
              }
              if (!res.ok) throw new Error('HTTP ' + res.status)
              const data = await res.json()
              if (!controller.signal.aborted) setResult({ data, query, revision })
            } catch (err) {
              if (controller.signal.aborted) return
              setResult(prev => ({ error: String(err?.message ?? err), query, revision,
                data: prev?.query === query ? prev.data : null }))
            }
          }
          load()
          return () => controller.abort()
        }, [query, revision])

        const current = result?.query === query
        const owner = result?.owner === true
        const loading = !owner && (!current || result.revision !== revision)
        const data = current ? result.data : null
        const error = current ? result.error : null
        const stale = current && !owner && error != null && data != null
        const summary = data?.summary
        const rows = current ? data?.rows : null
        const byKind = summary?.byKind ?? {}
        const kinds = [...new Set([...Object.keys(byKind), ...selected])]
        const matches = selected.length ? selected.reduce((sum, kind) => sum + (byKind[kind] ?? 0), 0) : summary?.total
        function toggleKind(kind) {
          setSelectedId(null)
          setCursors([])
          setSelected(prev => prev.includes(kind) ? prev.filter(k => k !== kind) : [...prev, kind])
        }
        function changePage(update) {
          setSelectedId(null)
          setCursors(update)
        }
        function refresh() {
          if (cursors.length) setSelectedId(null)
          if (denied.current) {
            denied.current = false
            setResult(null)
          }
          setCursors([])
          setRevision(n => n + 1)
        }
        async function recordOutcome(recommendationId, verdict) {
          // Both controls can fire before React renders the disabled state.
          if (denied.current || writes.current.has(recommendationId)) return
          const controller = new AbortController()
          writes.current.set(recommendationId,controller)
          setOutcome(o => ({ ...o, [recommendationId]: { status: 'pending', verdict } }))
          try {
            const res = await fetch('/model-routing/outcome', {
              method: 'POST', signal:controller.signal,
              headers: { 'content-type': 'application/json' },
              body: JSON.stringify({ recommendationId, verdict }),
            })
            if (controller.signal.aborted) return
            if (res.status === 401 || res.status === 403) { denyAccess(); return }
            if (!res.ok) throw new Error('HTTP ' + res.status)
            setOutcome(o => ({ ...o, [recommendationId]: { status: 'saved', verdict } }))
            setRevision(n => n + 1)
          } catch (err) {
            if (controller.signal.aborted) return
            setOutcome(o => ({ ...o, [recommendationId]: { status: 'failed', verdict, error: String(err?.message ?? err) } }))
          } finally {
            if (writes.current.get(recommendationId) === controller) writes.current.delete(recommendationId)
          }
        }

        const decisions = data?.delegations ?? []
        const totalLoaded = decisions.length
        const visibleDecisions = filterDecisions(decisions, decisionQuery, evidenceFilter)
        const recommendedCount = decisions.filter(d => d.route).length
        const launchedCount = decisions.filter(d => d.childRequestedModel).length
        const respondedCount = decisions.filter(d => d.executed).length
        const selectedItem = selectedId ? decisions.find(d => (d.recommendationId ?? d.eventId) === selectedId) : null
        // U4: distinct empty reasons — incomplete policy (no routes), no stored
        // decisions, no matching decisions, or empty observed events.
        const hasFilter = selected.length > 0
        const routesMissing = data != null && data.routesConfigured === 0
        const noDecisions = decisions.length === 0
        const noEvents = !rows || rows.length === 0

        const funnel = uiMetrics([
          { key: 'recommended', label: t('funnel_recommended'), value: String(recommendedCount),
            hint: uiInterp(t('funnel_recommended_hint'), { n: totalLoaded }) },
          { key: 'launched', label: t('funnel_launched'), value: String(launchedCount),
            hint: uiInterp(t('funnel_launched_hint'), { n: recommendedCount }) },
          { key: 'responded', label: t('funnel_responded'), value: String(respondedCount),
            hint: uiInterp(t('funnel_responded_hint'), { n: launchedCount }) },
        ])

        const outcomesSummary = data?.taskOutcomes && Object.keys(data.taskOutcomes).length > 0
          ? h('div', { style: { display: 'grid', gap: '4px', padding: '10px',
              border: '1px solid ' + UI.border, borderRadius: '8px', background: UI.surface } },
              h('div', { style: { fontSize: '12px', fontWeight: 600, opacity: .8 } }, t('outcomes_by_task')),
              Object.entries(data.taskOutcomes).map(([task, o]) => h('div', { key: task,
                style: { fontSize: '12px', fontFamily: UI_MONO } },
                task + ' · ' + o.samples + ' ' + t('samples') + ' · ' + t('accepted') + ' ' + o.accepted + '/' + o.samples +
                  ' · ' + Math.round(o.acceptRate * 100) + '% ' + t('accept_rate'))))
          : null

        // U4: decisions and observed events keep SEPARATE empty states so a
        // filtered-to-zero view never hides the active filters or the "Clear
        // filters" action, and the policy block stays visible in every branch.
        const decisionsEmpty = noDecisions ? (routesMissing ? 'no_routes_hint' : 'no_decisions') : null
        const eventsEmpty = noEvents ? (hasFilter ? 'no_matches' : 'no_records') : null

        const decisionsBlock = h('div', { style: { display: 'grid', gap: '8px', minWidth: 0 } },
          uiSectionTitle(t('decisions_title'), h('span', { style: { fontSize: '12px', color: UI.text2 } },
            uiInterp(t('loaded_scope'), { n: totalLoaded }))),
          h(React.Fragment, null,
                h('div', { style: { display:'flex', flexWrap:'wrap', gap:'8px', alignItems:'flex-end' } },
                  h(uiSearch, { value:decisionQuery, label:t('decision_search'), placeholder:t('decision_search_hint'),
                    onCommit:value=>{setSelectedId(null);setDecisionQuery(value)} }),
                  h(uiSegmented, { label:t('evidence_filter'), value:evidenceFilter,
                    options:['all','match','mismatch','failed','unknown'].map(value=>({value,label:t('evidence_'+value)})),
                    onChange:value=>{setSelectedId(null);setEvidenceFilter(value)} }),
                  (decisionQuery || evidenceFilter !== 'all') && uiBtn(t('clear_filters'),()=>{setSelectedId(null);setDecisionQuery('');setEvidenceFilter('all')})),
                h('small', {style:{color:UI.text2}},uiInterp(t('decision_matches'),{matching:visibleDecisions.length,loaded:totalLoaded})),
                !visibleDecisions.length ? uiEmpty(t(decisionsEmpty ?? 'decision_no_matches')) : decisionList(visibleDecisions, data?.sessionTitles, outcome, recordOutcome, selectedId, setSelectedId)))

        const observedBlock = h('div', { ref: listRef, tabIndex: -1, style: { display: 'grid', gap: '8px', minWidth: 0, outline: 'none' } },
          uiSectionTitle(t('observed_calls'), h('span', { style: { fontSize: '12px', color: UI.text2 } },
            t('observed_filter_hint'))),
          (kinds.length > 1 || selected.length > 0) && h('div', { style: toolbar },
            toggle(t('all'), !selected.length, () => { setSelectedId(null); setSelected([]); setCursors([]) }, '__all__'),
            kinds.map(kind => toggle(kindLabel(kind) + ' ' + (byKind[kind] ?? 0), selected.includes(kind), () => toggleKind(kind), kind)),
            hasFilter && uiBtn(t('clear_filters'), () => { setSelectedId(null); setSelected([]); setCursors([]) })),
          rows && rows.length
            ? eventTable(rows, !sessionId, data?.policyId, data?.sessionTitles)
            : h('div', { style: { fontSize: '12px', color: UI.text2 } }, eventsEmpty ? t(eventsEmpty) : null),
          rows && h('small', null, uiInterp(t('showing'), { count: rows.length, total: matches })),
          (cursors.length > 0 || data?.nextCursor != null) && h('div', { style: toolbar },
            uiBtn(t('newer'), () => changePage(prev => prev.slice(0, -1)), { disabled: loading || !cursors.length }),
            uiBtn(t('older'), () => changePage(prev => [...prev, data.nextCursor]), { disabled: loading || data?.nextCursor == null })))

        const body = h(React.Fragment, null,
          funnel,
          decisionsBlock,
          data && policyStatus(data),
          data?.learning?.length > 0 && disclosure(t('learning'), data.learning.map(r =>
            h('div', { key: JSON.stringify([r.endpoint, r.task, r.revision]) },
              r.endpoint + ' · ' + r.revision + ' · ' + r.task + ' · ' + t('accepted') + ' ' + r.accepted + '/' + r.samples))),
          data?.feedbackCoverage?.length > 0 && disclosure(t('feedback_quality'),
            h('div',{style:{display:'grid',gap:'10px',overflowWrap:'anywhere'}},
              h('small',null,t('feedback_scope')),
              data.feedbackCoverage.map(r=>h('div',{key:r.task},
                h('strong',{translate:'no'},r.task),
                h('div',null,t('feedback_ratio')+' · '+r.judged+' / '+r.recommended+' ('+Math.round(100*r.coverage)+'%)'),
                h('div',null,t('effective_samples')+' · '+r.weight.toFixed(2)),
                h('div',null,t('feedback_interval')+' · '+(r.wilson95
                  ? Math.round(100*r.accepted/r.judged)+'% ['+r.wilson95.map(v=>(v*100).toFixed(1)+'%').join(' – ')+']' : '—')))))),
          outcomesSummary,
          observedBlock,
          data?.databasePath && h('small', { style: { overflowWrap: 'anywhere', opacity: .7 } },
            t('database') + ' · ' + data.databasePath))

        return h('div', { ref: hostRef, style: { padding: '16px', minWidth: 0, display: 'grid', gridTemplateColumns: 'minmax(0,1fr)', gap: '14px' } },
          h(uiPageHeader, {
            title: t('tab_label'),
            subtitle: t('decisions_subtitle'),
            actions: h('div', { style: { display: 'flex', gap: '8px', alignItems: 'center', flexWrap: 'wrap' } },
              scopeControls,
              uiBtn(t(loading ? 'refreshing' : 'refresh'), refresh, { disabled: loading })),
          }),
          owner
            ? h('div', { style: { display: 'grid', gap: '10px', justifyItems: 'start' } },
                uiErrorBox(t('owner_required')), uiBtn(t('feedback_retry'), refresh))
            : h(uiAsyncState, {
                loading, error, empty: false, hasData: data != null, stale,
                onRetry: refresh,
                labels: { loading: t('refreshing'), error: t('cannot_reach'), retry: t('feedback_retry'),
                  stale: t('stale'), staleError: t('stale_error'), empty: t('no_records') },
              },
                body),
          h(uiDetailDrawer, {
            open: !!selectedItem, onClose: () => setSelectedId(null), width: 640,
            title: selectedItem ? (selectedItem.summary ?? selectedItem.task ?? t('details')) : t('details'),
            closeLabel: t('close'),
            fallbackFocusRef: listRef, hostRef,
            children: selectedItem ? decisionDetail(selectedItem, data?.sessionTitles, outcome, recordOutcome) : null,
          }))
      }

      ctx.slots.inject('conversation.view', () => ctx.slots.register({
        name: 'conversation.view',
        id: 'model-routing',
        order: 40,
        label: () => t('tab_label'),
        locale: NS,
      }, RoutingTab))
    }

    return { inject: ['slots', 'locale'], apply, __test: { filterDecisions, classifyDecision, firstActionableRejection, executionStateSummary } }
  },
})
