// Browser entry loaded by the DSH Web surface (also embedded in Desktop).
window.__ModuleLoader__.load({
  id: '@local/dsh-observability',
  factory(require) {
    const React = require('react')
    const { createElement:h, useState, useEffect, useRef, useCallback } = React
    const NS = 'dsh-observability'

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

    // ---- end of inlined scripts/ui/shared-ui-kit.js ----

    const en = {
      turnP50: "Turn P50",
      turnP95: "Turn P95",
      turnSamples: "Turn samples",
      modelCallP50: "Model call P50",
      modelCallP95: "Model call P95",
      modelCallSamples: "Model call samples",
      firstChunkP50: "First chunk P50",
      firstChunkP95: "First chunk P95",
      firstChunkSamples: "First chunk samples",
      knownInput: "Known input",
      knownOutput: "Known output",
      knownTotal: "Known total",
      totalUnknown: "unknown",
      totalCoverage: "Total coverage",
      wf_title: "Workflow usage",
      wf_peakAgents: "Peak concurrency",
      wf_legacy: "Older calls lack retry and loop telemetry. Counts are lower bounds.",
      wf_coverage: "Partial USD coverage",
      wf_scope: "Retained session and direct children · all dates · advisory only",
      wf_partial: "Partial results due to the query limit",
      wf_tokens: "Tokens",
      wf_calls: "Attempts",
      wf_completed: "Completed",
      wf_tools: "Tools",
      wf_retries: "Retries",
      wf_input: "Input",
      wf_output: "Output",
      wf_read: "Cache read",
      wf_write: "Cache write",
      wf_missing: "Unknown usage",
      wf_unpriced: "Unpriced calls",
      wf_context: "Latest input",
      wf_peak: "Peak input",
      wf_decisions: "Selections",
      wf_recommended: "Recommendations",
      wf_dispatches: "Dispatch calls",
      wf_messages: "Messages",
      wf_children: "Children",
      wf_active: "Open children",
      wf_child: "Child",
      wf_lead: "Lead",
      wf_maxTokens: "Token budget",
      wf_maxDurationMinutes: "Duration",
      wf_maxConcurrentAgents: "Concurrency",
      wf_maxModelCalls: "Model calls",
      wf_maxToolCalls: "Tool calls",
      wf_maxCostUsd: "USD budget",
      wf_costCoverage: "USD coverage",
      wf_repeatedCall: "Repeated tool arguments",
      wf_failureLoop: "Repeated failure warnings",
      wf_matchedSuccess: "Later matching successes",
      wf_limit: "Limit reached",
      wf_warning: "Warning",
      wf_critical: "Critical",
      wf_handoff: "Prepare handoff",
      wf_inspect: "Check progress",
      ui_first_chunk: 'Model call first chunk', ui_visible_text: 'First visible text',
      ui_turn_first_chunk: 'Turn first chunk', ui_samples: 'samples',
      ui_first_chunk_hint: 'Model call first chunk: host assistant-stream start → committed first stream chunk. Not comparable to a provider TTFT.',
      ui_req_known_resp_unknown: 'request model known / response model unknown',
      ui_request: 'Request', ui_response: 'Response', ui_no_start_evidence: 'No launch evidence yet',
      ui_ambiguous: 'Same tag on multiple child sessions — ambiguous, not linked',
      ui_unlinked: 'unlinked records', ui_decision_cost: 'Routing decision cost',
      ui_pending: 'awaiting evaluation', ui_truncated: 'truncated', ui_not_captured: 'not captured',
      ui_zero_hits: 'zero hits', ui_recall_error: 'recall error', ui_calls: 'Related calls',
      ui_child: 'child session', ui_verdict: 'Verdict', ui_unknown: 'unknown',
      ui_recommendation: 'Recommendation', ui_call: 'call',
      'ctx_title': 'Latest live context estimate',
      'ctx_reserve': 'Output reserve',
      'ctx_fallback': 'Preview only. This host cannot safely apply selected changes.',
      "trend_title": "Tool failures over time",
      "trend_matched": "Matched successes / warnings",
      "trend_unmatched": "Without matched success",
      "trend_missing": "Success without warning in range",
      "trend_mean": "Mean time to matched success",
      "trend_hint": "From repeated failure warning to matching success in this range. Retry intent is unknown.",
      "trend_partial": "Partial coverage. Warning group limit reached.",
      "trend_disabled": "Warning tracking is disabled. Recovery times are unavailable.",
      "ctx_reduction": "Host reduction (tokens)",
      "ctx_pairs": "Measured pairs",
      "ctx_read_tokens": "Recovery tokens",
      "ctx_pages": "Pages read",
      "ctx_accounting_hint": "Visible replacements and pages read in this session instance. Local estimates only.",
      "ctx_incomplete": "Partial replacement coverage",
      'ctx_input': 'Input / budget',
      'ctx_savings': 'Estimated reduction',
      'ctx_candidates': 'Candidates',
      'ctx_count': 'Pruned results',
      'ctx_observe': 'Observe',
      'ctx_shadow': 'Preview',
      'ctx_prune': 'Native pruning',
      'ctx_none': 'No action',
      'ctx_proposed': 'Proposed',
      'ctx_no-gain': 'No gain',
      'ctx_unavailable': 'Unavailable',
      'ctx_turn-unverified': 'Turn unverified',
      'ctx_blocked': 'Repeat blocked',
      'ctx_pruned': 'Pruned',
      'ctx_unchanged': 'Unchanged',
      'ctx_error': 'Failed',
      'ctx_partial': 'Partial preview',
      reliability: 'Reliability', failed_attempts: 'Failed attempts', aborted_attempts: 'Aborted attempts', unsettled_attempts: 'Unsettled attempts', recovered_steps: 'Recovered / affected steps', failed_tools: 'Errors / ended tools', pending_tools: 'Tools without end', repeated_tool_errors: 'Repeated tool errors',
      failure_groups: 'Synchronized failure groups', grouped_failures: 'Failures in groups', retries_observed: 'Observed retries', retries_identified: 'Retries with an ID', retries_correlated: 'Correlated retries', retries_unlinked: 'Unlinked retries',
      failure_groups_hint: 'Groups span one parent/child tree and a ≤50 ms end window; the cause stays unknown.',
      retry_unknown_outcomes: 'Retries with unknown outcome', retry_link_hint: 'Several retries can share an ID. The host reports neither the originating attempt nor the retry outcome. Step recovery is counted separately.',
      overview: 'Overview', sessions: 'Sessions', capture_status: 'Capture status',
      refresh: 'Refresh', updated_at: 'Updated at {time}',
      time: 'Time', range_24h: '24 hours', range_7d: '7 days', range_30d: '30 days',
      range_365d: '365 days', model: 'Model', all: 'All', clear_model_filter: 'Clear model filter · {model}',
      all_sessions: 'All sessions', current_session: 'Current session',
      session_format: 'Session format', auto: 'Auto',
      card_turns: 'Turns', completed_turns: 'Completed turns', errors: 'Errors', aborted: 'Aborted',
      incomplete: 'Incomplete', other_finals: 'Other finals', error_rate: 'Error rate',
      card_latency: 'Latency', turn: 'Turn', model_call: 'Model call', p50: 'P50', p95: 'P95',
      overview_decision_cost: 'Routing decision costs (all models in the time range)',
      overview_error_rate: 'Error rate excludes aborted and incomplete turns.',
      overview_cost_coverage: 'Cost coverage across model attempts',
      overview_token_usage: 'Token usage',
      overview_usage_coverage: 'Each total includes only attempts with that field reported; coverage may differ.',
      card_tokens: 'Tokens & cost', known_input: 'Known input', known_output: 'Known output',
      known_total: 'Known total', total_coverage: 'Total coverage', unknown: 'unknown',
      cost: 'Cost', cost_unknown_some: 'unknown {n} calls', cost_unknown_all: 'unknown for all {n} calls',
      tokens_n: 'tokens {n}', tokens_estimate: '≈{n} tokens',
      input: 'Input', output: 'Output', cache_read: 'Cache read', cache_write: 'Cache write',
      reasoning: 'Reasoning', conflict_list: 'conflict: {list}',
      hits_n: 'hits {n}', mode_unknown: 'mode unknown', fallback_unknown: 'fallback unknown',
      degraded: 'degraded', not_degraded: 'not degraded',
      recommendation: 'recommendation {id}', policy: 'policy {id}', decision: 'decision {id}',
      no_observations: 'No observations in this range.',
      open_this_session: 'Open this session', open_parent: 'Open parent',
      open_related_session: 'Open related session', loading: 'Loading…', load_failed: 'Load failed',
      previous: 'Previous', next: 'Next',
      session_activity: 'session activity', version_tag: 'v{version}', turn_n: 'turn {n}', step_n: 'step {n}',
      kind_model_call: 'model call', kind_step: 'step', kind_turn: 'turn', kind_error: 'error', kind_tool: 'tool',
      kind_subagent: 'subagent', child_sessions: 'Child sessions',
      recent_plugin_activity: 'Recent plugin activity (session-scoped)',
      shadow_suggestion: 'shadow suggestion', recall_hits: 'recall hits {n}',
      database: 'Database', connected: 'connected', connecting: 'connecting',
      queued: 'Queued', dropped: 'Dropped', invalid: 'Invalid', unknown_count: 'Unknown',
      duplicates: 'Duplicates', profile: 'Profile', host_sdk: 'Host SDK',
      since_start: 'Since start', last_write: 'Last write', retained_days: 'Retained {n} days',
      showing_history: 'Showing SQLite history',
      host_summary: 'Host summary · {mode} · {turns} turns / {steps} steps · model {modelMs} · tool {toolMs}',
      live: 'live', checkpoint: 'checkpoint',
      history_coverage: 'History coverage · {since} — {through}',
      state_open: 'in progress', state_incomplete: 'incomplete', state_not_captured: 'not captured',
      state_completed: 'completed', state_error: 'error', state_aborted: 'aborted',
      state_interrupted: 'interrupted', state_closed: 'closed', state_unsettled: 'no final message',
      state_blocked: 'blocked', state_max_tokens: 'token limit reached', state_forked: 'forked',
      state_unknown: 'unknown',
      trace_tab: 'Traces',
      trace_result: 'Result',
      trace_status_all: 'All statuses',
      trace_window: 'Window',
      trace_window_24h: '24h',
      trace_window_7d: '7d',
      trace_window_30d: '30d',
      trace_window_all: 'All',
      trace_scope: 'Scope',
      trace_scope_all: 'All sessions',
      trace_scope_current: 'Current session',
      trace_col_trace: 'Trace',
      trace_col_started: 'Started',
      trace_col_duration: 'Duration',
      trace_col_spans: 'Spans',
      trace_col_subagents: 'Subagents',
      trace_col_models: 'Model',
      trace_col_coverage: 'Coverage',
      trace_col_verdict: 'Verdict',
      trace_load_more: 'Load more',
      trace_showing: 'Showing {n} traces',
      trace_no_more: 'No more traces',
      trace_empty: 'No traces yet. Start a conversation and the run tree will appear here.',
      trace_disabled_title: 'Workflow Trace is not enabled',
      trace_disabled_body: 'Trace capture is opt-in and off by default. No prompts, tool arguments, or memory content are recorded.',
      trace_disabled_enable: 'Enable workflowTrace.enabled',
      trace_config_hint: 'Add this to dsh-observability/cordis.patch.yml, then restart the host.',
      trace_copy_config: 'Copy config',
      trace_copied: 'Copied',
      trace_copy_failed: 'Copy failed',
      trace_not_found: 'This trace no longer exists.',
      trace_back: 'Back to list',
      trace_run_title: 'Run',
      trace_root_unknown: 'unknown session',
      trace_id_label: 'Trace',
      trace_coverage_legend: 'Coverage',
      trace_cov_ok: 'ok >=90%',
      trace_cov_warn: 'degraded 40-89%',
      trace_cov_fail: 'incomplete <40%',
      trace_cov_hint: 'Missing: {reasons}',
      trace_cov_hint_none: 'All spans captured',
      trace_cov_reason: '{source}/{state}: {reason} x{n}',
      trace_cov_reasons: '{n} reasons',
      trace_model_unknown: 'model unknown',
      trace_model_unknown_hint: 'No model.call span in this trace, so the executed model is unknown; it is never replaced by the requested model.',
      trace_model_more: '+{n} more',
      trace_routing_chip_hint: 'This trace contains a routing.decision span',
      trace_mode_unknown: 'mode unknown',
      trace_mode: 'mode {mode}',
      trace_rel_just_now: 'just now',
      trace_rel_min: '{n}m ago',
      trace_rel_hour: '{n}h ago',
      trace_rel_day: '{n}d ago',
      trace_status_running: 'running',
      trace_status_completed: 'completed',
      trace_status_failed: 'failed',
      trace_status_cancelled: 'cancelled',
      trace_status_incomplete: 'incomplete',
      trace_status_unknown: 'unknown',
      trace_verdict_pass: 'pass',
      trace_verdict_changes: 'changes requested',
      trace_verdict_not_reviewed: 'not reviewed',
      trace_verdict_unknown: 'unknown',
      trace_verdict_unknown_title: 'Unknown verdict is never shown as pass',
      trace_view_tasks: 'Task tree',
      trace_view_runtime: 'Runtime tree',
      trace_detail_facts: '{time} start · {duration} · {spans} spans · {subagents} subagents',
      trace_spans_truncated: 'Showing the first 500 spans ({n} more)',
      trace_no_spans: 'No spans recorded for this trace.',
      trace_group_routing: 'Decision',
      trace_group_exec: 'Subagents',
      trace_group_memory: 'Memory',
      trace_group_review: 'Review',
      trace_group_integration: 'Integration',
      trace_group_meta: 'synthetic group · {n}',
      trace_group_more: 'expand {n} more',
      trace_collapse: 'collapse',
      trace_low_chip: '{n} low-level calls ({tools} tools · {models} models) · {duration}',
      trace_tokens_in_out: 'in {i} / out {o}',
      trace_hits: 'hits {n}',
      trace_reason: 'reason {code}',
      trace_revision: 'rev {rev}',
      trace_error_code: 'error {code}',
      trace_blocking: '{blocking} blocking / {advisory} advisory',
      trace_requested_model: 'requested {model}',
      trace_attempt: 'attempt {n}',
      trace_subagents_facts: '{n} subagents',
      trace_toggle_children: 'Toggle children',
      trace_expand: 'expand',
      trace_drawer_span_id: 'span id',
      trace_drawer_parent: 'parent span',
      trace_drawer_agent: 'agent',
      trace_drawer_kind: 'kind',
      trace_drawer_started: 'started',
      trace_drawer_duration: 'duration',
      trace_drawer_attempt: 'attempt',
      trace_drawer_task: 'task',
      trace_drawer_privacy: 'Attributes are sanitized; prompts, tool arguments and outputs are not persisted by default.',
      trace_drawer_close: 'Close',
      trace_back_to_tree: 'Back to tree',
      trace_view_events: 'Events',
      trace_hide_events: 'Hide events',
      trace_copy_span: 'Copy span',
      trace_no_events: 'No raw events for this span.',
      trace_events_more: 'Only the first page of events is loaded.',
      trace_events_load_more: 'Load more events',
      obs_header_title: 'Workflow traces',
      obs_refresh_cost: 'Refresh costs',
      obs_header_subtitle: 'Inspect runs, model calls, memory and review evidence.',
      obs_metric_completed: 'Completed runs',
      obs_metric_median: 'Median elapsed',
      obs_metric_cost: 'Model call costs',
      obs_loaded_runs: '{n} loaded runs match the current filters',
      obs_loaded_elapsed: '{n} loaded runs report elapsed time',
      obs_cost_unpriced: '{n} calls without cost evidence',
      obs_cost_meta: 'All sessions · {window} · as of {time}',
      obs_cost_estimated: 'Estimated cost',
      obs_cost_reported: 'Provider-reported cost',
      obs_owner_required: 'Owner access required',
      obs_stale_error: 'Refresh failed; showing stale data',
      obs_cost_stale: 'stale',
      refreshing: 'Refreshing',
      auto_refresh_paused: 'Auto-refresh paused after loading more pages',
      obs_retry: 'Retry',
    }
    const zh = {
      turnP50: "轮次 P50",
      turnP95: "轮次 P95",
      turnSamples: "轮次样本数",
      modelCallP50: "模型调用 P50",
      modelCallP95: "模型调用 P95",
      modelCallSamples: "模型调用样本数",
      firstChunkP50: "首块 P50",
      firstChunkP95: "首块 P95",
      firstChunkSamples: "首块样本数",
      knownInput: "已知输入",
      knownOutput: "已知输出",
      knownTotal: "已知总量",
      totalUnknown: "未知",
      totalCoverage: "总量覆盖",
      wf_title: "工作流用量",
      wf_peakAgents: "峰值并发",
      wf_legacy: "旧调用缺少重试与循环记录，统计仅为下限。",
      wf_coverage: "美元计价覆盖不完整",
      wf_scope: "当前会话与直接子会话 · 全部保留记录 · 仅建议",
      wf_partial: "达到查询上限，仅显示部分记录",
      wf_tokens: "Token",
      wf_calls: "模型尝试",
      wf_completed: "完成响应",
      wf_tools: "工具",
      wf_retries: "重试",
      wf_input: "输入",
      wf_output: "输出",
      wf_read: "缓存读取",
      wf_write: "缓存写入",
      wf_missing: "用量未知",
      wf_unpriced: "费用未知",
      wf_context: "最近输入",
      wf_peak: "峰值输入",
      wf_decisions: "选模",
      wf_recommended: "推荐",
      wf_dispatches: "派发请求",
      wf_messages: "消息",
      wf_children: "子会话",
      wf_active: "活跃子会话",
      wf_child: "子会话",
      wf_lead: "主会话",
      wf_maxTokens: "Token 预算",
      wf_maxDurationMinutes: "执行时间",
      wf_maxConcurrentAgents: "并发数",
      wf_maxModelCalls: "模型调用",
      wf_maxToolCalls: "工具调用",
      wf_maxCostUsd: "美元预算",
      wf_costCoverage: "美元计价覆盖",
      wf_repeatedCall: "工具参数重复",
      wf_failureLoop: "重复失败预警",
      wf_matchedSuccess: "后续同参数成功",
      wf_limit: "达到上限",
      wf_warning: "预警",
      wf_critical: "接近上限",
      wf_handoff: "准备交接",
      wf_inspect: "检查进度",
      ui_first_chunk: '模型调用首块', ui_visible_text: '首段可见文本',
      ui_turn_first_chunk: '整轮首块', ui_samples: '样本',
      ui_first_chunk_hint: '模型调用首块：宿主 assistant-stream start → 已提交 stream 首块。不可与提供方 TTFT 比较。',
      ui_req_known_resp_unknown: '请求模型已知 / 响应模型未知',
      ui_request: '请求', ui_response: '响应', ui_no_start_evidence: '尚无启动证据',
      ui_ambiguous: '同一标记对应多个子会话——歧义，不建立连接',
      ui_unlinked: '未关联记录', ui_decision_cost: '路由决策成本',
      ui_pending: '待评价', ui_truncated: '已截断', ui_not_captured: '未采集',
      ui_zero_hits: '零命中', ui_recall_error: '召回错误', ui_calls: '相关调用',
      ui_child: '子会话', ui_verdict: '评价', ui_unknown: '未知',
      ui_recommendation: '推荐', ui_call: '调用',
      'ctx_title': '最近一次实时上下文估算',
      'ctx_reserve': '输出预留',
      'ctx_fallback': '仅预览。当前宿主无法安全地只裁剪选中的内容。',
      "trend_title": "工具错误趋势",
      "trend_matched": "匹配成功数 / 预警数",
      "trend_unmatched": "未匹配成功的预警",
      "trend_missing": "区间内缺少预警的成功记录",
      "trend_mean": "到匹配成功的平均耗时",
      "trend_hint": "统计区间内重复失败预警到同参数成功的耗时，无法确认重试意图。",
      "trend_partial": "预警分组已达上限，仅覆盖部分记录。",
      "trend_disabled": "预警跟踪已关闭，无法统计恢复耗时。",
      "ctx_reduction": "宿主替换减少的 Token",
      "ctx_pairs": "已计量的替换对数",
      "ctx_read_tokens": "回读 Token",
      "ctx_pages": "回读页次",
      "ctx_accounting_hint": "统计当前可见替换和本次会话实例的回读页次，仅为本地估算。",
      "ctx_incomplete": "仅覆盖部分替换记录",
      'ctx_input': '输入 / 预算',
      'ctx_savings': '预计节省 Token',
      'ctx_candidates': '候选结果',
      'ctx_count': '已裁剪结果',
      'ctx_observe': '观察',
      'ctx_shadow': '预览',
      'ctx_prune': '原生裁剪',
      'ctx_none': '未操作',
      'ctx_proposed': '已生成方案',
      'ctx_no-gain': '无收益',
      'ctx_unavailable': '不可用',
      'ctx_turn-unverified': '轮次未确认',
      'ctx_blocked': '已阻止重复执行',
      'ctx_pruned': '已裁剪',
      'ctx_unchanged': '无变化',
      'ctx_error': '失败',
      'ctx_partial': '部分预览',
      reliability: '可靠性', failed_attempts: '模型失败次数', aborted_attempts: '已取消的模型请求', unsettled_attempts: '无最终消息的模型请求', recovered_steps: '已恢复 / 受影响步骤', failed_tools: '错误 / 已结束工具调用', pending_tools: '缺少结束记录的工具', repeated_tool_errors: '重复工具错误',
      failure_groups: '同步失败组', grouped_failures: '组内失败次数', retries_observed: '已观察重试', retries_identified: '带 ID 的重试', retries_correlated: '已关联失败的重试', retries_unlinked: '未关联重试',
      failure_groups_hint: '仅按同一父/子会话树和 ≤50 ms 结束窗口分组；成因保持未知。',
      retry_unknown_outcomes: '结果未知的重试', retry_link_hint: '多次重试可以共用一个 ID。宿主未报告触发重试的失败请求或重试结果。步骤恢复单独统计。',
      overview: '概览', sessions: '会话', capture_status: '采集状态',
      refresh: '刷新', updated_at: '更新于 {time}',
      time: '时间', range_24h: '24 小时', range_7d: '7 天', range_30d: '30 天',
      range_365d: '365 天', model: '模型', all: '全部', clear_model_filter: '清除模型筛选 · {model}',
      all_sessions: '全部会话', current_session: '当前会话',
      session_format: '会话格式', auto: '自动',
      card_turns: '轮次', completed_turns: '已完成轮次', errors: '错误', aborted: '已中止',
      incomplete: '未完成', other_finals: '其他结束', error_rate: '错误率',
      card_latency: '延迟', turn: '轮次', model_call: '模型调用', p50: 'P50', p95: 'P95',
      overview_decision_cost: '路由决策成本（时间范围内的全部模型）',
      overview_error_rate: '错误率不包含已中止及未完成轮次。',
      overview_cost_coverage: '模型调用成本覆盖率',
      overview_token_usage: 'Token 用量',
      overview_usage_coverage: '每项总量只包含已报告该字段的调用；覆盖率可能不同。',
      card_tokens: 'Token 与成本', known_input: '已知输入', known_output: '已知输出',
      known_total: '已知总量', total_coverage: '覆盖率', unknown: '未知',
      cost: '成本', cost_unknown_some: '未知 {n} 次调用', cost_unknown_all: '全部 {n} 次调用均未知',
      tokens_n: '{n} tokens', tokens_estimate: '≈{n} tokens',
      input: '输入', output: '输出', cache_read: '缓存读取', cache_write: '缓存写入',
      reasoning: '推理', conflict_list: '冲突：{list}',
      hits_n: '命中 {n}', mode_unknown: '模式未知', fallback_unknown: '回退未知',
      degraded: '已降级', not_degraded: '未降级',
      recommendation: '推荐 {id}', policy: '策略 {id}', decision: '决策 {id}',
      no_observations: '此范围内没有观测记录。',
      open_this_session: '打开此会话', open_parent: '打开父会话',
      open_related_session: '打开相关会话', loading: '加载中…', load_failed: '加载失败',
      previous: '上一页', next: '下一页',
      session_activity: '会话活动', version_tag: 'v{version}', turn_n: '第 {n} 轮', step_n: '第 {n} 步',
      kind_model_call: '模型调用', kind_step: '步骤', kind_turn: '轮次', kind_error: '错误', kind_tool: '工具',
      kind_subagent: '子代理', child_sessions: '子会话',
      recent_plugin_activity: '最近的插件活动（会话范围）',
      shadow_suggestion: '影子建议', recall_hits: '召回命中 {n}',
      database: '数据库', connected: '已连接', connecting: '连接中',
      queued: '排队', dropped: '丢弃', invalid: '无效', unknown_count: '未知',
      duplicates: '重复', profile: '配置', host_sdk: '宿主 SDK',
      since_start: '启动时间', last_write: '最近写入', retained_days: '保留 {n} 天',
      showing_history: '显示 SQLite 历史',
      host_summary: '宿主摘要 · {mode} · {turns} 轮 / {steps} 步 · 模型 {modelMs} · 工具 {toolMs}',
      live: '实时', checkpoint: '检查点',
      history_coverage: '历史覆盖 · {since} — {through}',
      state_open: '进行中', state_incomplete: '未完成', state_not_captured: '未采集',
      state_completed: '已完成', state_error: '错误', state_aborted: '已中止',
      state_interrupted: '已中断', state_closed: '已关闭', state_unsettled: '无最终消息',
      state_blocked: '已阻塞', state_max_tokens: '达到 token 上限', state_forked: '已分叉',
      state_unknown: '未知',
      trace_tab: '调用链',
      trace_result: '结果',
      trace_status_all: '全部状态',
      trace_window: '时间范围',
      trace_window_24h: '24 小时',
      trace_window_7d: '7 天',
      trace_window_30d: '30 天',
      trace_window_all: '全部',
      trace_scope: '范围',
      trace_scope_all: '全部会话',
      trace_scope_current: '当前会话',
      trace_col_trace: 'Trace',
      trace_col_started: '开始时间',
      trace_col_duration: '时长',
      trace_col_spans: 'Span 数',
      trace_col_subagents: '子代理',
      trace_col_models: '模型',
      trace_col_coverage: '覆盖率',
      trace_col_verdict: '评审结论',
      trace_load_more: '加载更多',
      trace_showing: '已显示 {n} 条 trace',
      trace_no_more: '没有更多了',
      trace_empty: '暂无 trace 记录。发起一次对话后，这里会显示运行树。',
      trace_disabled_title: 'Workflow Trace 未启用',
      trace_disabled_body: 'trace 采集默认关闭（opt-in），不会记录任何 prompt、工具参数或记忆正文。',
      trace_disabled_enable: '在设置中启用 workflowTrace.enabled',
      trace_config_hint: '在 dsh-observability/cordis.patch.yml 中加入以下配置，然后重启宿主。',
      trace_copy_config: '复制配置',
      trace_copied: '已复制',
      trace_copy_failed: '复制失败',
      trace_not_found: '该 trace 已不存在。',
      trace_back: '返回列表',
      trace_run_title: '运行',
      trace_root_unknown: '未知会话',
      trace_id_label: 'Trace',
      trace_coverage_legend: '覆盖率',
      trace_cov_ok: '正常 ≥90%',
      trace_cov_warn: '降级 40–89%',
      trace_cov_fail: '不完整 <40%',
      trace_cov_hint: '缺失：{reasons}',
      trace_cov_hint_none: '全部 span 均已采集',
      trace_cov_reason: '{source}/{state}：{reason} ×{n}',
      trace_cov_reasons: '{n} 项原因',
      trace_model_unknown: '模型未知',
      trace_model_unknown_hint: '此 trace 中没有 model.call，执行模型未知；绝不按请求模型冒充。',
      trace_model_more: '另 {n} 个',
      trace_routing_chip_hint: '此 trace 含 routing.decision span',
      trace_mode_unknown: '模式未知',
      trace_mode: '模式 {mode}',
      trace_rel_just_now: '刚刚',
      trace_rel_min: '{n} 分钟前',
      trace_rel_hour: '{n} 小时前',
      trace_rel_day: '{n} 天前',
      trace_status_running: '运行中',
      trace_status_completed: '已完成',
      trace_status_failed: '失败',
      trace_status_cancelled: '已取消',
      trace_status_incomplete: '未完成',
      trace_status_unknown: '未知',
      trace_verdict_pass: '通过',
      trace_verdict_changes: '需修改',
      trace_verdict_not_reviewed: '未评审',
      trace_verdict_unknown: '未知',
      trace_verdict_unknown_title: '未知结论永不显示为通过',
      trace_view_tasks: '任务分组',
      trace_view_runtime: '运行时树',
      trace_detail_facts: '{time} 开始 · {duration} · {spans} 个 span · {subagents} 个子代理',
      trace_spans_truncated: '仅显示前 500 个 span（还有 {n} 个）',
      trace_no_spans: '此 trace 没有 span。',
      trace_group_routing: '决策',
      trace_group_exec: '子代理',
      trace_group_memory: '记忆',
      trace_group_review: '评审',
      trace_group_integration: '集成检查',
      trace_group_meta: '合成分组 · {n} 项',
      trace_group_more: '展开其余 {n} 项',
      trace_collapse: '收起',
      trace_low_chip: '{n} 个低级调用（{tools} 工具 · {models} 模型）· {duration}',
      trace_tokens_in_out: '输入 {i} / 输出 {o}',
      trace_hits: '命中 {n}',
      trace_reason: '原因 {code}',
      trace_revision: '版本 {rev}',
      trace_error_code: '错误 {code}',
      trace_blocking: '{blocking} 阻塞 / {advisory} 建议',
      trace_requested_model: '请求 {model}',
      trace_attempt: '第 {n} 次尝试',
      trace_subagents_facts: '{n} 个子代理',
      trace_toggle_children: '展开/收起',
      trace_expand: '展开',
      trace_drawer_span_id: 'span ID',
      trace_drawer_parent: '父 span',
      trace_drawer_agent: 'agent',
      trace_drawer_kind: '类型',
      trace_drawer_started: '开始时间',
      trace_drawer_duration: '时长',
      trace_drawer_attempt: '尝试次数',
      trace_drawer_task: '任务',
      trace_drawer_privacy: '属性已脱敏；prompt、工具参数与输出默认不落库。',
      trace_drawer_close: '关闭',
      trace_back_to_tree: '返回树视图',
      trace_view_events: '事件',
      trace_hide_events: '收起事件',
      trace_copy_span: '复制 span',
      trace_no_events: '此 span 没有原始事件。',
      trace_events_more: '仅加载了第一页事件。',
      trace_events_load_more: '加载更多事件',
      obs_header_title: '工作流追踪',
      obs_refresh_cost: '刷新费用',
      obs_header_subtitle: '查看运行、模型调用、记忆和评审证据。',
      obs_metric_completed: '已完成运行',
      obs_metric_median: '中位耗时',
      obs_metric_cost: '模型调用成本',
      obs_loaded_runs: '已加载 {n} 个符合当前筛选条件的运行',
      obs_loaded_elapsed: '已加载的 {n} 个运行报告了耗时',
      obs_cost_unpriced: '{n} 次调用无成本数据',
      obs_cost_meta: '全部会话 · {window} · 截至 {time}',
      obs_cost_estimated: '估算成本',
      obs_cost_reported: '提供方报告成本',
      obs_owner_required: '需要所有者访问权限',
      obs_stale_error: '刷新失败；显示过期数据',
      obs_cost_stale: '已过期',
      refreshing: '刷新中',
      auto_refresh_paused: '加载更多后自动刷新已暂停',
      obs_retry: '重试',
    }

    const pair = r => r?.model ? [r.provider,r.model].filter(Boolean).join(' / ') : '—'
    // Layout helpers the kit does not provide.
    const row = (...children) => h('div',
      {style:{display:'flex',gap:'12px',alignItems:'center',flexWrap:'wrap'}}, ...children)
    const card = (...children) => uiCard(h(React.Fragment,null,...children))
    const clock = value => {
      const d = new Date(value)
      return [d.getHours(),d.getMinutes(),d.getSeconds()].map(n => String(n).padStart(2,'0')).join(':')
    }

    const stateKeys = {open:'state_open',incomplete:'state_incomplete','not-captured':'state_not_captured',
      completed:'state_completed',error:'state_error',aborted:'state_aborted',interrupted:'state_interrupted',
      closed:'state_closed',unsettled:'state_unsettled',blocked:'state_blocked','max-tokens':'state_max_tokens',
      forked:'state_forked',unknown:'state_unknown'}
    const stateText = (status, t) => status == null ? '' : (stateKeys[status] ? t(stateKeys[status]) : status)
    const statusTone = status => status === 'error' ? 'fail'
      : status === 'aborted' || status === 'interrupted' ? 'warn'
      : status === 'completed' ? 'ok' : 'idle'

    function latencyTable(t, rows) {
      const head = {fontSize:'12px',fontWeight:600,color:UI.text2}
      return h('table',{style:{borderCollapse:'collapse',width:'100%',fontSize:'12px',tableLayout:'fixed'}},
        h('thead',{style:{borderBottom:'1px solid '+UI.border}},h('tr',null,
          h('th',{style:{...uiTableCell,textAlign:'left',...head}},''),
          h('th',{style:{...uiTableNum,...head}},t('p50')),
          h('th',{style:{...uiTableNum,...head}},t('p95')),
          h('th',{style:{...uiTableNum,...head}},t('ui_samples')))),
        h('tbody',null,rows.map(([label,stats]) => h('tr',{key:label,style:{borderTop:'1px solid '+UI.border}},
          h('td',{style:{...uiTableCell,textAlign:'left',whiteSpace:'normal',overflowWrap:'anywhere',padding:'8px 4px'}},label),
          h('td',{style:{...uiTableNum,whiteSpace:'normal',overflowWrap:'anywhere',padding:'8px 4px'}},uiFmtMs(stats?.p50)),
          h('td',{style:{...uiTableNum,whiteSpace:'normal',overflowWrap:'anywhere',padding:'8px 4px'}},uiFmtMs(stats?.p95)),
          h('td',{style:{...uiTableNum,whiteSpace:'normal',overflowWrap:'anywhere',padding:'8px 4px'}},uiFmtNum(stats?.samples))))))
    }
    function repeatMetric(data,t) {
      const r=data.reliability
      if (!data.toolsIncluded || r?.repeatedToolErrors == null) return null
      return uiMetric(t('repeated_tool_errors'),(r.repeatsPartial?'≥ ':'')+uiFmtNum(r.repeatedToolErrors))
    }

    function trendPanel(data,t) {
      const trend = data.toolTrend
      if (!data.toolsIncluded || !trend) return null
      return h('details',{style:{marginTop:'10px',overflowWrap:'anywhere'}},
        h('summary',{style:{cursor:'pointer'}},t('trend_title')),
        h('p',null,t('failed_tools')),
        trend.buckets.map(b=>h('div',{key:b.start,style:{display:'flex',gap:'8px',flexWrap:'wrap',alignItems:'center',marginBottom:'6px'}},
          h('span',{style:{flex:'1 1 150px'}},uiFmtDate(b.start)),
          h('span',{style:{width:'90px',height:'6px',background:UI.surface},'aria-hidden':true},
            h('span',{style:{display:'block',height:'100%',background:UI.fail,width:(b.ended ? b.errors*100/b.ended : 0)+'%'}})),
          h('span',null,b.errors+' / '+b.ended+' · '+(b.ended ? (b.errors*100/b.ended).toFixed(1)+'%' : '—')),
          b.errors > 0 && h('small',{style:{flexBasis:'100%',color:UI.text2}},
            Object.entries(b.causes).map(([cause,count])=>cause+' '+count).join(' · ')))),
        trend.tracking === false ? h('p',null,t('trend_disabled')) : h(React.Fragment,null,
        h('p',null,t('trend_hint')),
        trend.partial && h('p',{style:{color:UI.warn}},t('trend_partial')),
        row(uiMetric(t('trend_matched'),trend.matched+' / '+trend.warnings),
          uiMetric(t('trend_unmatched'),uiFmtNum(trend.unmatched)),
          uiMetric(t('trend_mean'),uiFmtMs(trend.meanMs))),
        trend.missingStart > 0 && h('p',null,t('trend_missing')+' · '+trend.missingStart),
        Object.entries(trend.causes).map(([cause,g])=>h('div',{key:cause},
          cause+' · '+t('trend_matched')+' '+g.matched+' / '+g.warnings+' · '+t('trend_mean')+' '+uiFmtMs(g.meanMs)))))
    }

    function overview(data, t) {
      const turns = data.turns ?? {}, tokens = data.tokens ?? {}
      const {tiers,unpriced} = obsCostTiers(data)
      const coverage = n => uiFmtNum(n)+' / '+uiFmtNum(data.attempts)
      const ratio = (n,d) => uiFmtNum(n)+' / '+uiFmtNum(d)
      const metricGrid = (...children) => h('div',{style:{display:'grid',
        gridTemplateColumns:'repeat(auto-fit,minmax(min(100%,140px),1fr))',gap:'14px 16px',minWidth:0}},...children.filter(Boolean))
      const decisionParts = Object.entries(data.decisionCost ?? {}).map(([key,amount]) => {
        const sep = key.lastIndexOf(' ')
        const currency = sep >= 0 ? key.slice(0,sep) : '', source = sep >= 0 ? key.slice(sep+1) : key
        return t('ui_decision_cost')+' · '+amount.toLocaleString(undefined,{maximumFractionDigits:8})+' '+currency+' · '+obsCostSourceLabel(source,t)
      })
      return h(React.Fragment,null,
        card(uiSectionTitle(t('obs_metric_cost')),
          tiers.length ? metricGrid(...tiers.map(tier=>uiMetric(
            obsCostSourceLabel(tier.source,t),obsFmtMoney(tier.amount)+' '+tier.currency)))
            : uiMetric(t('cost'),'—'),
          h('div',{style:{fontSize:'12px',color:UI.text2}},t('overview_cost_coverage')+' · '+coverage(data.costKnown),
            Number.isFinite(data.attempts) && Number.isFinite(data.costKnown) && unpriced>0
              ? ' · '+uiInterp(t('obs_cost_unpriced'),{n:uiFmtNum(unpriced)}) : ''),
          decisionParts.length ? h('details',null,
            h('summary',{style:{cursor:'pointer',fontSize:'13px'}},t('overview_decision_cost')),
            h('div',{style:{fontSize:'13px',overflowWrap:'anywhere'}},decisionParts.join(' · ')+' · '+t('ui_samples')+' '+uiFmtNum(data.decisionCostSamples))) : null),
        card(uiSectionTitle(t('overview_token_usage')),
          metricGrid(
            uiMetric(t('known_total'),data.totalKnown ? uiFmtNum(tokens.total) : '—',{hint:coverage(data.totalKnown)}),
            uiMetric(t('known_input'),data.inputKnown ? uiFmtNum(tokens.input) : '—',{hint:coverage(data.inputKnown)}),
            uiMetric(t('known_output'),data.outputKnown ? uiFmtNum(tokens.output) : '—',{hint:coverage(data.outputKnown)})),
          h('div',{style:{fontSize:'12px',color:UI.text2}},t('overview_usage_coverage'))),
        card(uiSectionTitle(t('card_turns')),
          metricGrid(
            uiMetric(t('completed_turns'),uiFmtNum(turns.completed)),
            uiMetric(t('errors'),uiFmtNum(turns.error)),
            uiMetric(t('aborted'),uiFmtNum(turns.aborted)),
            uiMetric(t('incomplete'),uiFmtNum(turns.incomplete)),
            uiMetric(t('other_finals'),uiFmtNum(turns.other)),
            uiMetric(t('error_rate'),data.errorRate == null ? '—' : (data.errorRate*100).toFixed(1)+'%',{hint:t('overview_error_rate')}))),
        data.reliability && card(uiSectionTitle(t('reliability')),
          metricGrid(uiMetric(t('failed_attempts'),uiFmtNum(data.reliability.failedAttempts)),
            uiMetric(t('aborted_attempts'),uiFmtNum(data.reliability.abortedAttempts)),
            uiMetric(t('unsettled_attempts'),uiFmtNum(data.reliability.unsettledAttempts)),
            uiMetric(t('failure_groups'),(data.reliability.failureGroupsPartial?'≥ ':'')+uiFmtNum(data.reliability.failureGroups)),
            uiMetric(t('grouped_failures'),uiFmtNum(data.reliability.groupedFailures)),
            data.retriesIncluded !== false && uiMetric(t('retries_observed'),uiFmtNum(data.reliability.retriesObserved)),
            data.retriesIncluded !== false && uiMetric(t('retries_identified'),uiFmtNum(data.reliability.retriesIdentified)),
            data.retriesIncluded !== false && uiMetric(t('retries_correlated'),uiFmtNum(data.reliability.retriesCorrelated)),
            data.retriesIncluded !== false && uiMetric(t('retries_unlinked'),uiFmtNum(data.reliability.retriesUnlinked)),
            data.retriesIncluded !== false && uiMetric(t('retry_unknown_outcomes'),uiFmtNum(data.reliability.retryOutcomes?.unknown)),
            uiMetric(t('recovered_steps'),ratio(data.reliability.recoveredSteps,data.reliability.affectedSteps)),
            data.toolsIncluded && uiMetric(t('failed_tools'),ratio(data.reliability.toolErrors,data.reliability.toolEnded)),
            repeatMetric(data,t),
            data.toolsIncluded && uiMetric(t('pending_tools'),uiFmtNum(data.reliability.toolOpen))),
          h('div',{style:{fontSize:'12px',color:UI.text2}},t('failure_groups_hint')),
          h('div',{style:{fontSize:'12px',color:UI.text2}},t('retry_link_hint')),
          trendPanel(data,t),
          ...[data.reliability.modelReasons,data.reliability.toolReasons].map((reasons,i)=>
            reasons && Object.keys(reasons).length ? h('div',{key:i,style:{overflowWrap:'anywhere'}},
              h('details',null,h('summary',{style:{cursor:'pointer',fontSize:'13px'}},t(i ? 'failed_tools' : 'failed_attempts')),
                h('div',{style:{display:'grid',gap:'6px',marginTop:'8px'}},
                  Object.entries(reasons).sort((a,b)=>b[1]-a[1]).map(([k,v])=>h('div',{key:k,style:{display:'flex',justifyContent:'space-between',gap:'12px',fontSize:'12px',color:UI.text2}},h('span',{translate:'no'},k),h('strong',{style:{color:UI.text}},uiFmtNum(v))))))) : null)),
        card(uiSectionTitle(t('card_latency')),
          latencyTable(t,[
            [t('turn'),{p50:data.turnP50,p95:data.turnP95,samples:data.turnSamples}],
            [t('model_call'),data.modelCalls],
            [t('ui_first_chunk'),data.firstChunk],
            [t('ui_visible_text'),data.visibleText],
            [t('ui_turn_first_chunk'),data.turnFirstChunk],
          ]),
          h('div',{style:{fontSize:'12px',color:UI.text2}},t('ui_first_chunk_hint'))))
    }
    function describe(r, t) {
      if (r.kind === 'model') {
        const parts = []
        parts.push(r.requested?.model ? t('ui_request')+' '+pair(r.requested) : t('ui_request')+' '+t('ui_unknown'))
        if (r.reported?.model) parts.push(t('ui_response')+' '+pair(r.reported))
        else if (r.requested?.model) parts.push(t('ui_req_known_resp_unknown'))
        else parts.push(t('ui_response')+' '+t('ui_unknown'))
        parts.push(t('ui_first_chunk')+' '+uiFmtMs(r.firstChunkMs))
        if (Number.isFinite(r.firstVisibleTextMs)) parts.push(t('ui_visible_text')+' '+uiFmtMs(r.firstVisibleTextMs))
        parts.push(uiInterp(t('tokens_n'),{n:uiFmtNum(r.usage?.totalTokens)}))
        if (r.usage) parts.push(t('input')+' '+uiFmtNum(r.usage.inputTokens), t('output')+' '+uiFmtNum(r.usage.outputTokens),
          t('cache_read')+' '+uiFmtNum(r.usage.cacheReadTokens), t('cache_write')+' '+uiFmtNum(r.usage.cacheWriteTokens),
          t('reasoning')+' '+uiFmtNum(r.usage.reasoningTokens))
        if (r.usage?.conflict?.length) parts.push(uiInterp(t('conflict_list'),{list:r.usage.conflict.join(', ')}))
        if (r.cost) parts.push(r.cost.amount+' '+r.cost.currency+' · '+r.cost.source)
        if (r.failure) parts.push(r.failure.code)
        return parts.join(' · ')
      }
      if (r.tool === 'memory_search') {
        if (r.status === 'error') return t('ui_recall_error')+' · '+(r.failure?.code ?? t('kind_error'))
        if (!Number.isFinite(r.hits)) return t('ui_not_captured')
        const parts = [uiInterp(t('hits_n'),{n:uiFmtNum(r.hits)}), r.mode ?? t('mode_unknown'),
          r.fallback == null ? t('fallback_unknown') : r.fallback ? t('degraded') : t('not_degraded')]
        if (r.hits === 0) parts.push(t('ui_zero_hits'))
        if (r.truncated) parts.push(t('ui_truncated'))
        if (Number.isFinite(r.estimatedTokens)) parts.push(uiInterp(t('tokens_estimate'),{n:uiFmtNum(r.estimatedTokens)}))
        return parts.join(' · ')
      }
      if (r.tool === 'select_subagent_model' || r.kind === 'delegation') {
        const parts = [t('ui_recommendation')+' '+pair(r.recommended ?? r.related?.recommended),
          t('ui_request')+' '+pair(r.requested)]
        if (r.recommendation) parts.push(uiInterp(t('recommendation'),{id:uiShortId(r.recommendation)}))
        if (r.policy) parts.push(uiInterp(t('policy'),{id:uiShortId(r.policy)}))
        if (r.decisionEvent) parts.push(uiInterp(t('decision'),{id:uiShortId(r.decisionEvent)}))
        if (r.decisionCost) parts.push(t('ui_decision_cost')+' '+r.decisionCost.amount+' '+r.decisionCost.currency)
        if (r.kind === 'tool') parts.push(t('ui_verdict')+' '+t('ui_pending'))
        if (r.kind === 'tool' && r.recommendation && !r.related && !r.expansions?.length) parts.push(t('ui_no_start_evidence'))
        return parts.join(' · ')
      }
      if (r.kind === 'error') return [r.source,r.provider,r.failure?.code,r.failure?.httpStatus].filter(Boolean).join(' · ')
      return ''
    }
    function expansionCalls(call, titles, t) {
      const kind = {model: t('kind_model_call'), tool: t('kind_tool'), error: t('kind_error')}[call.kind] ?? call.kind
      return h('div',{key:call.kind+':'+call.id,style:{fontSize:'12px',paddingLeft:'10px'}},
        uiFmtDate(call.time)+' · '+kind+(call.turn != null ? ' · '+uiInterp(t('turn_n'),{n:call.turn}) : '')+
        (call.step != null ? ' · '+uiInterp(t('step_n'),{n:call.step}) : '')+
        (call.call ? ' · '+t('ui_call')+' '+call.call : '')+
        (call.recommendation ? ' · '+t('ui_recommendation')+' '+uiShortId(call.recommendation) : '')+
        ' · '+stateText(call.status,t)+
        ' · '+uiFmtMs(call.durationMs)+' · '+describe(call,t))
    }
    function workflowPanel(report,open,t) {
      const { agents,total,truncated } = report
      const metric = (key,n) => t(key)+' '+uiFmtNum(n)
      const labels = a => a.signals.map(s => t('wf_'+s.key)+' · '+t(s.level === 'partial' ? 'wf_coverage' : 'wf_'+s.level)).join(' / ')
      function summary(a) {
        const costs = Object.entries(a.costs).map(([key,value]) => key+' '+Number(value.toFixed(6))).join(' · ')
        return h('div',{style:{lineHeight:1.65,overflowWrap:'anywhere'}},
          h('div',null,[metric('wf_tokens',a.tokens),metric('wf_calls',a.calls),metric('wf_completed',a.completed),
            metric('wf_tools',a.tools),metric('wf_retries',a.legacyCalls && !a.retries ? null : a.retries),uiFmtMs(a.durationMs)].join(' · ')),
          h('div',{style:{color:UI.text2}},[metric('wf_input',a.input),metric('wf_output',a.output),
            metric('wf_read',a.cacheRead),metric('wf_write',a.cacheWrite),metric('wf_missing',a.missingUsage)].join(' · ')),
          h('div',null,costs && costs+' · ',metric('wf_unpriced',a.unpriced)),
          a.context != null && h('div',null,metric('wf_context',a.context)+' · '+metric('wf_peak',a.peakContext)),
          (a.failureWarnings > 0 || a.matchedSuccesses > 0) && h('div',null,
            metric('wf_failureLoop',a.failureWarnings)+' · '+metric('wf_matchedSuccess',a.matchedSuccesses)),
          a.peakRepeat >= 3 && h('div',null,metric('wf_repeatedCall',a.peakRepeat)),
          a.signals.length > 0 && h('strong',null,labels(a)))
      }
      return h('section',{style:{padding:'12px',border:'1px solid '+UI.border,borderRadius:'8px',minWidth:0}},
        h('strong',null,t('wf_title')),
        h('div',{style:{color:UI.text2,fontSize:'12px'}},t('wf_scope')),
        truncated && h('strong',null,t('wf_partial')),
        total.legacyCalls > 0 && h('div',null,t('wf_legacy')),
        summary(total),
        h('div',null,[metric('wf_decisions',total.decisions),metric('wf_recommended',total.recommended),
          metric('wf_dispatches',total.dispatches),metric('wf_messages',total.messages),
          metric('wf_children',agents.length-1),metric('wf_active',total.activeChildren),metric('wf_peakAgents',total.peakChildren)].join(' · ')),
        agents.map((a,i) => h('details',{key:a.sid,style:{marginTop:'8px',overflowWrap:'anywhere'}},
          h('summary',{style:{cursor:'pointer'}},i ? t('wf_child')+' '+i : t('wf_lead'),' · ',
            h('span',{translate:'no'},a.models.join(', ') || '—'),' · ',stateText(a.status,t),' · ',
            metric('wf_tokens',a.tokens),a.signals.length ? ' · '+labels(a) : ''),
          summary(a),i > 0 && uiBtn(t('open_this_session'),()=>open(a.sid,null)))))
    }
    function contextPanel(value,t) {
      if (!value) return h('small',null,t('ctx_title')+' · '+t('unknown'))
      const { measuredAt, tokens, budget, mode, action, pruned, preview } = value
      return card(uiSectionTitle(t('ctx_title')),
        h('small',null,[uiFmtDate(measuredAt),t('ctx_'+mode),t('ctx_'+action)].join(' · ')),
        value.previewOnly && h('small',{style:{color:UI.warn}},t('ctx_fallback')),
        row(uiMetric(t('ctx_input'),uiFmtNum(tokens)+' / '+uiFmtNum(budget)),
          value.reserve != null && uiMetric(t('ctx_reserve'),uiFmtNum(value.reserve)),
          preview && uiMetric(t('ctx_candidates'),uiFmtNum(preview.candidates)),
          preview && uiMetric(t('ctx_savings'),uiFmtNum(preview.savings)),
          mode === 'prune' && action === 'pruned' && uiMetric(t('ctx_count'),uiFmtNum(pruned))),
        preview?.partial && h('small',null,t('ctx_partial')),
        value.accounting && h('div',null,
          row(uiMetric(t('ctx_reduction'),uiFmtNum(value.accounting.reductionTokens)),
            uiMetric(t('ctx_pairs'),uiFmtNum(value.accounting.pairs)),
            uiMetric(t('ctx_read_tokens'),uiFmtNum(value.accounting.readTokens)),
            uiMetric(t('ctx_pages'),uiFmtNum(value.accounting.pages))),
          h('small',null,t('ctx_accounting_hint')),
          value.accounting.partial && h('small',{style:{display:'block',color:UI.warn}},t('ctx_incomplete'))))
    }
    function timeline(data, open, t) {
      if (!data.rows.length) return uiEmpty(t('no_observations'))
      const groups = new Map()
      for (const r of data.rows) {
        const key = JSON.stringify([r.sid,r.version,r.turn])
        if (!groups.has(key)) groups.set(key,[])
        groups.get(key).push(r)
      }
      return [...groups.entries()].map(([key,rows]) => {
        const r = rows[0], turn = rows.find(e => e.kind === 'turn')
        const sidTitle = data.sessionTitles?.[r.sid]
        rows.sort((a,b) => a.time-b.time)
        const summary = h('summary',{style:{cursor:'pointer'},title:r.sid},
          h('div',null,
            h('span',{style:{fontWeight: sidTitle ? 600 : 400}}, sidTitle ?? r.sid),
            (r.version ? ' · '+uiInterp(t('version_tag'),{version:r.version}) : '')+' · '+
              (r.turn == null ? t('session_activity') : uiInterp(t('turn_n'),{n:r.turn}))),
          h('div',{style:{display:'flex',gap:'8px',alignItems:'center',flexWrap:'wrap',fontSize:'12px',color:UI.text2}},
            turn ? uiStatusBadge(statusTone(turn.status),stateText(turn.status,t)) : null,
            turn ? h('span',null,uiFmtMs(turn.durationMs)) : null,
            uiBtn(t('open_this_session'), () => open(r.sid,null)),
            r.parent && uiBtn(t('open_parent'), () => open(r.parent,null))))
        const items = rows.map(item => {
          const title = item.tool ?? ({model:t('kind_model_call'),step:t('kind_step'),turn:t('kind_turn'),
            error:t('kind_error'),delegation:t('kind_subagent')}[item.kind] ?? item.kind)
          return h('div',{key:item.kind+':'+item.id,style:{borderBottom:'1px solid '+UI.border,padding:'8px 0'}},
            h('small',null,uiFmtDate(item.time)+' · '+(item.step == null ? t('kind_turn') : uiInterp(t('step_n'),{n:item.step}))),
            h('div',{style:{display:'flex',gap:'6px',alignItems:'center',flexWrap:'wrap'}},
              h('strong',null,title),
              item.status ? h('span',null,'·') : null,
              item.status ? uiStatusDot(statusTone(item.status)) : null,
              item.status ? h('span',null,stateText(item.status,t)) : null,
              Number.isFinite(item.durationMs) ? h('span',null,'· '+uiFmtMs(item.durationMs)) : null),
            h('small',null,describe(item,t)),
            item.related && uiBtn(t('open_related_session'), () => open(item.related.sid,item.related.version)),
            item.ambiguous && h('div',{style:{fontSize:'12px',color:UI.text2}},t('ui_ambiguous')),
            item.expansions?.length
              ? h('div',{style:{marginTop:'4px'}},
                  h('small',null,t('ui_calls')),
                  ...item.expansions.map(e => h('div',{key:e.sid+e.version,style:{marginTop:'4px'}},
                    h('div',null,
                      uiBtn(data.sessionTitles?.[e.sid] ?? uiShortId(e.sid),() => open(e.sid,e.version)),
                      ' · '+t('ui_child')+(e.ambiguous ? ' · '+t('ui_ambiguous') : '')),
                    ...e.calls.map(call => expansionCalls(call,data.sessionTitles,t)))))
              : (item.recommendation && !item.related ? h('small',null,t('ui_no_start_evidence')) : null))
        })
        return h('details',{key,style:{borderBottom:'1px solid '+UI.border,padding:'8px 0'}},summary,...items)
      })
    }
    async function get(path,signal) {
      const res = await fetch(path,{signal,credentials:'same-origin'})
      if (!res.ok) throw Error('HTTP '+res.status)
      return res.json()
    }

    // ---- workflow trace UI (Traces tab: list P3 + detail tree/drawer P5) ----
    // Trace icons use 14px currentColor
    // line icons (viewBox 24, stroke 1.8, round caps/joins); read API shapes
    // follow docs/trace-contract.md §8. No icon font, no new dependencies.
    const traceSpanOrder = (a,b) => (a.startedMs ?? 0)-(b.startedMs ?? 0) ||
      String(a.spanId).localeCompare(String(b.spanId))
    const traceAttrValue = value => {
      if (value == null) return '—'
      if (typeof value === 'string') return value
      if (typeof value === 'number' || typeof value === 'boolean') return String(value)
      try { return JSON.stringify(value) } catch { return String(value) }
    }
    const traceChipBtnStyle = {
      display:'inline-flex', alignItems:'center', gap:'4px', padding:'2px 8px',
      borderRadius:'10px', border:'1px dashed '+UI.borderStrong, background:'transparent',
      color:UI.text2, fontSize:'12px', fontFamily:UI_MONO, cursor:'pointer',
      minHeight:'36px', lineHeight:1.35,
    }
    const traceIconDefs = {
      'agent.run': [
        ['circle',{cx:'12',cy:'7.5',r:'3.2'}],
        ['path',{d:'M5.5 19.5c.8-3.8 3.4-6 6.5-6s5.7 2.2 6.5 6'}],
      ],
      'subagent.run': [
        ['circle',{cx:'6',cy:'6',r:'2.2'}],
        ['circle',{cx:'6',cy:'18',r:'2.2'}],
        ['circle',{cx:'17.5',cy:'12',r:'2.2'}],
        ['path',{d:'M7.8 7 15.5 11M7.8 17 15.5 13'}],
      ],
      'model.call': [
        ['rect',{x:'7',y:'7',width:'10',height:'10',rx:'2'}],
        ['path',{d:'M10 3v3M14 3v3M10 18v3M14 18v3M3 10h3M3 14h3M18 10h3M18 14h3'}],
        ['circle',{cx:'12',cy:'12',r:'1.4',fill:'currentColor',stroke:'none'}],
      ],
      'tool.call': [
        ['path',{d:'M14.7 6.3a4.2 4.2 0 0 0-5.6 5L4 16.4V20h3.6l5.1-5.1a4.2 4.2 0 0 0 5-5.6l-2.6 2.6-2.1-2.1 2.7-2.5z'}],
      ],
      'routing.decision': [
        ['path',{d:'M12 21v-7'}],
        ['path',{d:'M12 14 6 8.5M12 14l6-5.5'}],
        ['path',{d:'M4 4.5 6 8.5l4-.5M20 4.5 18 8.5l-4-.5'}],
      ],
      'memory.recall': [
        ['circle',{cx:'10.5',cy:'10.5',r:'5.5'}],
        ['path',{d:'M14.8 14.8 20 20'}],
        ['path',{d:'M8 10.5h5M10.5 8v5'}],
      ],
      'memory.save': [
        ['ellipse',{cx:'12',cy:'5.5',rx:'7',ry:'2.5'}],
        ['path',{d:'M5 5.5V12c0 1.4 3.1 2.5 7 2.5s7-1.1 7-2.5V5.5'}],
        ['path',{d:'M5 12v6.5c0 1.4 3.1 2.5 7 2.5 1.5 0 2.9-.2 4-.5'}],
        ['path',{d:'M17.5 16v5M15 18.5h5'}],
      ],
      'review.result': [
        ['rect',{x:'6',y:'4.5',width:'12',height:'16',rx:'2'}],
        ['path',{d:'M9.5 4.5v-1h5v1'}],
        ['path',{d:'m9.3 13.5 2 2 3.6-4.2'}],
      ],
      'integration.check': [
        ['path',{d:'M10 14.5a4 4 0 0 0 5.7 0l2.8-2.8a4 4 0 1 0-5.7-5.7L11.5 7.3'}],
        ['path',{d:'M14 9.5a4 4 0 0 0-5.7 0l-2.8 2.8a4 4 0 1 0 5.7 5.7l1.3-1.3'}],
      ],
      trace: [
        ['path',{d:'M6 3v18'}],
        ['path',{d:'M6 8h5M6 14h9'}],
        ['circle',{cx:'13.5',cy:'8',r:'2'}],
        ['circle',{cx:'17.5',cy:'14',r:'2'}],
        ['circle',{cx:'6',cy:'20',r:'1.6',fill:'currentColor',stroke:'none'}],
      ],
    }
    const traceIconColor = kind => ({
      'agent.run':UI.text2, 'subagent.run':UI.accent, 'model.call':UI.accent,
      'tool.call':UI.text2, 'routing.decision':UI.warn, 'memory.recall':UI.text2,
      'memory.save':UI.text2, 'review.result':UI.warn, 'integration.check':UI.ok,
    })[kind] ?? UI.text2
    function traceIcon(kind, opts) {
      const o = opts || {}
      const size = o.size ?? 14
      const def = traceIconDefs[kind] ?? traceIconDefs.trace
      return h('svg', {
        viewBox:'0 0 24 24', width:size, height:size, fill:'none', stroke:'currentColor',
        strokeWidth:1.8, strokeLinecap:'round', strokeLinejoin:'round',
        'aria-hidden':true, focusable:'false',
        style:{flex:'none', color:o.color ?? traceIconColor(kind), verticalAlign:'-2.5px'},
      }, ...def.map((pair,i) => h(pair[0],{key:i,...pair[1]})))
    }
    // U7 responsive: the trace detail switches between a single content column
    // (narrow container) and a content + 300px inspector two-column layout (wide
    // container) via CSS container queries, NOT window.innerWidth. This breakpoint
    // (672px) guarantees the tree column keeps >= 360px when the 300px inspector
    // is shown. Shared with the @container rule below and the pure
    // obsTraceGridColumns helper so the layout can be regression-tested at
    // 360/768/900/1120.
    const OBS_TRACE_INSPECTOR_BREAKPOINT = 672
    const traceCss = [
      '@keyframes obsTracePulse{0%,100%{opacity:1}50%{opacity:.3}}',
      '@keyframes obsTraceRowIn{from{opacity:0;transform:translateY(-2px)}to{opacity:1;transform:none}}',
      '@keyframes obsTraceDrawerIn{from{opacity:0;transform:translateX(10px)}to{opacity:1;transform:none}}',
      '.obsTraceRow{transition:background 120ms linear;animation:obsTraceRowIn 120ms ease-out}',
      '.obsTraceRow:hover{background:var(--dsw-alias-bg-layer-1,rgba(128,128,128,.06))}',
      '.obsTraceRow.obsTraceSelected{background:var(--dsw-alias-bg-layer-1,rgba(128,128,128,.1))}',
      '.obsTraceRow.obsTraceGlow{box-shadow:inset 0 0 0 1px var(--dsw-alias-brand-primary,#3e63dd)}',
      '.obsTraceGroup{border:1px dashed var(--dsw-alias-border-l2,rgba(128,128,128,.4));border-radius:8px;padding:6px 8px;margin:4px 0 4px 17px;animation:obsTraceRowIn 120ms ease-out}',
      '@media (prefers-reduced-motion: reduce){.obsTraceRow,.obsTraceGroup,.obsTraceDrawer{animation:none!important}}',
      '.obsTraceDetail{container-type:inline-size;min-width:0}',
      '.obsTraceDetailGrid{display:grid;grid-template-columns:minmax(0,1fr);gap:12px;align-items:start;min-width:0}',
      '.obsTraceDrawer{width:100%;max-width:300px;box-sizing:border-box}',
      '@container (min-width:'+OBS_TRACE_INSPECTOR_BREAKPOINT+'px){.obsTraceDetailGrid.obsTraceDetailHasInspector{grid-template-columns:minmax(0,1fr) 300px}}',
    ].join('')
    const TraceStyles = () => h('style',null,traceCss)

    // ---- trace formatting / status / verdict / coverage ----
    function traceFmtMs(ms) {
      if (!Number.isFinite(ms) || ms < 0) return '—'
      if (ms < 1000) return Math.round(ms)+' ms'
      if (ms < 60000) return (ms/1000).toFixed(ms < 10000 ? 1 : 0)+' s'
      const total = Math.round(ms/1000), m = Math.floor(total/60), s = total%60
      if (m < 60) return m+'m '+String(s).padStart(2,'0')+'s'
      return Math.floor(m/60)+'h '+String(m%60).padStart(2,'0')+'m'
    }
    function traceDuration(trace) {
      if (!trace) return null
      if (Number.isFinite(trace.durationMs)) return trace.durationMs
      if (!Number.isFinite(trace.startedMs)) return null
      if (Number.isFinite(trace.endedMs)) return Math.max(0,trace.endedMs-trace.startedMs)
      if (trace.status === 'running') return Math.max(0,Date.now()-trace.startedMs)
      return null
    }
    // ---- Phase 1 runs-first metrics (pure, exported on the factory for tests) ----
    function obsHttpStatus(err) {
      const m = /^HTTP (\d{3})$/.exec((err && err.message) || '')
      return m ? Number(m[1]) : 0
    }
    function obsOwnerRequired(err) {
      const code = obsHttpStatus(err)
      return code === 401 || code === 403
    }
    function obsHidden() {
      return typeof document !== 'undefined' && document.hidden === true
    }
    function obsWindowMs(windowKey) {
      return { '24h':86400000, '7d':604800000, '30d':2592000000 }[windowKey] ?? null
    }
    // The model-call cost overview request is scoped ONLY by the selected time
    // window. Run status, run cursor, selection, scope and list reloads never
    // reach this query, so they can neither change nor zero the cost range.
    function obsCostQuery(windowKey, now = Date.now()) {
      const q = new URLSearchParams()
      const ms = obsWindowMs(windowKey)
      q.set('from', String(ms == null ? 0 : now - ms))
      q.set('to', String(now))
      return q.toString()
    }
    // Loaded-run completion count and median elapsed are scoped to the loaded
    // page only (list.traces) and to the finite-duration sample; never to the
    // full-window aggregate and never treating a missing duration as zero.
    // A running run has no FINAL duration yet (durationMs is null), so its live
    // elapsed is excluded from the median — the aggregate is over ended runs.
    function obsLoadedRunStats(traces) {
      const list = Array.isArray(traces) ? traces : []
      let completed = 0
      const durations = []
      for (const trace of list) {
        if (trace && trace.status === 'completed') completed++
        if (trace && Number.isFinite(trace.durationMs)) durations.push(trace.durationMs)
      }
      durations.sort((a,b) => a-b)
      const n = durations.length
      const medianMs = n ? (n % 2 ? durations[(n-1)/2] : (durations[n/2-1]+durations[n/2])/2) : null
      return { completed, total:list.length, medianMs, finiteCount:n }
    }
    function obsFmtMoney(n) {
      if (!Number.isFinite(n)) return '—'
      let s = String(Math.round(n * 1e8) / 1e8)
      if (s.includes('.')) { s = s.replace(/0+$/,'').replace(/\.$/,'') }
      return s
    }
    function obsCostSourceLabel(source, t) {
      if (source === 'estimate') return t('obs_cost_estimated')
      if (source === 'provider') return t('obs_cost_reported')
      return (typeof source === 'string' && source) ? source : t('ui_unknown')
    }
    // Split "USD estimate" on the FIRST space: currency is the first token
    // (always /^[A-Z]{3}$/), source is the remainder and may itself contain
    // spaces without bleeding into the currency. Missing/unknown amounts are
    // dropped (never coerced to zero); a known zero stays zero. unpriced =
    // attempts - costKnown.
    function obsCostTiers(overview) {
      const costs = (overview && overview.costs && typeof overview.costs === 'object') ? overview.costs : {}
      const tiers = []
      for (const key of Object.keys(costs)) {
        const amount = costs[key]
        if (!Number.isFinite(amount)) continue
        const at = key.indexOf(' ')
        const currency = at > 0 ? key.slice(0,at) : key
        const source = at > 0 ? key.slice(at+1) : ''
        tiers.push({ currency, source, amount })
      }
      const attempts = Number.isFinite(overview?.attempts) ? overview.attempts : 0
      const costKnown = Number.isFinite(overview?.costKnown) ? overview.costKnown : 0
      return { tiers, unpriced:Math.max(0, attempts-costKnown), attempts, costKnown }
    }
    function obsSpansMore(spanCount, spansLength) {
      return Math.max(0, (Number.isFinite(spanCount) ? spanCount : 0) - (Number.isFinite(spansLength) ? spansLength : 0))
    }
    // Append a page-2 page to the run list ONLY when the list still matches the
    // pagination request that produced it (req.key = filter identity, req.cursor
    // = page start). A late/stale response — the filter or cursor changed since
    // the request fired — returns null so the caller drops it, keeping an old
    // filter's page from polluting a new filter's list. Pure; exported for tests.
    function obsAppendRunPage(list, req, page) {
      const key = req && req.key
      const cursor = req && req.cursor
      if (!list || list.key !== key || list.cursor !== cursor) return null
      const traces = Array.isArray(page && page.traces) ? page.traces : []
      return {
        ...list,
        traces: [...(list.traces ?? []), ...traces],
        more: !!(page && page.more),
        cursor: (page && typeof page.nextCursor === 'string') ? page.nextCursor : null,
      }
    }
    // Pure reducer for the run-list failure path (U2). It separates FILTER identity
    // (what the user asked for) from REFRESH generation (revision/localRevision):
    // a FAILED NEW filter drops the old rows/cursor/more/metrics so stale data is
    // never relabeled as if it matched the new filter; a same-filter refresh
    // failure keeps the stale rows (the caller labels them clearly). Owner denial
    // and feature-disabled always clear — nothing survives a 401/403 or a 404.
    function obsTraceListError(prev, patch) {
      const { key, filter, error, owner = false, disabled = false } = patch || {}
      const empty = { key, filter, traces: [], more: false, cursor: null, disabled: false, error: null }
      if (owner) return { ...empty, error }
      if (disabled) return { ...empty, disabled: true }
      if (prev && prev.filter === filter) return { ...prev, key, error }
      return { ...empty, error }
    }
    // U7 responsive (pure, exported for tests): the trace-detail grid uses a single
    // content column when narrow or when no span inspector is open, and a content
    // + 300px inspector two-column layout at/above the container-query breakpoint.
    // Mirrors the @container rule in traceCss; the CSS engine applies it in the
    // browser, while this helper makes the breakpoint regression-testable at the
    // four reference container widths without a layout engine.
    function obsTraceGridColumns(containerWidth, hasInspector = true) {
      if (!hasInspector || !Number.isFinite(containerWidth)) return 'minmax(0,1fr)'
      return containerWidth >= OBS_TRACE_INSPECTOR_BREAKPOINT ? 'minmax(0,1fr) 300px' : 'minmax(0,1fr)'
    }
    function traceSpanDuration(span) {
      if (!span) return null
      if (Number.isFinite(span.durationMs)) return span.durationMs
      if (Number.isFinite(span.startedMs) && Number.isFinite(span.endedMs)) return Math.max(0,span.endedMs-span.startedMs)
      if (Number.isFinite(span.startedMs) && span.status === 'running') return Math.max(0,Date.now()-span.startedMs)
      return null
    }
    function traceStamp(ms) {
      if (!Number.isFinite(ms)) return '—'
      return uiFmtDate(new Date(ms).toISOString())+'.'+String(Math.floor(ms%1000)).padStart(3,'0')
    }
    function traceClock(ms) {
      if (!Number.isFinite(ms)) return '—'
      return uiFmtTime(new Date(ms).toISOString())
    }
    function traceRel(ms, t) {
      if (!Number.isFinite(ms)) return '—'
      return uiFmtRelative(new Date(ms).toISOString(),
        {justNow:t('trace_rel_just_now'),min:t('trace_rel_min'),hour:t('trace_rel_hour'),day:t('trace_rel_day')})
    }
    function traceStatusTone(status) {
      return status === 'completed' ? 'ok' : status === 'failed' ? 'fail'
        : status === 'incomplete' ? 'warn' : 'idle'
    }
    function traceStatusLabel(status, t) {
      const key = {running:'trace_status_running',completed:'trace_status_completed',failed:'trace_status_failed',
        cancelled:'trace_status_cancelled',incomplete:'trace_status_incomplete'}[status]
      return key ? t(key) : t('trace_status_unknown')
    }
    function traceStatusDot(status) {
      if (status === 'running') return h('span',{'aria-hidden':true,
        style:{display:'inline-block',width:'8px',height:'8px',borderRadius:'50%',flex:'none',
          background:UI.accent,animation:'obsTracePulse 1.6s ease-in-out infinite'}})
      return uiStatusDot(traceStatusTone(status))
    }
    function traceStatusBadge(status, t) {
      return h('span',{style:{display:'inline-flex',alignItems:'center',gap:'6px',whiteSpace:'nowrap'}},
        traceStatusDot(status), h('span',{style:{fontSize:'12px'}},traceStatusLabel(status,t)))
    }
    function traceVerdictBadge(verdict, t) {
      const v = verdict === 'pass' ? 'pass' : verdict === 'changes_requested' ? 'changes'
        : verdict === 'unknown' ? 'unknown' : 'not_reviewed'
      const color = UI.text
      const label = v === 'pass' ? t('trace_verdict_pass') : v === 'changes' ? t('trace_verdict_changes')
        : v === 'unknown' ? t('trace_verdict_unknown') : t('trace_verdict_not_reviewed')
      const mark = v === 'pass' ? '✓' : v === 'changes' ? '⚠' : '？'
      // "unknown is never a pass" only describes the un-reviewed states; it must
      // not ride on the changes_requested badge, whose verdict is explicit.
      const unreviewed = v === 'unknown' || v === 'not_reviewed'
      return h('span',{title:unreviewed ? t('trace_verdict_unknown_title') : undefined,
        style:{display:'inline-flex',alignItems:'center',gap:'5px',padding:'1px 8px',borderRadius:'10px',
          fontSize:'12px',color,maxWidth:'100%',overflowWrap:'anywhere',
          border:'1px solid '+(v === 'pass' ? UI.ok : v === 'changes' ? UI.warn : UI.borderStrong)}},
        mark+' '+label)
    }
    // coverage_json is a reason→count map. Ratio = 1 - penalty/max(spanCount,penalty)
    // so a 92% bar is green, 40–89% warn, <40% fail (design §3 thresholds).
    function traceCoverage(trace) {
      const raw = trace && trace.coverage && typeof trace.coverage === 'object' && !Array.isArray(trace.coverage)
        ? trace.coverage : {}
      const reasons = Object.entries(raw)
        .filter(([,v]) => Number.isFinite(v) && v > 0)
        .map(([k,v]) => {
          const parts = String(k).split('|')
          return {source:parts[0] ?? '',state:parts[1] ?? '',reason:parts[2] ?? '',count:v}
        })
      const penalty = reasons.reduce((sum,r) => sum+r.count, 0)
      const total = Math.max(Number.isFinite(trace?.spanCount) ? trace.spanCount : 0, penalty)
      const ratio = total > 0 ? Math.min(1,Math.max(0,(total-penalty)/total)) : 1
      const tone = ratio >= 0.9 ? 'ok' : ratio >= 0.4 ? 'warn' : 'fail'
      return {ratio,tone,reasons}
    }
    function traceCoverageBar(trace, t) {
      const cov = traceCoverage(trace)
      const pct = Math.round(cov.ratio*100)
      const color = cov.tone === 'ok' ? UI.ok : cov.tone === 'warn' ? UI.warn : UI.fail
      const reasons = cov.reasons.map(r => uiInterp(t('trace_cov_reason'),
        {source:r.source,state:r.state,reason:r.reason,n:uiFmtNum(r.count)}))
      const title = cov.reasons.length ? uiInterp(t('trace_cov_hint'),{reasons:reasons.join('; ')})
        : t('trace_cov_hint_none')
      return h('span',{title,style:{display:'inline-flex',alignItems:'center',gap:'6px',whiteSpace:'nowrap'}},
        h('span',{'aria-hidden':true,style:{display:'inline-block',width:'64px',height:'5px',
          borderRadius:'3px',background:UI.surface,border:'1px solid '+UI.border,
          overflow:'hidden',verticalAlign:'middle'}},
          h('i',{style:{display:'block',height:'100%',width:pct+'%',background:color}})),
        h('span',{style:{fontVariantNumeric:'tabular-nums'}},pct+'%'),
        cov.reasons.length ? h('span',{style:{color:UI.text2,fontSize:'12px'}},
          uiInterp(t('trace_cov_reasons'),{n:uiFmtNum(cov.reasons.length)})) : null)
    }
    function traceModelList(trace, facts) {
      if (Array.isArray(trace?.models)) {
        const out = []
        for (const m of trace.models) {
          if (typeof m === 'string' && m) out.push({model:m,count:1})
          else if (m && typeof m === 'object' && typeof m.model === 'string' && m.model)
            out.push({model:m.model,count:Number.isFinite(m.count) ? m.count : 1})
        }
        if (out.length) return out
      }
      return facts && Array.isArray(facts.models) ? facts.models : null
    }
    function traceChip(text, key, title, mono, noTranslate) {
      return h('span',{key,title,translate:noTranslate ? 'no' : undefined,
        style:{display:'inline-block',padding:'2px 8px',margin:'2px 4px 2px 0',
        borderRadius:'10px',border:'1px solid '+UI.borderStrong,fontSize:'12px',
        fontFamily:mono === false ? undefined : UI_MONO,whiteSpace:'normal',
        maxWidth:'100%',minWidth:0,overflowWrap:'anywhere',boxSizing:'border-box',verticalAlign:'middle'}},text)
    }
    function traceModelChips(trace, facts, t) {
      const models = traceModelList(trace, facts)
      if (!models || !models.length) return [traceChip(t('trace_model_unknown'),'unknown',
        t('trace_model_unknown_hint'))]
      const shown = models.slice(0,3), rest = models.slice(3)
      const chips = shown.map(m => traceChip(m.count > 1 ? m.model+' ×'+m.count : m.model,m.model,m.model,undefined,true))
      if (rest.length) chips.push(traceChip(uiInterp(t('trace_model_more'),{n:uiFmtNum(rest.length)}),
        'more',rest.map(m => m.model).join(', ')))
      return chips
    }
    function traceRoutingMode(trace, facts) {
      if (typeof trace?.routingMode === 'string') return {used:true,mode:trace.routingMode}
      if (facts?.routing) return {used:true,mode:facts.routingMode ?? null}
      return {used:false,mode:null}
    }
    function traceRoutingChip(trace, facts, t) {
      const routing = traceRoutingMode(trace, facts)
      if (!routing.used) return null
      return h('span',{key:'routing',title:t('trace_routing_chip_hint'),
        style:{display:'inline-flex',alignItems:'center',gap:'4px',padding:'2px 8px',
          margin:'2px 4px 2px 0',borderRadius:'10px',border:'1px dashed '+UI.borderStrong,
          fontSize:'12px',color:UI.text2,whiteSpace:'nowrap'}},
        traceIcon('routing.decision',{size:12,color:UI.text2}),
        routing.mode && routing.mode !== '' ? routing.mode : t('trace_mode_unknown'))
    }
    // Derive list facts (executed models, subagent count, latest verdict, routing
    // mode) from the detail spans. Rows never invent a model: an empty result is
    // rendered as "unknown", never as the requested model.
    function traceDeriveFacts(detail) {
      const spans = Array.isArray(detail?.spans) ? detail.spans : []
      const models = new Map(), routingModes = []
      let subagents = 0, routing = false, failed = false, verdict = null, verdictAt = -Infinity
      for (const span of spans) {
        const a = span.attributes && typeof span.attributes === 'object' ? span.attributes : {}
        if (span.kind === 'subagent.run') subagents++
        if (span.kind === 'model.call' && typeof a.executedModel === 'string' && a.executedModel)
          models.set(a.executedModel,(models.get(a.executedModel) ?? 0)+1)
        if (span.kind === 'routing.decision') {
          routing = true
          if (typeof a.mode === 'string' && a.mode) routingModes.push({at:span.startedMs ?? 0,mode:a.mode})
        }
        if (span.kind === 'review.result' && typeof a.verdict === 'string') {
          const at = span.startedMs ?? span.endedMs ?? 0
          if (at >= verdictAt) { verdict = a.verdict; verdictAt = at }
        }
        if (span.status === 'failed') failed = true
      }
      routingModes.sort((x,y) => y.at-x.at)
      return {models:[...models].map(([model,count]) => ({model,count})),subagents,routing,
        routingMode:routingModes[0]?.mode ?? null,verdict,failed}
    }
    function traceSpanName(span, t) {
      const a = span.attributes && typeof span.attributes === 'object' ? span.attributes : {}
      if (span.kind === 'agent.run' || span.kind === 'subagent.run')
        return a.routine || span.routine || uiShortId(span.agentId ?? span.spanId,18)
      if (span.kind === 'model.call')
        return typeof a.executedModel === 'string' && a.executedModel ? a.executedModel : t('trace_model_unknown')
      if (span.kind === 'routing.decision')
        return typeof a.appliedModel === 'string' && a.appliedModel ? a.appliedModel : span.kind
      return span.kind
    }
    function traceUsageText(usage, t) {
      const u = usage && typeof usage === 'object' ? usage : null
      if (!u) return null
      const i = Number.isFinite(u.inputTokens) ? uiFmtTokens(u.inputTokens) : '—'
      const o = Number.isFinite(u.outputTokens) ? uiFmtTokens(u.outputTokens) : '—'
      if (i === '—' && o === '—') return null
      return uiInterp(t('trace_tokens_in_out'),{i,o})
    }
    function traceSpanSub(span, t) {
      const a = span.attributes && typeof span.attributes === 'object' ? span.attributes : {}
      if (span.kind === 'model.call') {
        if (typeof a.executedModel !== 'string' && typeof a.requestedModel === 'string' && a.requestedModel)
          return uiInterp(t('trace_requested_model'),{model:a.requestedModel})
        return traceUsageText(a.usage,t)
      }
      if (span.kind === 'routing.decision') return a.reasonCode ? uiInterp(t('trace_reason'),{code:a.reasonCode}) : null
      if (span.kind === 'memory.recall' || span.kind === 'memory.save') {
        const parts = []
        if (a.operation) parts.push(String(a.operation))
        if (a.scope) parts.push(String(a.scope))
        return parts.join(' · ') || null
      }
      if (span.kind === 'review.result')
        return a.targetRevision ? uiInterp(t('trace_revision'),{rev:String(a.targetRevision)}) : null
      if (span.kind === 'tool.call') return a.errorCode ? uiInterp(t('trace_error_code'),{code:a.errorCode}) : null
      if ((span.kind === 'agent.run' || span.kind === 'subagent.run') && span.attempt > 1)
        return uiInterp(t('trace_attempt'),{n:uiFmtNum(span.attempt)})
      return null
    }
    function traceSpanFacts(span, t) {
      const a = span.attributes && typeof span.attributes === 'object' ? span.attributes : {}
      const out = []
      if (span.kind === 'model.call') {
        const u = a.usage && typeof a.usage === 'object' ? a.usage : null
        if (u && (Number.isFinite(u.inputTokens) || Number.isFinite(u.outputTokens))) {
          const total = (u.inputTokens ?? 0)+(u.outputTokens ?? 0)
          out.push(h('span',{key:'tok',title:uiInterp(t('trace_tokens_in_out'),
            {i:uiFmtTokens(u.inputTokens ?? 0),o:uiFmtTokens(u.outputTokens ?? 0)})},uiFmtTokens(total)+' tok'))
        }
        if (a.outcome === 'error' || a.outcome === 'aborted') out.push(h('span',{key:'out'},String(a.outcome)))
      }
      if (span.kind === 'memory.recall' || span.kind === 'memory.save') {
        if (Number.isFinite(a.resultCount))
          out.push(h('span',{key:'hits'},uiInterp(t('trace_hits'),{n:uiFmtNum(a.resultCount)})))
        if (a.outcome === 'error' || a.outcome === 'aborted') out.push(h('span',{key:'out'},String(a.outcome)))
      }
      if (span.kind === 'review.result') {
        const blocking = Number.isFinite(a.blockingCount) ? a.blockingCount : 0
        const advisory = Number.isFinite(a.advisoryCount) ? a.advisoryCount : 0
        if (blocking || advisory) out.push(h('span',{key:'rb'},uiInterp(t('trace_blocking'),
          {blocking:uiFmtNum(blocking),advisory:uiFmtNum(advisory)})))
      }
      if (span.kind === 'routing.decision' && a.mode)
        out.push(h('span',{key:'mode'},uiInterp(t('trace_mode'),{mode:String(a.mode)})))
      const duration = traceSpanDuration(span)
      if (duration != null) out.push(h('span',{key:'dur'},traceFmtMs(duration)))
      return out
    }
    function traceKv(key, label, value, mono) {
      return h(React.Fragment,{key},
        h('dt',{style:{color:UI.text2}},label),
        h('dd',{style:{margin:0,fontFamily:mono ? UI_MONO : undefined,wordBreak:'break-word',
          whiteSpace:'pre-wrap',minWidth:0}},value))
    }
    function traceSpanRow(props) {
      const span = props.span, t = props.t
      const a = span.attributes && typeof span.attributes === 'object' ? span.attributes : {}
      const isRun = span.kind === 'agent.run' || span.kind === 'subagent.run'
      const showStatus = isRun || span.status !== 'completed'
      const facts = traceSpanFacts(span,t)
      const sub = props.sub !== undefined ? props.sub : traceSpanSub(span,t)
      return h('div',{
        key:span.spanId,
        className:'obsTraceRow'+(props.selected ? ' obsTraceSelected' : '')+(props.glow ? ' obsTraceGlow' : ''),
        style:{display:'flex',alignItems:'center',gap:'7px',padding:'5px 8px',paddingLeft:'6px',
          borderRadius:'6px',fontSize:'12.5px',minWidth:0,cursor:'pointer',
          borderLeft:span.status === 'failed' ? '2px solid '+UI.fail : '2px solid transparent'},
      },
        props.toggle ? h('button',{type:'button','aria-expanded':props.open,'aria-label':t('trace_toggle_children'),
          onClick:e => { e.stopPropagation(); props.toggle() },
          style:{width:'36px',minHeight:'36px',background:'transparent',border:0,flex:'none',textAlign:'center',color:UI.text2,
            fontSize:'12px',cursor:'pointer'}},props.open ? '▾' : '▸')
          : h('span',{style:{width:'14px',flex:'none'}}),
        h('button',{type:'button','data-trace-span':span.spanId,'aria-expanded':!!props.selected,
          onClick:e => { e.stopPropagation(); props.onOpen(span) },
          style:{display:'flex',alignItems:'center',flex:1,minWidth:0,minHeight:'36px',gap:'7px',
            font:'inherit',color:'inherit',background:'transparent',padding:0,border:0,cursor:'pointer'}},
        traceIcon(span.kind),
        h('span',{title:traceSpanName(span,t),translate:'no',
          style:{fontWeight:isRun ? 500 : 400,
          fontFamily:isRun ? undefined : UI_MONO,whiteSpace:'nowrap',overflow:'hidden',
          textOverflow:'ellipsis',minWidth:0}},traceSpanName(span,t)),
        sub ? h('span',{style:{fontSize:'12px',color:UI.text2,whiteSpace:'nowrap',
          overflow:'hidden',textOverflow:'ellipsis'}},sub) : null,
        showStatus ? traceStatusBadge(span.status,t) : null,
        span.kind === 'review.result' && a.verdict ? traceVerdictBadge(a.verdict,t) : null,
        facts.length ? h('span',{style:{marginLeft:'auto',display:'inline-flex',
          alignItems:'center',gap:'8px',color:UI.text2,fontSize:'12px',
          fontVariantNumeric:'tabular-nums',whiteSpace:'nowrap'}},...facts) : null))
    }
    // Task skeleton: subagent.run owns the synthetic execution subtrees; every
    // routing/memory/tool/model/review span is attached to its nearest run.
    function traceOwnerRun(span, byId) {
      let pid = span.parentSpanId, guard = 0
      while (pid && guard++ < 256) {
        const parent = byId.get(pid)
        if (!parent) return null
        if (parent.kind === 'agent.run' || parent.kind === 'subagent.run') return parent
        pid = parent.parentSpanId
      }
      return null
    }
    function traceTaskModel(spans) {
      const byId = new Map()
      for (const s of spans) byId.set(s.spanId,s)
      const attached = new Map(), runs = []
      for (const s of spans) {
        if (s.kind === 'agent.run' || s.kind === 'subagent.run') { runs.push(s); continue }
        const owner = traceOwnerRun(s,byId)
        const key = owner ? owner.spanId : '__root__'
        if (!attached.has(key)) attached.set(key,[])
        attached.get(key).push(s)
      }
      runs.sort(traceSpanOrder)
      for (const list of attached.values()) list.sort(traceSpanOrder)
      const rootRun = runs.find(s => s.kind === 'agent.run' && !s.parentSpanId)
        ?? runs.find(s => s.kind === 'agent.run') ?? null
      const subagents = runs.filter(s => s.kind === 'subagent.run')
      const subParent = new Map()
      for (const s of subagents) {
        const owner = traceOwnerRun(s,byId)
        subParent.set(s.spanId,owner && owner.kind === 'subagent.run' ? owner.spanId : '__root__')
      }
      const childrenOf = key => subagents.filter(s => (subParent.get(s.spanId) ?? '__root__') === key)
      const rootKey = rootRun ? rootRun.spanId : '__root__'
      // Extras whose parent span is missing from a truncated page still belong to
      // the root run branch; fold the orphan bucket into it instead of dropping it.
      const rootExtra = rootKey === '__root__' ? (attached.get('__root__') ?? [])
        : [...(attached.get(rootKey) ?? []), ...(attached.get('__root__') ?? [])]
      return {byId,runs,rootRun,rootKey,rootExtra,attached,subagents,childrenOf}
    }
    function traceGroupEl(key, labelKey, items, opts, groupOpen, onToggleGroup, t) {
      if (!items.length) return null
      const open = groupOpen.has(key)
      const limit = opts?.limit ?? 0
      const shown = limit > 0 && !open ? items.slice(0,limit) : items
      const more = limit > 0 && items.length > limit
        ? h('button',{key:'more',type:'button',style:traceChipBtnStyle,
            onClick:e => { e.stopPropagation(); onToggleGroup(key) }},
            (open ? '▴ ' : '▸ ')+(open ? t('trace_collapse')
              : uiInterp(t('trace_group_more'),{n:uiFmtNum(items.length-limit)})))
        : null
      return h('div',{key,className:'obsTraceGroup'},
        h('div',{style:{fontStyle:'italic',fontSize:'12px',color:UI.text2}},
          '◇ '+t(labelKey)+' · '+uiInterp(t('trace_group_meta'),{n:uiFmtNum(items.length)})),
        ...shown, more)
    }
    function TraceTaskTree(props) {
      const {spans,t,onOpenSpan,selectedId,groupOpen,lowOpen,onToggleGroup,onToggleLow} = props
      const model = traceTaskModel(spans)
      const isLow = s => s.kind === 'model.call' || s.kind === 'tool.call'
      const row = (span, opts) => traceSpanRow({span,t,onOpen:onOpenSpan,
        selected:selectedId === span.spanId,sub:opts?.sub,
        glow:props.glowId === span.spanId})
      const lowChip = (ownerKey, list) => {
        if (!list.length) return null
        const open = lowOpen.has(ownerKey)
        const tools = list.filter(s => s.kind === 'tool.call').length
        const models = list.filter(s => s.kind === 'model.call').length
        const total = list.reduce((sum,s) => sum+(traceSpanDuration(s) ?? 0),0)
        const label = uiInterp(t('trace_low_chip'),{n:uiFmtNum(list.length),tools:uiFmtNum(tools),
          models:uiFmtNum(models),duration:traceFmtMs(total)})
        return h('div',{key:'low:'+ownerKey,style:{margin:'2px 0 2px 34px'}},
          h('button',{type:'button',style:traceChipBtnStyle,title:open ? t('trace_collapse') : t('trace_expand'),
            onClick:e => { e.stopPropagation(); onToggleLow(ownerKey) }},
            (open ? '▾ ' : '▸ ')+label),
          open ? h('div',{style:{marginTop:'2px',borderLeft:'1px solid '+UI.border,paddingLeft:'9px'}},
            ...list.map(s => row(s))) : null)
      }
      const subagentNode = sub => {
        const kids = model.attached.get(sub.spanId) ?? []
        const nested = model.childrenOf(sub.spanId)
        const low = kids.filter(isLow), rest = kids.filter(s => !isLow(s))
        const count = nested.length
        return h('div',{key:'sub:'+sub.spanId},
          row(sub,{key:'row',sub:count ? uiInterp(t('trace_subagents_facts'),{n:uiFmtNum(count)}) : undefined}),
          lowChip('low:'+sub.spanId,low),
          ...rest.map(s => row(s)),
          nested.length ? h('div',{style:{marginLeft:'17px'}},
            ...nested.map(n => subagentNode(n))) : null)
      }
      const children = []
      if (model.rootRun) {
        const direct = model.childrenOf('__root__').length
        children.push(row(model.rootRun,{key:'root',
          sub:direct ? uiInterp(t('trace_subagents_facts'),{n:uiFmtNum(direct)}) : undefined}))
      }
      children.push(lowChip('low:'+model.rootKey,model.rootExtra.filter(isLow)))
      children.push(traceGroupEl('routing','trace_group_routing',
        model.rootExtra.filter(s => s.kind === 'routing.decision').map(s => row(s)),
        {limit:2},groupOpen,onToggleGroup,t))
      const subs = model.childrenOf('__root__')
      if (subs.length) children.push(traceGroupEl('exec','trace_group_exec',
        subs.map(s => subagentNode(s)),null,groupOpen,onToggleGroup,t))
      children.push(traceGroupEl('memory','trace_group_memory',
        model.rootExtra.filter(s => s.kind === 'memory.recall' || s.kind === 'memory.save').map(s => row(s)),
        {limit:4},groupOpen,onToggleGroup,t))
      children.push(traceGroupEl('review','trace_group_review',
        model.rootExtra.filter(s => s.kind === 'review.result').map(s => row(s)),
        null,groupOpen,onToggleGroup,t))
      children.push(traceGroupEl('integration','trace_group_integration',
        model.rootExtra.filter(s => s.kind === 'integration.check').map(s => row(s)),
        null,groupOpen,onToggleGroup,t))
      if (!model.runs.length && !model.rootExtra.length) return uiEmpty(t('trace_no_spans'))
      return h('div',{style:{display:'grid',gap:'1px',minWidth:0,animation:'obsTraceRowIn 120ms ease-out'}},
        ...children)
    }
    function TraceRuntimeTree(props) {
      const {spans,t,onOpenSpan,selectedId,treeOpen,onToggleTree} = props
      const byId = new Map(), children = new Map()
      for (const s of spans) byId.set(s.spanId,s)
      for (const s of spans) {
        const pid = s.parentSpanId && byId.has(s.parentSpanId) ? s.parentSpanId : null
        if (!children.has(pid)) children.set(pid,[])
        children.get(pid).push(s)
      }
      for (const list of children.values()) list.sort(traceSpanOrder)
      const roots = children.get(null) ?? []
      const node = (span, depth) => {
        const kids = children.get(span.spanId) ?? []
        const open = treeOpen[span.spanId] ?? depth <= 1
        return h('div',{key:span.spanId},
          traceSpanRow({span,t,onOpen:onOpenSpan,selected:selectedId === span.spanId,
            glow:props.glowId === span.spanId,
            toggle:kids.length ? () => onToggleTree(span.spanId,open) : null,open}),
          kids.length && open ? h('div',{style:{marginLeft:'17px',
            borderLeft:'1px solid '+UI.border,paddingLeft:'9px'}},
            ...kids.map(k => node(k,depth+1))) : null)
      }
      if (!roots.length) return uiEmpty(t('trace_no_spans'))
      return h('div',{style:{display:'grid',gap:'1px',minWidth:0,
        animation:'obsTraceRowIn 120ms ease-out'}},...roots.map(r => node(r,0)))
    }
    function TraceDisabled(props) {
      const t = props.t
      const [copied,setCopied] = useState(0)
      const snippet = [
        '# dsh-observability/cordis.patch.yml',
        '- insert:',
        '    - id: local-observability',
        "      name: '@local/dsh-observability'",
        '      config:',
        '        workflowTrace:',
        '          enabled: true',
      ].join('\n')
      const copy = () => {
        if (!navigator.clipboard?.writeText) { setCopied(3); return }
        navigator.clipboard.writeText(snippet).then(() => setCopied(2),() => setCopied(3))
      }
      return h('div',{style:{display:'grid',gap:'8px',padding:'14px',border:'1px dashed '+UI.borderStrong,
        borderRadius:'8px',background:UI.surface,fontSize:'13px'}},
        h('div',{style:{fontWeight:600}},t('trace_disabled_title')),
        h('div',{style:{color:UI.text2}},t('trace_disabled_body')),
        h('div',{style:{fontWeight:500}},t('trace_disabled_enable')),
        h('div',{style:{color:UI.text2,fontSize:'12px'}},t('trace_config_hint')),
        h('pre',{style:{margin:0,padding:'8px 10px',borderRadius:'6px',background:'rgba(128,128,128,.08)',
          fontSize:'12px',fontFamily:UI_MONO,overflowX:'auto',whiteSpace:'pre'}},snippet),
        h('div',{style:{display:'flex',alignItems:'center',gap:'8px',flexWrap:'wrap'}},
          uiBtn(t('trace_copy_config'),copy),
          copied === 2 ? h('span',{style:{fontSize:'12px',color:UI.ok}},t('trace_copied')) : null,
          copied === 3 ? h('span',{style:{fontSize:'12px',color:UI.fail}},t('trace_copy_failed')) : null))
    }
    function TraceList(props) {
      const {t,list,facts,onOpen,onLoadMore,loadingMore,moreError,onRetry} = props
      if (list.disabled) return h(TraceDisabled,{key:'disabled',t})
      if (list.error && !list.traces.length) return h('div',{style:{display:'grid',gap:'10px'}},
        uiErrorBox(t('load_failed')+' · '+list.error),
        h('div',null,uiBtn(t('obs_retry'),onRetry)))
      if (!list.traces.length) return h('div',{style:{padding:'18px',border:'1px solid '+UI.border,
        borderRadius:'8px',color:UI.text2,fontSize:'13px'}},t('trace_empty'))
      const legend = (color,label) => h('span',{key:label,style:{display:'inline-flex',
        alignItems:'center',gap:'5px'}},h('i',{style:{display:'inline-block',width:'14px',
          height:'5px',borderRadius:'3px',background:color}},),label)
      const items = list.traces.map(trace => {
        const rowFacts = facts[trace.traceId]
        const subagents = Number.isFinite(trace.subagentCount) ? trace.subagentCount
          : (rowFacts && Number.isFinite(rowFacts.subagents) ? rowFacts.subagents : null)
        const verdict = typeof trace.verdict === 'string' ? trace.verdict
          : (rowFacts?.verdict ?? null)
        const routing = traceRoutingChip(trace,rowFacts,t)
        const modelChips = traceModelChips(trace,rowFacts,t)
        const runTitle = t('trace_run_title')+' · '+(trace.sessionId ? uiShortId(trace.sessionId,22) : t('trace_root_unknown'))
        return h(uiListRow,{
          key:trace.traceId,
          ariaLabel:runTitle,
          onOpen:() => onOpen(trace.traceId),
          leading:h('span',{style:{alignSelf:'flex-start',paddingTop:'3px'}},traceStatusDot(trace.status)),
          title:h('span',{style:{display:'flex',alignItems:'center',gap:'7px',flexWrap:'wrap',minWidth:0}},
            h('span',{style:{fontWeight:600,overflowWrap:'anywhere'}},runTitle),
            traceVerdictBadge(verdict,t)),
          meta:h('span',{style:{display:'grid',gap:'3px',minWidth:0}},
            h('span',{style:{fontFamily:UI_MONO,color:UI.text2,whiteSpace:'nowrap'}},
              t('trace_id_label')+' ', h('span',{translate:'no'},uiShortId(trace.traceId,12))),
            modelChips.length ? h('span',{style:{display:'flex',flexWrap:'wrap',gap:'4px'}},...modelChips) : null,
            routing ? h('span',null,routing) : null),
          status:h('span',{style:{display:'grid',gap:'4px',justifyItems:'end',minWidth:0}},
            traceCoverageBar(trace,t),
            h('span',{style:{color:UI.text2,fontVariantNumeric:'tabular-nums',whiteSpace:'nowrap'}},
              t('trace_col_spans')+' '+uiFmtNum(trace.spanCount)
                +(subagents != null ? ' · '+t('trace_col_subagents')+' '+uiFmtNum(subagents) : ''))),
          trailing:h('span',{style:{display:'grid',gap:'2px',justifyItems:'end',minWidth:0,textAlign:'right'}},
            h('span',{style:{fontWeight:600,fontSize:'13px',fontVariantNumeric:'tabular-nums',whiteSpace:'nowrap'}},
              traceFmtMs(traceDuration(trace))),
            h('span',{style:{color:UI.text2,fontSize:'12px',whiteSpace:'nowrap'}},
              traceRel(trace.startedMs,t)))
        })
      })
      return h('div',{style:{display:'grid',gap:'8px',minWidth:0}},
        list.error ? h('div',{role:'alert',style:{display:'flex',gap:'10px',alignItems:'center',flexWrap:'wrap',
          padding:'10px 12px',border:'1px solid '+UI.warn,borderRadius:'8px',color:UI.warn,fontSize:'13px'}},
          h('span',null,t('obs_stale_error')+' · '+list.error),
          uiBtn(t('obs_retry'),onRetry)) : null,
        h('div',{style:{display:'flex',alignItems:'center',gap:'14px',flexWrap:'wrap',
          fontSize:'12px',color:UI.text2}},
          h('span',null,t('trace_coverage_legend')),
          legend(UI.ok,t('trace_cov_ok')),legend(UI.warn,t('trace_cov_warn')),legend(UI.fail,t('trace_cov_fail'))),
        h('div',{role:'list',style:{display:'grid',gap:'6px',minWidth:0}},...items),
        h('div',{style:{display:'flex',alignItems:'center',gap:'12px',flexWrap:'wrap',
          fontSize:'12px',color:UI.text2}},
          h('span',null,uiInterp(t('trace_showing'),{n:uiFmtNum(list.traces.length)})),
          list.more ? h('button',{type:'button',onClick:onLoadMore,disabled:loadingMore,
            style:{...traceChipBtnStyle,borderStyle:'solid'}},
            loadingMore ? t('loading') : t('trace_load_more'))
            : h('span',null,t('trace_no_more')),
          moreError ? h('span',{style:{color:UI.fail}},t('load_failed')+' · '+moreError) : null))
    }
    function TraceDetail(props) {
      const {traceId,t,revision,setLastLoadedAt,onFacts} = props
      const [mode,setMode] = useState('tasks')
      const [data,setData] = useState(null)
      const [error,setError] = useState(null)
      const [owner,setOwner] = useState(false)
      const [groupOpen,setGroupOpen] = useState(new Set())
      const [lowOpen,setLowOpen] = useState(new Set())
      const [treeOpen,setTreeOpen] = useState({})
      const [drawerId,setDrawerId] = useState(null)
      const [glow,setGlow] = useState(false)
      const [tick,setTick] = useState(0)
      const previousSpan = useRef(null)
      useEffect(() => {
        const id = previousSpan.current
        previousSpan.current = drawerId
        if (!id || drawerId || owner || !containerRef.current) return
        // The narrow inspector replaces the tree, so the original DOM node
        // no longer exists. Match the remounted button without CSS interpolation.
        const panel = containerRef.current
        const trigger = Array.from(panel.querySelectorAll('[data-trace-span]'))
          .find(button => button.dataset.traceSpan === id)
        ;(trigger ?? panel).focus()
      },[drawerId,owner])
      const detailDenied = useRef(false)
      const denyDetail = () => {
        detailDenied.current = true
        setOwner(true)
        setError(t('obs_owner_required'))
        setData(null)
        setDrawerId(null)
        setGroupOpen(new Set())
        setLowOpen(new Set())
        setTreeOpen({})
        setGlow(false)
        props.onDenied?.()
      }
      // U7: measure the actual detail container (ResizeObserver, not window
      // width). Below the inspector breakpoint the tree is long, so a span
      // inspector stacked at its bottom would be offscreen; we switch to a
      // "Back-to-tree" replacement view instead.
      const [narrow,setNarrow] = useState(false)
      const containerRef = useRef(null)
      useEffect(() => {
        if (!data || owner) return undefined
        const el = containerRef.current
        if (!el || typeof ResizeObserver === 'undefined') return undefined
        const ro = new ResizeObserver(entries => {
          const w = entries && entries.length ? entries[entries.length-1].contentRect?.width ?? 0 : 0
          setNarrow(w > 0 && w < OBS_TRACE_INSPECTOR_BREAKPOINT)
        })
        ro.observe(el)
        return () => ro.disconnect()
      },[!!data,owner])
      useEffect(() => {
        if (owner) return undefined
        detailDenied.current = false
        let disposed = false
        let timer = 0
        const ac = new AbortController()
        const load = async () => {
          if (obsHidden()) return
          const [err, detail] = await get('/observability/trace?traceId='+encodeURIComponent(traceId)+'&limit=100',
            ac.signal).then(d => [null,d], e => [e,null])
          if (disposed || detailDenied.current) return
          if (err) {
            if (obsOwnerRequired(err)) {
              denyDetail()
              return
            }
            setError(err.message === 'HTTP 404' ? t('trace_not_found') : err.message)
            return
          }
          setError(null)
          setData({key:traceId,detail})
          const running = detail?.trace?.status === 'running'
          setGlow(running)
          // U6: only a RUNNING detail auto-polls (10s). Terminal detail does NOT
          // auto-schedule; a manual/revision refresh still refetches. Polling
          // pauses while hidden, and load() skips a hidden tab at its start.
          if (running && !obsHidden()) timer = setTimeout(load, 10000)
        }
        load()
        return () => { disposed = true; ac.abort(); clearTimeout(timer) }
        // eslint-disable-next-line react-hooks/exhaustive-deps
      },[traceId,revision,tick,owner])
      useEffect(() => {
        setDrawerId(null); setMode('tasks'); setData(null); setError(null); setGlow(false); setOwner(false)
        // eslint-disable-next-line react-hooks/exhaustive-deps
      },[traceId])
      useEffect(() => {
        if (typeof document === 'undefined') return undefined
        const onVis = () => { if (!document.hidden) setTick(n => n+1) }
        document.addEventListener('visibilitychange',onVis)
        return () => document.removeEventListener('visibilitychange',onVis)
      },[])
      useEffect(() => {
        if (!drawerId) return undefined
        // Nested-modal Escape (U7): the span drawer is the INNERMOST dialog inside
        // the run-detail drawer. Handle Escape in CAPTURE phase and stop propagation
        // so the outer run-detail drawer (which closes on Escape in BUBBLE phase)
        // does not also close; Escape closes only the span drawer first.
        const onKey = e => {
          if (e.key === 'Escape' && !e.isComposing && !e.defaultPrevented && e.keyCode !== 229) { e.preventDefault(); e.stopPropagation(); setDrawerId(null) }
        }
        try { document.addEventListener('keydown',onKey,true) } catch {}
        return () => { try { document.removeEventListener('keydown',onKey,true) } catch {} }
      },[drawerId])
      useEffect(() => {
        if (!data?.detail) return
        if (setLastLoadedAt) setLastLoadedAt(Date.now())
        if (onFacts) onFacts(traceId,data.detail)
      },[data,onFacts,traceId,setLastLoadedAt])
      const toggleOf = setter => key => setter(prev => {
        const next = new Set(prev)
        if (next.has(key)) next.delete(key); else next.add(key)
        return next
      })
      const detail = data?.key === traceId ? data.detail : null
      const trace = detail?.trace ?? null
      const spans = Array.isArray(detail?.spans) ? detail.spans : []
      const events = Array.isArray(detail?.events) ? detail.events : []
      const drawerSpan = drawerId ? spans.find(s => s.spanId === drawerId) : null
      const verdict = traceLatestVerdict(spans)
      const facts = spans.filter(s => s.kind === 'subagent.run').length
      const glowId = glow && spans.length ? spans[spans.length-1].spanId : null
      // U1: deny BEFORE rendering any header/detail. On a 401/403 there is no
      // cached run, no selected span, no tree — just the denial and a retry.
      if (owner) return h('div',{style:{display:'grid',gap:'10px',minWidth:0}},
        h(TraceStyles),
        uiErrorBox(error),
        h('div',null,uiBtn(t('obs_retry'),() => { setOwner(false); setTick(n => n+1) })))
      return h('div',{style:{display:'grid',gap:'8px',minWidth:0},
        onClick:() => setDrawerId(null)},
        h(TraceStyles),
        h('div',{style:{display:'flex',alignItems:'center',gap:'8px',flexWrap:'wrap',minWidth:0}},
          trace && traceStatusBadge(trace.status,t),
          h('span',{style:{display:'inline-flex',alignItems:'center',gap:'7px',minWidth:0},
            title:trace ? trace.traceId : ''},
            h('span',{style:{fontWeight:600,fontSize:'13px',whiteSpace:'nowrap'}},
              t('trace_run_title')+' · '+(trace && trace.sessionId
                ? uiShortId(trace.sessionId,22) : t('trace_root_unknown'))),
            trace ? h('span',{style:{fontSize:'12px',fontFamily:UI_MONO,color:UI.text2}},
              uiShortId(trace.traceId,12)) : null),
          trace ? traceVerdictBadge(verdict,t) : null,
          trace ? h('span',{style:{fontSize:'12px',color:UI.text2}},uiInterp(t('trace_detail_facts'),
            {time:traceClock(trace.startedMs),duration:traceFmtMs(traceDuration(trace)),
              spans:uiFmtNum(trace.spanCount ?? spans.length),subagents:uiFmtNum(facts)})) : null,
          h('span',{style:{flex:'1'}}),
          h('span',{role:'group',style:{display:'inline-flex',gap:'4px'}},
            h('button',{type:'button',onClick:e => { e.stopPropagation(); setMode('tasks') },
              style:{...traceChipBtnStyle,borderStyle:'solid',
                color:(mode === 'tasks' ? UI.accent : UI.text2),
                borderColor:(mode === 'tasks' ? UI.accent : UI.borderStrong)}},t('trace_view_tasks')),
            h('button',{type:'button',onClick:e => { e.stopPropagation(); setMode('runtime') },
              style:{...traceChipBtnStyle,borderStyle:'solid',
                color:(mode === 'runtime' ? UI.accent : UI.text2),
                borderColor:(mode === 'runtime' ? UI.accent : UI.borderStrong)}},t('trace_view_runtime')))),
        !data ? (owner ? uiErrorBox(error) : error ? uiErrorBox(t('load_failed')+' · '+error) : uiLoading(t('loading'))) : h('div',{
          className:'obsTraceDetail',tabIndex:-1,ref:containerRef,style:{minWidth:0}},
          narrow && drawerSpan
            // U7: below the breakpoint the tree can be very long, so a span
            // inspector stacked at its bottom would be offscreen. Replace the
            // tree with the inspector and offer an explicit "Back to tree".
            ? h('div',{style:{display:'grid',gap:'8px',minWidth:0}},
                uiBtn(t('trace_back_to_tree'),() => setDrawerId(null),{style:{justifySelf:'start'}}),
                h(TraceDrawer,{key:drawerSpan.spanId,onDenied:denyDetail,span:drawerSpan,t,events,more:detail.more,nextCursor:detail.nextCursor,
                  traceId,onClose:() => setDrawerId(null)}))
            : h('div',{className:'obsTraceDetailGrid'+(drawerSpan?' obsTraceDetailHasInspector':''),style:{minWidth:0}},
          h('div',{style:{display:'grid',gap:'6px',minWidth:0}},
            error ? h('div',{role:'alert',style:{display:'flex',gap:'10px',alignItems:'center',flexWrap:'wrap',
              padding:'10px 12px',border:'1px solid '+UI.warn,borderRadius:'8px',color:UI.warn,fontSize:'13px'}},
              h('span',null,t('obs_stale_error')+' · '+error),
              uiBtn(t('obs_retry'),() => setTick(n => n+1))) : null,
            detail.moreSpans ? h('div',{style:{fontSize:'12px',color:UI.text2}},
              uiInterp(t('trace_spans_truncated'),{n:uiFmtNum(Math.max(0,(trace?.spanCount ?? 0)-(spans.length||0)))})) : null,
            mode === 'runtime'
              ? h(TraceRuntimeTree,{spans,t,onOpenSpan:s => setDrawerId(s.spanId),
                  selectedId:drawerId,treeOpen,glowId,
                  onToggleTree:(spanId,open) => setTreeOpen(prev => ({...prev,[spanId]:!open}))})
              : h(TraceTaskTree,{spans,t,onOpenSpan:s => setDrawerId(s.spanId),
                  selectedId:drawerId,groupOpen,lowOpen,glowId,
                  onToggleGroup:toggleOf(setGroupOpen),onToggleLow:toggleOf(setLowOpen)})),
          drawerSpan ? h(TraceDrawer,{key:drawerSpan.spanId,onDenied:denyDetail,span:drawerSpan,t,events,more:detail.more,nextCursor:detail.nextCursor,
            traceId,onClose:() => setDrawerId(null)}) : null)))
    }
    // 300px sticky drawer, opened by a span row; Esc / ✕ / row-outside click close it.
    function TraceDrawer(props) {
      const {span,t,events,more,nextCursor,traceId,onClose} = props
      const [copied,setCopied] = useState(false)
      const [showEvents,setShowEvents] = useState(false)
      const [extraEvents,setExtraEvents] = useState([])
      const [moreEvents,setMoreEvents] = useState(more === true)
      const [eventCursor,setEventCursor] = useState(nextCursor ?? null)
      const [loadingEvents,setLoadingEvents] = useState(false)
      const [eventsError,setEventsError] = useState('')
      const pageRequest = useRef(null)
      useEffect(() => () => pageRequest.current?.abort(),[])
      const headingRef = useRef(null)
      useEffect(() => {
        // U7: focus the inspector heading on open so keyboard/screen-reader users
        // land inside the (possibly Back-to-tree replacement) drawer, not on the
        // opener row that is now visually replaced or offscreen.
        if (headingRef.current?.focus) headingRef.current.focus()
      },[])
      const spanEvents = [...(events ?? []),...extraEvents].filter(e => e.spanId === span.spanId)
      const loadMoreEvents = async () => {
        if (pageRequest.current || loadingEvents || !moreEvents || !eventCursor || !traceId) return
        const ac = new AbortController()
        pageRequest.current = ac
        setLoadingEvents(true); setEventsError('')
        const [err, page] = await get('/observability/trace?traceId='+encodeURIComponent(traceId)+'&limit=100&cursor='+encodeURIComponent(eventCursor),ac.signal)
          .then(d => [null,d], e => [e,null])
        if (ac.signal.aborted) return
        pageRequest.current = null
        if (err && obsOwnerRequired(err)) { props.onDenied(); return }
        if (err) { setEventsError(err.message); setLoadingEvents(false); return }
        const moreList = Array.isArray(page.events) ? page.events : []
        setExtraEvents(prev => [...prev,...moreList])
        setMoreEvents(page.more === true)
        setEventCursor(typeof page.nextCursor === 'string' ? page.nextCursor : null)
        setLoadingEvents(false)
      }
      const copy = () => {
        if (!navigator.clipboard?.writeText) return
        navigator.clipboard.writeText(JSON.stringify(span,null,2)).then(() => {
          setCopied(true)
          setTimeout(() => setCopied(false),1600)
        },() => {})
      }
      const attributes = span.attributes && typeof span.attributes === 'object' ? span.attributes : {}
      const rows = [
        traceKv('id',t('trace_drawer_span_id'),span.spanId,true),
        traceKv('pid',t('trace_drawer_parent'),span.parentSpanId ?? '—',true),
        traceKv('aid',t('trace_drawer_agent'),span.agentId ?? '—',true),
        traceKv('kind',t('trace_drawer_kind'),span.kind,true),
        traceKv('st',t('trace_drawer_started'),traceStamp(span.startedMs),true),
        traceKv('dur',t('trace_drawer_duration'),traceFmtMs(traceSpanDuration(span)),true),
      ]
      if (Number.isFinite(span.attempt) && span.attempt > 1)
        rows.push(traceKv('att',t('trace_drawer_attempt'),uiFmtNum(span.attempt)))
      if (span.taskId) rows.push(traceKv('task',t('trace_drawer_task'),span.taskId,true))
      for (const [key,value] of Object.entries(attributes))
        rows.push(traceKv('a:'+key,String(key),traceAttrValue(value),true))
      return h('div',{className:'obsTraceDrawer',
        onClick:e => e.stopPropagation(),
        style:{position:'sticky',top:'8px',maxHeight:'calc(100vh - 24px)',overflow:'auto',
          border:'1px solid '+UI.borderStrong,borderRadius:'8px',background:UI.surface,
          padding:'10px 12px',fontSize:'12px',animation:'obsTraceDrawerIn 160ms ease-out'}},
        h('div',{ref:headingRef,tabIndex:-1,style:{display:'flex',alignItems:'center',gap:'7px',marginBottom:'8px',outline:'none'}},
          traceIcon(span.kind,{size:16}),
          h('span',{style:{fontWeight:600,fontFamily:UI_MONO,minWidth:0,overflow:'hidden',
            textOverflow:'ellipsis',whiteSpace:'nowrap'}},span.kind+' · '+traceSpanName(span,t)),
          h('span',{style:{flex:'1'}}),
          uiBtn('✕',onClose,{title:t('trace_drawer_close'),ariaLabel:t('trace_drawer_close'),style:{minWidth:'36px'}})),
        h('div',{style:{marginBottom:'8px'}},traceStatusBadge(span.status,t)),
        h('dl',{style:{display:'grid',gridTemplateColumns:'92px minmax(0,1fr)',gap:'4px 8px',
          margin:'0 0 8px',fontSize:'12px'}},...rows),
        h('div',{style:{fontSize:'12px',color:UI.text2,lineHeight:1.5}},t('trace_drawer_privacy')),
        h('div',{style:{display:'flex',alignItems:'center',gap:'6px',flexWrap:'wrap',margin:'8px 0'}},
          uiBtn(showEvents ? t('trace_hide_events') : t('trace_view_events'),() => setShowEvents(v => !v)),
          uiBtn(copied ? t('trace_copied') : t('trace_copy_span'),copy)),
        showEvents
          ? (spanEvents.length
              ? h('ul',{style:{margin:0,paddingLeft:'14px',display:'grid',gap:'4px'}},
                  ...spanEvents.map((e,i) => h('li',{key:i,style:{fontSize:'12px'}},
                    h('div',null,e.kind+' · '+traceClock(e.occurredMs)+(e.source ? ' · '+e.source : '')),
                    Object.keys(e.attributes ?? {}).length
                      ? h('pre',{style:{margin:'2px 0 0',fontSize:'12px',fontFamily:UI_MONO,
                          whiteSpace:'pre-wrap',wordBreak:'break-word'}},JSON.stringify(e.attributes,null,2))
                      : null)))
              : h('div',{style:{fontSize:'12px',color:UI.text2}},t('trace_no_events')))
          : null,
        showEvents && moreEvents ? h('div',{style:{display:'flex',alignItems:'center',gap:'8px',marginTop:'4px'}},
          uiBtn(loadingEvents ? t('loading') : t('trace_events_load_more'),loadMoreEvents,{disabled:loadingEvents}),
          eventsError ? h('span',{style:{fontSize:'12px',color:UI.text2}},eventsError) : null) : null)
    }
    function TracesView(props) {
      const {t,sessionId,revision,setLastLoadedAt} = props
      const [status,setStatus] = useState('')
      const [windowKey,setWindowKey] = useState('24h')
      const [scope,setScope] = useState('all')
      const [list,setList] = useState({key:'',filter:'',traces:[],more:false,cursor:null,disabled:false,error:null})
      const [moreLoading,setMoreLoading] = useState(false)
      const [moreError,setMoreError] = useState('')
      const [facts,setFacts] = useState({})
      const [selected,setSelected] = useState(null)
      const [localRevision,setLocalRevision] = useState(0)
      const [owner,setOwner] = useState(false)
      const [cost,setCost] = useState(null)
      const [costRevision,setCostRevision] = useState(0)
      const [tick,setTick] = useState(0)
      const loadedMoreRef = useRef(false)
      const loadMoreCtrl = useRef(null)
      // A denial from any trace request invalidates the entire view. Block
      // sibling responses immediately, before React runs effect cleanup.
      const denied = useRef(false)
      const denyView = () => {
        denied.current = true
        loadMoreCtrl.current?.abort()
        setOwner(true)
        setList({key:'',filter:'',traces:[],more:false,cursor:null,disabled:false,error:null})
        setSelected(null)
        setFacts({})
        setCost(null)
        setMoreError('')
        setMoreLoading(false)
      }
      // U7: stable focus-restore target (the filter row, never unmounted by a
      // selection change) so drawer close returns focus here instead of racing
      // the selection-clear cleanup against a now-removed opener row.
      const listRef = useRef(null)
      const hostRef = useRef(null)
      // U2: filter identity (status/window/scope/session) is separate from the
      // refresh generation (revision/localRevision). The filter identity alone
      // decides whether an error may keep stale rows; only revision changes retry
      // the SAME filter, so an equivalent refresh can retain clearly-labeled rows.
      const filterKey = JSON.stringify([status,windowKey,scope,sessionId])
      const listKey = JSON.stringify([filterKey,revision,localRevision])
      // Model-call costs: an independent overview request scoped ONLY by the
      // selected time window, refreshed by its OWN generation (costRevision).
      // Run status, run cursor, selection, scope, revision and list reloads
      // never reach this effect, so they cannot change or zero the cost.
      useEffect(() => {
        if (owner) return undefined
        let disposed = false
        const ac = new AbortController()
        const load = async () => {
          const [err, data] = await get('/observability/overview?'+obsCostQuery(windowKey), ac.signal)
            .then(d => [null,d], e => [e,null])
          if (disposed || denied.current) return
          // Only transient errors may retain the previous cost sample.
          if (err) {
            if (obsOwnerRequired(err)) { denyView(); return }
            setCost(prev => ({
              key: windowKey,
              data: prev?.key === windowKey ? prev.data : null,
              at: prev?.key === windowKey ? prev.at : null,
              error: err.message,
              stale: true,
            }))
            return
          }
          setCost({key:windowKey, data, at: Date.now(), error: null, stale: false})
        }
        load()
        return () => { disposed = true; ac.abort() }
        // eslint-disable-next-line react-hooks/exhaustive-deps
      },[windowKey,t,costRevision,revision,owner])
      useEffect(() => {
        if (owner) return undefined
        let disposed = false
        let timer = 0
        const ac = new AbortController()
        // A filter change (new listKey) aborts any in-flight load-more and
        // resets its transient state so a stale page-2 can never append into
        // this new list, and the button is not left stuck in "loading".
        loadMoreCtrl.current?.abort()
        loadMoreCtrl.current = null
        loadedMoreRef.current = false
        setMoreLoading(false)
        setMoreError('')
        const load = async () => {
          if (obsHidden()) return
          const [err, page] = await get('/observability/traces?'+traceListQuery(status,windowKey,scope,sessionId),
            ac.signal).then(d => [null,d], e => [e,null])
          if (disposed || denied.current) return
          if (err && obsOwnerRequired(err)) { denyView(); return }
          if (loadedMoreRef.current) return
          if (err) {
            const disabled = /HTTP 404$/.test(err.message)
            setList(prev => obsTraceListError(prev, {
              key: listKey, filter: filterKey,
              error: disabled ? null : err.message, disabled,
            }))
            return
          }
          const traces = Array.isArray(page.traces) ? page.traces : []
          setList({key:listKey,filter:filterKey,traces,more:page.more === true,
            cursor:typeof page.nextCursor === 'string' ? page.nextCursor : null,disabled:false,error:null})
          if (setLastLoadedAt) setLastLoadedAt(Date.now())
          const running = traces.some(row => row.status === 'running')
          // U6: a RUNNING list polls at 10s; a TERMINAL list polls at 8s. Polling
          // pauses while hidden, and load() skips a hidden tab at its start.
          if (!loadedMoreRef.current && !obsHidden()) timer = setTimeout(load, running ? 10000 : 8000)
        }
        load()
        return () => { disposed = true; ac.abort(); clearTimeout(timer); loadMoreCtrl.current?.abort() }
        // eslint-disable-next-line react-hooks/exhaustive-deps
      },[listKey,tick,owner])
      // U6: when the tab becomes visible again, bump the refresh generation so a
      // hidden-skipped load is retried immediately (mirrors TraceDetail's tick).
      // If the user already loaded extra pages, do NOT refetch: a reload would
      // silently drop the loaded pages, and pagination already pauses auto-refresh.
      useEffect(() => {
        if (typeof document === 'undefined') return undefined
        const onVis = () => { if (!document.hidden && !loadedMoreRef.current) setTick(n => n+1) }
        document.addEventListener('visibilitychange',onVis)
        return () => document.removeEventListener('visibilitychange',onVis)
      },[])
      // U6: no per-row detail enrichment. The O3 list endpoint now supplies each
      // run's `models`, latest `verdict` and truncation metadata directly, so an
      // initial 100-run page issues ZERO per-row detail requests. Unknown or
      // truncated model/verdict renders as "unknown" instead of being completed
      // by a detail fetch. Opening a run's detail still merges facts on demand
      // via mergeFacts below.
      const mergeFacts = useCallback((traceId,detail) => {
        if (denied.current || !traceId || !detail) return
        setFacts(prev => ({...prev,[traceId]:{...traceDeriveFacts(detail),updatedMs:detail?.trace?.updatedMs}}))
      },[])
      const loadMore = async () => {
        if (denied.current || loadMoreCtrl.current || moreLoading || !list.more || !list.cursor) return
        // Capture the exact filter identity and page start this request is for.
        const key = list.key
        const cursor = list.cursor
        const query = traceListQuery(status, windowKey, scope, sessionId)
        const ac = new AbortController()
        loadMoreCtrl.current = ac
        setMoreLoading(true)
        setMoreError('')
        const [err, page] = await get('/observability/traces?'+query+'&cursor='+encodeURIComponent(cursor),
          ac.signal).then(d => [null,d], e => [e,null])
        // Aborted by a filter change or unmount: drop the response entirely.
        if (ac.signal.aborted) return
        loadMoreCtrl.current = null
        if (err) {
          if (obsOwnerRequired(err)) { denyView(); return }
          setMoreError(err.message)
          setMoreLoading(false)
          return
        }
        // Commit only if the list still matches this request; a stale page-2
        // (filter or cursor changed) is dropped instead of appended.
        setList(prev => {
          const appended = obsAppendRunPage(prev, {key, cursor}, page)
          if (!appended) return prev
          loadedMoreRef.current = true
          return appended
        })
        setMoreLoading(false)
      }
      const runs = obsLoadedRunStats(list.traces)
      const windowLabel = ({'24h':t('trace_window_24h'),'7d':t('trace_window_7d'),
        '30d':t('trace_window_30d'),'all':t('trace_window_all')})[windowKey] ?? windowKey
      const costTiers = (cost?.key === windowKey && cost?.data) ? obsCostTiers(cost.data) : {tiers:[],unpriced:0,attempts:0,costKnown:0}
      const costLoading = !cost || cost.key !== windowKey
      const costError = cost?.key === windowKey ? cost.error : null
      const costStale = cost?.key === windowKey && cost.stale === true
      const costValue = costLoading ? '…'
        : costError ? '—'
        : costTiers.tiers.length === 0 ? '—'
        : h('span',{style:{display:'grid',gap:'3px'}},...costTiers.tiers.map(tier =>
            h('span',{key:tier.currency+'|'+tier.source,style:{display:'inline-flex',alignItems:'baseline',gap:'6px',flexWrap:'wrap'}},
              h('span',{style:{fontWeight:650,fontVariantNumeric:'tabular-nums'}},tier.currency+' '+obsFmtMoney(tier.amount)),
              h('span',{style:{fontSize:'12px',color:UI.text2,fontWeight:400}},obsCostSourceLabel(tier.source,t)))))
      // Closing the run detail must not trigger a list reload: the list's rows
      // are unchanged by opening/closing a detail drawer.
      const closeDrawer = () => { setSelected(null) }
      if (owner) return h('div',{style:{display:'grid',gap:'14px',padding:'16px',minWidth:0,overflowWrap:'anywhere'}},
        uiPageHeader({title:t('obs_header_title'),subtitle:t('obs_header_subtitle')}),
        uiErrorBox(t('obs_owner_required')),
        uiBtn(t('obs_retry'),() => { denied.current = false; setOwner(false) }))
      return h('div',{ref:hostRef,style:{display:'grid',gap:'14px',padding:'16px',minWidth:0,overflowWrap:'anywhere'}},
        h(TraceStyles),
        uiPageHeader({title:t('obs_header_title'),subtitle:t('obs_header_subtitle')}),
        h('div',{ref:listRef,tabIndex:-1,style:{display:'flex',alignItems:'center',gap:'8px',flexWrap:'wrap',outline:'none'}},
          uiSegmented({label:t('trace_result'),value:status,onChange:setStatus,options:[
            {value:'',label:t('trace_status_all')},
            {value:'running',label:t('trace_status_running')},
            {value:'completed',label:t('trace_status_completed')},
            {value:'failed',label:t('trace_status_failed')},
            {value:'cancelled',label:t('trace_status_cancelled')},
            {value:'incomplete',label:t('trace_status_incomplete')}]}),
          uiSegmented({label:t('trace_window'),value:windowKey,onChange:setWindowKey,options:[
            {value:'24h',label:t('trace_window_24h')},
            {value:'7d',label:t('trace_window_7d')},
            {value:'30d',label:t('trace_window_30d')},
            {value:'all',label:t('trace_window_all')}]}),
          sessionId ? uiSegmented({label:t('trace_scope'),value:scope,onChange:setScope,options:[
            {value:'all',label:t('trace_scope_all')},
            {value:'session',label:t('trace_scope_current')}]}) : null),
        uiMetrics([
          {key:'completed',label:t('obs_metric_completed'),
            value:uiFmtNum(runs.completed),
            hint:uiInterp(t('obs_loaded_runs'),{n:uiFmtNum(runs.total)}),
            title:uiInterp(t('obs_loaded_runs'),{n:uiFmtNum(runs.total)})},
          {key:'median',label:t('obs_metric_median'),
            value:runs.medianMs == null ? '—' : traceFmtMs(runs.medianMs),
            hint:uiInterp(t('obs_loaded_elapsed'),{n:uiFmtNum(runs.finiteCount)})},
          {key:'cost',label:t('obs_metric_cost'),
            value:costValue,
            hint:h('span',{style:{display:'inline-flex',alignItems:'center',gap:'8px',flexWrap:'wrap',minWidth:0}},
              h('span',null,costError ? costError : uiInterp(t('obs_cost_unpriced'),{n:uiFmtNum(costTiers.unpriced)})),
              costStale && h('span',{style:{fontSize:'12px',color:UI.warn}},t('obs_cost_stale')),
              h('span',{style:{fontSize:'12px',color:UI.text2}},
                uiInterp(t('obs_cost_meta'),{window:windowLabel, time: (cost?.key === windowKey && cost?.at) ? uiFmtTime(cost.at) : '—'})),
              uiBtn(t('obs_refresh_cost'),() => setCostRevision(n => n+1)))}]),
        // Same filter identity (status/window/scope/session): keep the loaded
        // rows visible. A manual/outer refresh only bumps the generation, so it
        // shows a small "Refreshing" note instead of unmounting the whole list.
        // A different filter is the only case that falls back to full loading.
        list.filter === filterKey
          ? h(React.Fragment,null,
              list.key !== listKey && uiLoading(t('refreshing')),
              h(TraceList,{t,list,facts,onOpen:setSelected,onLoadMore:loadMore,
                loadingMore:moreLoading,moreError,onRetry:() => setLocalRevision(v => v+1)}),
              loadedMoreRef.current && uiLoading(t('auto_refresh_paused')))
          : uiLoading(t('loading')),
        selected ? h(uiDetailDrawer,{open:true,onClose:closeDrawer,title:t('trace_run_title'),
            closeLabel:t('trace_drawer_close'),width:1120,fallbackFocusRef:listRef,hostRef},
            h(TraceDetail,{key:selected,traceId:selected,t,revision,setLastLoadedAt,onFacts:mergeFacts,onDenied:denyView}))
          : null)
    }
    function traceListQuery(status,windowKey,scope,sessionId) {
      const q = new URLSearchParams()
      q.set('window',windowKey)
      q.set('limit','50')
      if (status) q.set('status',status)
      if (scope === 'session' && sessionId) q.set('sessionId',sessionId)
      return q.toString()
    }
    function traceLatestVerdict(spans) {
      let verdict = null, at = -Infinity
      for (const span of spans ?? []) {
        if (span.kind !== 'review.result') continue
        const a = span.attributes && typeof span.attributes === 'object' ? span.attributes : {}
        if (typeof a.verdict !== 'string') continue
        const ts = span.startedMs ?? span.endedMs ?? 0
        if (ts >= at) { verdict = a.verdict; at = ts }
      }
      return verdict
    }
    function Dashboard({sessionId,t,subscribeLocale}) {
      const [view,setView] = useState('traces')
      const [sid,setSid] = useState(sessionId ?? ''), [version,setVersion] = useState('')
      const [days,setDays] = useState(7), [model,setModel] = useState('')
      const [offset,setOffset] = useState(0), [revision,setRevision] = useState(0)
      const [result,setResult] = useState(null), [extra,setExtra] = useState(null)
      const [lastLoadedAt,setLastLoadedAt] = useState(null)
      useEffect(() => {
        const off = subscribeLocale?.(() => setRevision(n => n+1))
        return () => { if (typeof off === 'function') off() }
      },[])
      const key = JSON.stringify([view,sid,version,days,model,offset,revision])
      const open = (id,v) => { setSid(id); setVersion(v ?? ''); setOffset(0); setView('timeline') }
      useEffect(() => {
        if (view === 'traces') return undefined
        const ac = new AbortController()
        let timer
        async function load() {
          try {
            const q = new URLSearchParams({from:String(Date.now()-days*86400000),offset:String(offset)})
            if (model) q.set('model',model)
            if (view === 'timeline' && sid) q.set('sessionId',sid)
            if (view === 'timeline' && version) q.set('version',String(version))
            const data = await get('/observability/'+view+'?'+q,ac.signal)
            if (!ac.signal.aborted) { setResult({key,data}); setLastLoadedAt(Date.now()) }
          } catch (error) { if (!ac.signal.aborted) setResult({key,error:error.message}) }
          if (!ac.signal.aborted && offset === 0) timer = setTimeout(load,8000)
        }
        load()
        return () => { ac.abort(); clearTimeout(timer) }
      },[key])
      // Older sibling records have session scope only. Never infer a tool
      // match from wall-clock proximity. Read only the owner summary routes.
      useEffect(() => {
        if (!sid || view !== 'timeline') return
        const ac = new AbortController(), suffix = '?sessionId='+encodeURIComponent(sid)
        Promise.all([
          get('/model-routing/state'+suffix+'&kind=shadow&limit=20',ac.signal).catch(() => null),
          get('/memory-status/session'+suffix,ac.signal).catch(() => null),
        ]).then(([routing,memory]) => {
          if (ac.signal.aborted) return
          const shadow = routing?.rows?.filter(r => r.kind === 'shadow').map(r => ({time:r.time,model:pair(r.proposed)})) ?? []
          const recall = memory?.events?.filter(r => r.tool === 'memory_search').slice(0,20).map(r => ({
            time:r.at,hits:r.hitCount,mode:['hybrid','semantic','keyword'].includes(r.mode) ? r.mode : '—',fallback:r.fallback })) ?? []
          setExtra({sid,shadow,recall})
        })
        return () => ac.abort()
      },[sid,view,revision])
      const data = result?.key === key && result.data
      const select = (label,value,choices,onChange) => h('label',{style:{display:'grid',gap:'4px',fontSize:'12px',color:UI.text2,minWidth:0,maxWidth:'100%'}},label,h('select',{value,style:{font:'inherit',fontSize:'13px',color:UI.text,background:UI.surface,border:'1px solid '+UI.borderStrong,borderRadius:'8px',minHeight:'36px',padding:'6px 10px',maxWidth:'100%'},
        onChange:e => {setOffset(0);onChange(e.target.value)}},choices.map(([v,name]) => h('option',{key:v,value:v},name))))
      return h('div',{style:{display:'grid',gap:'14px',padding:'16px',minWidth:0,overflowWrap:'anywhere'}},
        row(...[['traces',h('span',{style:{display:'inline-flex',alignItems:'center',gap:'5px'}},
            traceIcon('trace',{size:12,color:'currentColor'}),t('trace_tab'))],
          ['overview',t('overview')],['timeline',t('sessions')],['status',t('capture_status')]].map(([v,label]) =>
            uiBtn(label, () => {setOffset(0);setView(v)}, {active:view===v})),
          uiBtn(t('refresh'), () => setRevision(n=>n+1)),
          lastLoadedAt != null && h('span',{style:{fontSize:'12px',color:UI.text2}},
            uiInterp(t('updated_at'),{time:clock(lastLoadedAt)}))),
        view !== 'status' && view !== 'traces' && row(
          select(t('time'),days,[[1,t('range_24h')],[7,t('range_7d')],[30,t('range_30d')],[365,t('range_365d')]],setDays),
          view === 'overview' && select(t('model'),model,[['',t('all')],...[...new Set([...(data?.models ?? []),model].filter(Boolean))].map(m=>[m,m])],setModel),
          view === 'timeline' && model && uiBtn(uiInterp(t('clear_model_filter'),{model}),() => setModel('')),
          view === 'timeline' && sid && uiBtn(t('all_sessions'),() => open('',null)),
          view === 'timeline' && sessionId && sid !== sessionId && uiBtn(t('current_session'),() => open(sessionId,null)),
          view === 'timeline' && sid && select(t('session_format'),version,
            [['',t('auto')],...(data?.versions ?? []).map(r=>[r.version,uiInterp(t('version_tag'),{version:r.version})])],setVersion)),
        view === 'traces' ? h(TracesView,{t,sessionId,revision,setLastLoadedAt})
          : result?.key === key && result.error ? uiErrorBox(t('load_failed') + ' · ' + result.error)
            : !data ? uiLoading(t('loading')) : null,
        data && view === 'overview' && overview(data,t),
        data && view === 'status' && card(uiSectionTitle(t('capture_status')),
          row(
            h('div',{style:{minWidth:'64px',padding:'2px 0'}},
              uiStatusBadge(data.ready ? 'ok' : 'warn',t(data.ready ? 'connected' : 'connecting')),
              h('div',{style:{fontSize:'12px',color:UI.text2}},t('database'))),
            uiMetric(t('queued'),uiFmtNum(data.queued)),
            uiMetric(t('dropped'),uiFmtNum(data.dropped)),
            uiMetric(t('invalid'),uiFmtNum(data.invalid)),
            uiMetric(t('unknown_count'),uiFmtNum(data.unknown)),
            uiMetric(t('duplicates'),uiFmtNum(data.duplicate))),
          h('div',null,t('profile')+' · '+data.profile+'　'+t('host_sdk')+' · '+(data.hostVersion ?? t('unknown'))),
          h('div',null,t('since_start')+' · '+uiFmtDate(data.started)+'　'+t('last_write')+' · '+uiFmtDate(data.lastWrite)),
          h('div',null,uiInterp(t('retained_days'),{n:uiFmtNum(data.retentionDays)})+' · '+data.databasePath),
          data.error && uiErrorBox(String(data.error))),
        data && view === 'timeline' && h(React.Fragment,null,
          data.workflow && workflowPanel(data.workflow,open,t),
          data.liveContext !== undefined && contextPanel(data.liveContext,t),
          data.host && h('div',{style:{fontSize:'13px',color:UI.text2}},data.host.mode === 'history' ? t('showing_history') :
            uiInterp(t('host_summary'),{mode:data.host.mode === 'live' ? t('live') : t('checkpoint'),
              turns:uiFmtNum(data.host.turns),steps:uiFmtNum(data.host.steps),
              modelMs:uiFmtMs(data.host.llmMs),toolMs:uiFmtMs(data.host.toolMs)})),
          data.unlinked > 0 && h('div',{style:{fontSize:'13px'}},t('ui_unlinked')+' · '+uiFmtNum(data.unlinked)),
          data.children?.length > 0 && row(t('child_sessions'),...data.children.map(r =>
            uiBtn(data.sessionTitles?.[r.sid] ?? uiShortId(r.sid),()=>open(r.sid,r.version),{title:r.sid}))),
          timeline(data,open,t),
          (offset > 0 || data.more) && row(uiBtn(t('previous'),()=>setOffset(offset-100),{disabled:!offset}),
            uiBtn(t('next'),()=>setOffset(offset+100),{disabled:!data.more})),
          sid && extra?.sid === sid && (extra.shadow.length + extra.recall.length > 0) && h('details',null,
            h('summary',null,t('recent_plugin_activity')),
            extra.shadow.map((r,i)=>h('p',{key:'r'+i},uiFmtDate(r.time)+' · '+t('shadow_suggestion')+' · '+r.model)),
            extra.recall.map((r,i)=>h('p',{key:'m'+i},uiFmtDate(r.time)+' · '+uiInterp(t('recall_hits'),{n:uiFmtNum(r.hits)})+' · '+r.mode+
              (r.fallback === true ? ' · '+t('degraded') : ''))))),
        data?.coverage && h('small',null,uiInterp(t('history_coverage'),
          {since:uiFmtDate(data.coverage.since),through:uiFmtDate(data.coverage.through)})))
    }
    function apply(ctx) {
      ctx.effect(() => {
        const offEn = ctx.locale.register(NS,'en',en)
        const offZh = ctx.locale.register(NS,'zh',zh)
        return () => { offEn?.(); offZh?.() }
      }, 'observability: locale')
      const t = ctx.locale.bind(NS)
      const subscribeLocale = cb => typeof ctx.on === 'function' ? ctx.on('locale/change',cb) : undefined
      for (const name of ['conversation.view','settings.section']) {
        ctx.slots.inject(name,() => ctx.slots.register({name,id:'local-observability',order:48,label:()=>'Observability',locale:NS},
          props => h(Dashboard,{key:props?.sessionId ?? 'overview',sessionId:props?.sessionId,t,subscribeLocale})))
      }
    }
    return {
      inject:['slots','locale'],
      apply,
      // Pure helpers exported for synthetic contract tests (no rendering).
      obsHttpStatus, obsOwnerRequired, obsHidden, obsWindowMs, obsCostQuery,
      obsLoadedRunStats, obsFmtMoney, obsCostSourceLabel, obsCostTiers, obsSpansMore,
      obsAppendRunPage, obsTraceListError, obsTraceGridColumns,
      // Components exported so behavioral tests can render them against a
      // stateful hook harness + injectable fetch/document/clock (no DOM).
      get, TraceDetail, TracesView, Dashboard, workflowPanel, contextPanel, overview, repeatMetric, trendPanel,
    }
  },
})
