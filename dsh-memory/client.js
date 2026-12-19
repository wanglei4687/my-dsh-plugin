// DSH client artifact for @local/dsh-plugin-memory.
//
// Registers itself through the host's browser module loader (id = package
// name). The factory is side-effect free: it returns { inject, apply } and the
// host calls apply(ctx) with a client Cordis context. React comes from the
// host's browser module table; there is no JSX in this file.
window.__ModuleLoader__.load({
  id: '@local/dsh-plugin-memory',
  factory(require) {
    const React = require('react')
    const h = React.createElement
    const { useState, useEffect, useRef, useCallback } = React

    const NS = 'dsh-plugin-memory'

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

    // Local warning-tone variant of the kit's uiErrorBox (the kit ships no warn box).
    function uiWarnBox(text) {
      return h('div', {
        role: 'alert',
        style: {
          fontSize: '13px',
          color: UI.warn,
          padding: '8px 10px',
          borderRadius: '6px',
          border: '1px solid ' + UI.warn,
        },
      }, text)
    }

    const en = {
      panel_title: 'Memory Status',
      tab_label: 'Memory',
      refresh: 'Refresh',
      refreshing: 'Refreshing…',
      open_dashboard: 'Open dashboard',
      close_dashboard: 'Close dashboard',
      filter: 'Filter memories',
      project: 'Project',
      content: 'Content',
      tags: 'Tags',
      session: 'Session',
      created: 'Created',
      updated: 'Updated',
      expiry: 'Expiry / archive',
      expires_at: 'Expires at',
      archived_at: 'Archived at',
      source_message: 'Source message ID',
      by_project: 'By project',
      by_session: 'By session',
      time: 'Time',
      id: 'ID',
      operation: 'Operation',
      outcome: 'Outcome',
      mode: 'Retrieval mode',
      calls: 'Calls',
      p95: 'P95 (ms)',
      raw_json: 'Raw JSON',
      search_hits: 'Successful searches with hits',
      enabled: 'Memory',
      autoSave: 'Automatic writes',
      suggestSave: 'Review suggested saves',
      adaptiveRecall: 'Pressure-aware recall',
      autoRecall: 'Automatic recall',
      on: 'on',
      off: 'off',
      cannot_reach: 'Cannot reach DSH',
      sampled_at: 'Sampled at {time}',
      current_database: 'Current database',
      all_projects: 'All projects',
      total_memories: 'Total memories',
      active_memories: 'Active',
      archived_memories: 'Archived',
      global_memories: 'Global memories',
      project_memories: 'Project memories',
      last_content_update: 'Last content update',
      no_records: 'No records.',
      no_memories: 'No memories yet.',
      runtime_checks: 'Runtime checks',
      checks_all_passed: '{passed}/{total} checks passed',
      global_status: 'Global memory status',
      rel_just_now: 'just now',
      rel_min: '{n}m ago',
      rel_hour: '{n}h ago',
      rel_day: '{n}d ago',
      check_sqlite: 'SQLite',
      check_sqlite_vec: 'sqlite-vec',
      check_model: 'Model configuration',
      check_embedding: 'Embedding generation',
      model_details: 'Model details',
      provider: 'Provider',
      model: 'Model',
      configured_dimensions: 'Configured dimensions',
      stored_dimensions: 'Stored dimensions',
      stored_revision: 'Stored revision',
      observed_revision: 'Observed revision',
      provider_ollama: 'Ollama',
      provider_openai: 'OpenAI-compatible',
      summary_cannot_connect: 'Cannot connect to the memory database',
      summary_awaiting_init: 'Awaiting initialization',
      summary_schema_mismatch: 'Check storage schema / model configuration',
      summary_embedding_failed: 'Last embedding call failed',
      summary_unverified: 'Some checks are unverified',
      summary_readable: 'Memory database is readable',
      detail_connected: 'Connected',
      detail_installed: 'Installed · {version}',
      detail_matches: 'Matches stored metadata',
      detail_last_ok: 'Last call succeeded',
      reason_connect_failed: 'Connection failed',
      reason_read_failed: 'Read failed',
      reason_no_connection: 'Unavailable without a connection',
      reason_sqlite_vec_missing: 'sqlite-vec extension not installed',
      reason_metadata_missing: 'Model metadata missing',
      reason_config_mismatch: 'Configured and stored values differ',
      reason_revision_unverified: 'Revision unavailable for comparison',
      reason_no_calls: 'No calls recorded',
      reason_timeout: 'Timed out',
      reason_upstream_error: 'Upstream error',
      reason_request_rejected: 'Request rejected',
      reason_dimension_mismatch: 'Dimension mismatch',
      reason_request_failed: 'Request failed',
      field_model: 'model',
      field_dimensions: 'dimensions',
      field_revision: 'revision',
      this_conversation: 'This conversation',
      memories_saved_here: 'Memories saved here',
      memory_tool_calls: 'Recent tool calls (capped at 50)',
      last_activity: 'Last activity',
      last_search: 'Last search',
      no_searches_yet: 'No searches yet this conversation',
      last_search_summary: 'Last search: {mode} · {n} hits (project {p} · global {g}) · {time}',
      top_hits: 'Top hits',
      scope_global: 'Global',
      scope_project: 'Project',
      matchedBy_keyword: 'keyword',
      matchedBy_semantic: 'semantic',
      matchedBy_both: 'keyword + semantic',
      hit_score: 'score',
      hit_source: 'source',
      recent_activity: 'Recent activity',
      no_activity: 'No memory activity in this conversation yet.',
      saved_id: 'Saved · ID {id}',
      updated_id: 'Updated · ID {id}',
      deleted: 'Deleted',
      hits: '{count} hits',
      mode_hybrid: 'hybrid',
      mode_semantic: 'semantic',
      mode_keyword: 'keyword',
      fell_back: '(embedding unavailable, fell back)',
      outcome_ok: 'OK',
      event_reason_embedding_failed: 'Embedding failed',
      event_reason_not_found: 'Not found',
      event_reason_conflict: 'Already exists',
      event_reason_project_unresolved: 'Project unresolved',
      event_reason_invalid_args: 'Invalid arguments',
      event_reason_unknown: 'Error',
      hint_cannot_connect: "Check the database path and file permissions.",
      hint_awaiting_init: 'The plugin initializes the database on startup.',
      last_successful_read: 'Last successful read at {time}',
      conflict_review: 'Compare conflicts',
      conflict_key: 'Shared key across separate histories. Rollback cannot replace an independent record.',
      conflict_lineage: 'Multiple active versions. Verify which version to keep before requesting a rollback.',
      conflict_missing: 'Outside loaded records',
      conflict_open: 'Open record',
      "conflict_members": "More members",
      "usage_hits": "Times retrieved",
      "usage_used": "Owner-confirmed uses",
      "usage_confirm": "Confirm use of latest result",
      "usage_runtime": "This run only, since {time}. Counts reset on eviction.",
      "usage_unknown": "No retained search history",
      "expiry_review": "Review retention",
      "expiry_hint": "Expires within 14 days. Review whether to keep it.",
      "age_hint": "Unchanged for 90 days with no retained confirmation. Review whether it still applies.",
      "usage_stale": "This record or comparison changed. Refresh and try again.",
      conflict_more: 'Show more groups',
      conflict_groups: 'Conflict groups',
      conflict_hint: 'Review {count} groups with competing versions or shared keys before archiving any record.',
      owner_required: 'Owner access required',
      search_loaded: 'Search loaded records',
      search_placeholder: 'Content, tags, source, session, project, or ID',
      loaded_records: 'Loaded {loaded} of {limit} record limit',
      matching_records: '{matching} matching · {loaded} loaded',
      no_matching_loaded: 'No matching loaded records.',
      no_matches: 'No matching records.',
      no_activity_scope: 'No activity in this scope.',
      search_counts: '{matching} matching · {loaded} loaded · {total} total',
      partial_sample: 'Partial sample — loaded {loaded} of {total}',
      scope_all: 'Project + global',
      scope_all_projects: 'All projects',
      project_filter: 'Project',
      status_all: 'All states',
      expired_only: 'Expired',
      active_only: 'Active',
      archived_only: 'Archived',
      record_detail: 'Memory detail',
      'record_kind': 'Record type',
      'record_key': 'Rule or fact key',
      'record_pin': 'Pin status',
      'record_pinned': 'Pinned',
      'record_unpinned': 'Unpinned',
      record_scope: 'Scope',
      record_status: 'Status',
      project_key: 'Project key',
      close: 'Close',
      retry: 'Retry',
      selection_cleared: 'Selection cleared — the record is no longer in the loaded view.',
      loading: 'Loading memories…',
      load_failed: 'Could not load memories',
      refresh_failed: 'Refresh failed; showing the last successful data',
      stale: 'Data may be stale',
      recent_recall: 'Recent recall',
      no_session: 'No conversation is selected.',
      health: 'Health',
      raw_identifiers: 'Identifiers and source',
      phase2_server_search: 'Search covers only the records loaded by this page.',
      controls: 'Memory controls',
      controls_hint: 'Policy permissions; not evidence a save or recall ran.',
      allowed: 'allowed',
      not_allowed: 'not allowed',
      unknown: 'Unknown',
      history_note: 'Activity history is bounded and process-local; it resets on restart.',
    }

    const CHECK_NAMES = ['check_sqlite', 'check_sqlite_vec', 'check_model', 'check_embedding']

    async function fetchJson(url, options) {
      const res = await fetch(url, options)
      if (!res.ok) {
        const error = new Error(`HTTP ${res.status}`)
        error.status = res.status
        throw error
      }
      return res.json()
    }

    // ---- Phase 1 record helpers (pure; exposed via __test for contract tests) ----

    const RECORD_LIMIT = 2000
    const STALE_MS = 5 * 60 * 1000

    function uiPreview(text, n) {
      const s = typeof text === 'string' ? text : ''
      const chars = [...s]
      const max = n ?? 120
      return chars.length <= max ? s : chars.slice(0, max - 1).join('') + '…'
    }

    // Legacy hosts only support local expansion.
    function conflictReview(data, t, open, limit, more, members, busy) {
      const groups = data?.conflictGroups
      if (!Array.isArray(groups) || !groups.length) return null
      const loaded = new Set((data.memories ?? []).map(r=>r.id))
      const projects = projectIndex(data.byProject)
      return h('details',{style:{minWidth:0,overflowWrap:'anywhere'}},
        h('summary',{style:{cursor:'pointer',color:UI.warn}},t('conflict_review')+' · '+groups.length+(data.conflictTotal != null ? ' / '+data.conflictTotal : '')),
        groups.slice(0,limit).map(group=>{
          const first=group[0]
          if (!first) return null
          const scope=first.projectKey ? projects[first.projectKey]?.short ?? first.projectKey :
            first.projectKey === null ? t('scope_global') : '—'
          return h('section',{key:JSON.stringify([first.reason,group.map(m=>m.id)]),
            style:{padding:'12px 0',borderBottom:'1px solid '+UI.border}},
            h('strong',{translate:'no'},[scope,first.recordKey].filter(Boolean).join(' · ')),
            h('p',null,first.reason==='key'?t('conflict_key'):first.reason==='lineage'?t('conflict_lineage'):t('conflict_groups')),
            group.map(m=>h('div',{key:m.id,style:{display:'flex',flexWrap:'wrap',alignItems:'center',gap:'8px',marginBottom:'8px'}},
              h('span',{translate:'no',style:{flex:'1 1 240px',minWidth:0}},'#'+m.id+' · '+m.content),
              (loaded.has(m.id) || data.conflictTotal != null) ? uiBtn(t('conflict_open')+' #'+m.id,()=>open(m.id),{disabled:busy}) :
                h('span',null,t('conflict_missing')))),
            group.at(-1)?.more && uiBtn(t('conflict_members'),()=>members(group),{disabled:busy}))
        }),
        (groups.length>limit || data.conflictNext != null) && uiBtn(t('conflict_more'),more,{disabled:busy}))
    }

    // A record is archived when archivedAt is set or its expiry has passed.
    function recordArchived(record, sampledAt) {
      if (record?.archivedAt) return true
      if (record?.expiresAt && sampledAt && record.expiresAt <= sampledAt) return true
      return false
    }

    function isStale(sampledAt, now) {
      if (!sampledAt) return false
      const d = new Date(sampledAt)
      if (Number.isNaN(d.getTime())) return false
      return (now ?? Date.now()) - d.getTime() > STALE_MS
    }

    // Search across already-loaded records only: content, tags, id, sessionId,
    // sourceMessageId, projectKey. scope = 'all'|'project'|'global';
    // status = 'all'|'active'|'manual'|'expired'|'archived'; project = a specific projectKey or
    // ''/null for any. Missing fields never fabricate a match.
    function filterRecords(records, opts) {
      const list = Array.isArray(records) ? records : []
      const q = (opts?.query ?? '').trim().toLowerCase()
      const scope = opts?.scope ?? 'all'
      const status = opts?.status ?? 'all'
      const sampledAt = opts?.sampledAt ?? null
      const project = opts?.project ?? null
      const projIndex = opts?.projectIndex ?? null
      return list.filter(record => {
        if (!record || typeof record !== 'object') return false
        const isProject = !!record.projectKey
        if (scope === 'project' && !isProject) return false
        if (scope === 'global' && isProject) return false
        if (project && record.projectKey !== project) return false
        const archived = recordArchived(record, sampledAt)
        if (status === 'review' && (!record.review || archived)) return false
        if (status === 'active' && archived) return false
        if (status === 'archived' && !archived) return false
        if (status === 'manual' && !record.archivedAt) return false
        if (status === 'expired' && (!archived || record.archivedAt)) return false
        if (q) {
          const proj = record.projectKey ? (projIndex?.[record.projectKey] ?? null) : null
          const hay = [
            record.content,
            Array.isArray(record.tags) ? record.tags.join(' ') : record.tags,
            record.id,
            record.sessionId,
            record.sourceMessageId,
            record.projectKey,
            proj?.short,
            proj ? proj.paths.join(' ') : null,
          ].filter(v => v != null).map(v => String(v).toLowerCase()).join('\n')
          if (!hay.includes(q)) return false
        }
        return true
      })
    }

    // Build a project index from the inventory's byProject entries. A single
    // projectKey may carry several paths (same repo mounted at multiple roots);
    // preserve every path rather than last-wins. Produces:
    //   { [projectKey]: { paths: [allPaths], short: disambiguatedShortLabel } }
    // Duplicate basenames across DIFFERENT keys get a `basename (projectKey)`
    // suffix so two same-named repos stay distinguishable.
    function projectIndex(byProject) {
      const list = Array.isArray(byProject) ? byProject : []
      const groups = new Map()
      for (const p of list) {
        if (!p || p.projectKey == null) continue
        if (!groups.has(p.projectKey)) groups.set(p.projectKey, [])
        const paths = groups.get(p.projectKey)
        if (p.path && !paths.includes(p.path)) paths.push(p.path)
      }
      const basenameOf = path => {
        const segs = String(path ?? '').split(/[\\/]+/).filter(Boolean)
        return segs.length ? segs[segs.length - 1] : ''
      }
      const entries = [...groups.entries()].map(([key, paths]) => ({
        key, paths,
        basenames: paths.map(basenameOf).filter(Boolean),
      }))
      const basenameOwners = new Map()
      for (const e of entries) for (const b of e.basenames) {
        if (!basenameOwners.has(b)) basenameOwners.set(b, new Set())
        basenameOwners.get(b).add(e.key)
      }
      const out = {}
      for (const e of entries) {
        const base = e.basenames[0] || e.key
        const collides = e.basenames.some(b => (basenameOwners.get(b)?.size ?? 0) > 1)
        out[e.key] = { paths: e.paths, short: collides ? base + ' (' + e.key + ')' : base }
      }
      return out
    }

    function apply(ctx) {
      ctx.effect(() => {
        const controller = new AbortController()
        const unregister = ctx.locale.register(NS, 'en', en)
        let unregisterChinese
        fetch('/memory-status/locale/zh', { signal: controller.signal })
          .then(response => response.ok ? response.json() : null)
          .then(labels => {
            if (labels && !controller.signal.aborted) unregisterChinese = ctx.locale.register(NS, 'zh', labels)
          })
          .catch(() => {})
        return () => {
          controller.abort()
          unregisterChinese?.()
          unregister?.()
        }
      }, 'memory: locale')
      const t = ctx.locale.bind(NS)

      function useLocaleTick() {
        const [, setTick] = useState(0)
        useEffect(() => {
          if (typeof ctx.on !== 'function') return undefined
          const off = ctx.on('locale/change', () => setTick(x => x + 1))
          return () => { if (typeof off === 'function') off() }
        }, [])
      }

      function statusGlyph(status) {
        if (status === 'ok') return '✓'
        if (status === 'fail') return '✗'
        return '?'
      }
      function summaryGlyph(code) {
        if (code === 'readable') return { g: '✓', c: UI.ok }
        if (code === 'cannot_connect' || code === 'schema_mismatch' || code === 'embedding_failed') {
          return { g: '✗', c: UI.fail }
        }
        return { g: '?', c: UI.warn }
      }
      function summaryHint(code) {
        if (code === 'cannot_connect') return t('hint_cannot_connect')
        if (code === 'awaiting_init') return t('hint_awaiting_init')
        return null
      }

      function checkDetailText(c, idx) {
        if (c.status === 'ok') {
          if (idx === 0) return t('detail_connected')
          if (idx === 1) return uiInterp(t('detail_installed'), { version: c.version ?? '' })
          if (idx === 2) return t('detail_matches')
          return t('detail_last_ok')
        }
        if (c.status === 'fail') {
          const base = t('reason_' + (c.reasonCode ?? 'request_failed'))
          if (c.fields && c.fields.length) {
            return base + ' · ' + c.fields.map(f => t('field_' + f)).join(', ')
          }
          return base
        }
        return t('reason_' + (c.reasonCode ?? 'no_connection'))
      }

      function renderCheck(c, idx) {
        const glyph = statusGlyph(c.status)
        const color = uiStatusColor(c.status)
        return h('div', {
          key: CHECK_NAMES[idx],
          style: { padding: '6px 0', borderBottom: '1px solid rgba(128,128,128,.18)' },
        },
          h('div', { style: { display: 'flex', alignItems: 'center', gap: '8px', fontSize: '13px' } },
            h('span', { style: { color, width: '14px', textAlign: 'center', fontWeight: 600 } }, glyph),
            h('span', { style: { fontWeight: 500 } }, t(CHECK_NAMES[idx])),
            c.observedAt
              ? h('span', { style: { marginLeft: 'auto', fontSize: '12px', opacity: .55 } }, uiFmtTime(c.observedAt))
              : null,
          ),
          h('div', { style: { fontSize: '12px', opacity: .7, paddingLeft: '22px', marginTop: '2px' } },
            checkDetailText(c, idx),
          ),
        )
      }

      function modelRow(label, value, diff) {
        return h('div', { style: { display: 'flex', justifyContent: 'space-between', gap: '16px', fontSize: '12px' } },
          h('span', { style: { opacity: .7, whiteSpace: 'nowrap' } }, label),
          h('span', { style: { wordBreak: 'break-all', textAlign: 'right', color: diff ? UI.warn : undefined } }, value),
        )
      }

      function renderModelDetails(model, expanded, toggle) {
        const providerLabel = model.provider === 'ollama' ? t('provider_ollama') : t('provider_openai')
        const configuredDims = model.configuredDimensions ?? '—'
        const storedDims = model.storedDimensions ?? '—'
        const dimsDiffer = model.storedDimensions != null && Number(model.storedDimensions) !== Number(model.configuredDimensions)
        const modelDiffer = model.storedModel != null && model.storedModel !== model.configuredModel
        const revisionDiffer = model.storedRevision != null && model.observedRevision != null && model.storedRevision !== model.observedRevision

        return h('div', { style: { borderTop: '1px solid ' + UI.border, paddingTop: '8px' } },
          uiBtn((expanded ? '▾ ' : '▸ ') + t('model_details'), toggle, {
            style: { border: 'none', padding: '4px 0', fontWeight: 600, fontSize: '13px' },
          }),
          expanded
            ? h('div', { style: { marginTop: '6px', display: 'flex', flexDirection: 'column', gap: '4px' } },
                modelRow(t('provider'), providerLabel, false),
                modelRow(t('model'), String(model.configuredModel ?? '—'), modelDiffer),
                modelRow(t('configured_dimensions'), String(configuredDims), dimsDiffer),
                modelRow(t('stored_dimensions'), String(storedDims), dimsDiffer),
                modelRow(t('stored_revision'), model.storedRevision ?? '—', revisionDiffer),
                modelRow(t('observed_revision'), model.observedRevision ?? '—', revisionDiffer),
              )
            : null,
        )
      }

      function modeLabel(mode) {
        if (mode === 'hybrid' || mode === 'semantic' || mode === 'keyword') return t('mode_' + mode)
        // An unavailable mode is "Unknown" (design §4): never omit mode evidence.
        return t('unknown')
      }

      function eventOutcome(ev) {
        if (ev.outcome === 'failed') {
          const reason = 'event_reason_' + (ev.reasonCode ?? 'unknown')
          return h('span', { style: { color: UI.fail } }, '✗ ' + t(reason))
        }
        if (ev.tool === 'memory_search') {
          const mode = modeLabel(ev.mode)
          const suffix = mode
            ? ' · ' + mode + (ev.fallback === true ? ' ' + t('fell_back') : '')
            : ''
          return h('span', null,
            h('span', { style: { color: UI.ok } }, '✓ '),
            uiInterp(t('hits'), { count: ev.hitCount ?? 0 }),
            suffix
              ? h('span', { style: { opacity: .6, fontSize: '12px' } }, suffix)
              : null,
          )
        }
        let text
        if (ev.tool === 'memory_save') text = `${ev.action ?? 'saved'} · ID ${ev.memoryId ?? '?'}`
        else if (ev.tool === 'memory_update') text = uiInterp(t('updated_id'), { id: ev.memoryId ?? '?' })
        else if (ev.tool === 'memory_delete') text = t('deleted')
        else text = t('outcome_ok')
        return h('span', null, h('span', { style: { color: UI.ok } }, '✓ '), text)
      }

      function scopeLabel(scope) {
        if (scope === 'project') return t('scope_project')
        if (scope === 'global') return t('scope_global')
        return scope ?? ''
      }

      function matchedByLabel(matchedBy) {
        const m = Array.isArray(matchedBy) ? matchedBy : []
        const hasKeyword = m.includes('keyword')
        const hasVector = m.includes('vector')
        if (hasKeyword && hasVector) return t('matchedBy_both')
        if (hasVector) return t('matchedBy_semantic')
        if (hasKeyword) return t('matchedBy_keyword')
        return ''
      }

      function hitScoreLabel(score) {
        return Number.isFinite(score) ? Number(score).toFixed(4) : 'n/a'
      }

      function LastSearch({ ls }) {
        const [expanded, setExpanded] = useState(false)
        if (!ls) {
          return h('div', { style: { fontSize: '13px', color: UI.text2, padding: '2px 0' } }, t('no_searches_yet'))
        }
        if (ls.outcome !== 'ok') {
          const reason = t('event_reason_' + (ls.reasonCode ?? 'unknown'))
          return h('div', { style: { fontSize: '13px' } },
            h('span', { style: { color: UI.fail, fontWeight: 600 } }, '✗ '),
            t('last_search') + ' · ' + reason,
          )
        }
        const text = uiInterp(t('last_search_summary'), {
          mode: modeLabel(ls.mode),
          n: uiFmtNum(ls.hitCount),
          p: uiFmtNum(ls.projectHits),
          g: uiFmtNum(ls.globalHits),
          time: uiFmtTime(ls.at),
        })
        const topHits = Array.isArray(ls.topHits) ? ls.topHits : []
        const rows = topHits.map(th => {
          const line = [scopeLabel(th.scope), th.preview, matchedByLabel(th.matchedBy)].filter(Boolean).join(' · ')
          return h('div', {
            key: th.id,
            style: { fontSize: '12px', opacity: .8, padding: '2px 0 2px 10px', borderLeft: '2px solid rgba(128,128,128,.3)' },
          },
            h('div', null, line),
            expanded
              ? h('div', { style: { fontSize: '12px', opacity: .6, fontFamily: 'monospace', marginTop: '1px' } },
                  `${t('id')} ${th.id} · ${t('hit_score')} ${hitScoreLabel(th.score)} · ${t('hit_source')} ${th.sourceMessageId ?? '—'}`)
              : null,
          )
        })
        return h('div', { style: { fontSize: '13px' } },
          h('div', null,
            text + (ls.fallback === true ? ' ' + t('fell_back') : ''),
            topHits.length
              ? uiBtn((expanded ? '▾ ' : '▸ ') + t('top_hits'), () => setExpanded(e => !e), {
                  style: { border: 'none', padding: '0 6px', marginLeft: '6px', fontSize: '12px' },
                })
              : null,
          ),
          rows,
        )
      }

      function renderEvents(events) {
        const list = Array.isArray(events) ? events : []
        if (list.length === 0) {
          return h('div', { style: { fontSize: '13px', opacity: .7, padding: '8px 0' } }, t('no_activity'))
        }
        const relLabels = {
          justNow: t('rel_just_now'),
          min: t('rel_min'),
          hour: t('rel_hour'),
          day: t('rel_day'),
        }
        return h('div', { style: { display: 'flex', flexDirection: 'column' } },
          list.map((ev, i) => h('div', {
            key: i,
            style: { display: 'flex', gap: '12px', alignItems: 'baseline', fontSize: '12px', padding: '4px 0' },
          },
            h('span', {
              title: uiFmtDate(ev.at),
              style: { opacity: .6, whiteSpace: 'nowrap', fontVariantNumeric: 'tabular-nums' },
            }, uiFmtRelative(ev.at, relLabels)),
            h('span', { style: { fontFamily: 'monospace' } }, ev.tool),
            eventOutcome(ev),
          )),
        )
      }

      // ---- StatusBody: shared between the main panel and the conversation tab ----
      // Renders the summary line, counts, checks, and model details for a
      // snapshot. It never navigates; it only paints whatever `snap` holds.

      function StatusBody({ snap, error, expanded, setExpanded }) {
        const code = snap?.summary ?? null
        const inventory = snap?.inventory ?? null
        const checks = Array.isArray(snap?.checks) ? snap.checks : []
        const model = snap?.model ?? null
        const modelNeedsAttention = checks.some(c => c?.reasonCode === 'config_mismatch' || c?.reasonCode === 'revision_unverified')
        const showModel = expanded || modelNeedsAttention
        const checksAllOk = checks.length > 0 && checks.every(c => c?.status === 'ok')
        const sg = summaryGlyph(code)

        return h('div', { style: { display: 'flex', flexDirection: 'column', gap: '14px' } },
          error
            ? uiErrorBox(
                t('cannot_reach') +
                  (snap ? ' · ' + uiInterp(t('last_successful_read'), { time: uiFmtTime(snap.sampledAt) }) : '') +
                  ' · ' + error,
              )
            : null,

          code
            ? h('div', { style: { display: 'flex', alignItems: 'flex-start', gap: '8px', fontSize: '14px' } },
                h('span', { style: { color: sg.c, fontWeight: 600 } }, sg.g),
                h('div', null,
                  h('div', { style: { fontWeight: 600 } }, t('summary_' + code)),
                  summaryHint(code)
                    ? h('div', { style: { fontSize: '12px', opacity: .7, marginTop: '2px' } }, summaryHint(code))
                    : null,
                ),
              )
            : null,

          inventory
            ? h('div', { style: { display: 'flex', gap: '32px', flexWrap: 'wrap' } },
                uiMetric(t('total_memories'), inventory.total),
                uiMetric(t('global_memories'), inventory.global),
                uiMetric(t('project_memories'), inventory.project),
                uiMetric(t('active_memories'), inventory.active),
                uiMetric(t('archived_memories'), inventory.archivedOnly ?? inventory.archived),
                inventory.expired != null && uiMetric(t('expired_only'), inventory.expired),
              )
            : null,

          inventory
            ? h('div', { style: { fontSize: '13px' } },
                h('span', { style: { opacity: .7 } }, t('last_content_update') + ': '),
                h('span', null, inventory.lastUpdatedAt ? uiFmtDate(inventory.lastUpdatedAt) : t('no_records')),
              )
            : null,

          inventory && inventory.total === 0
            ? h('div', { style: { fontSize: '13px', opacity: .7 } }, t('no_memories'))
            : null,

          Array.isArray(snap?.conflictGroups) && snap.conflictGroups.length
            ? uiWarnBox(t('conflict_groups') + ' · ' + uiInterp(t('conflict_hint'), { count: snap.conflictTotal ?? snap.conflictGroups.length }))
            : null,

          checksAllOk
            ? h('details', { style: { marginTop: '6px' } },
                h('summary', { style: { fontSize: '13px', fontWeight: 600, cursor: 'pointer' } },
                  h('span', { style: { display: 'inline-flex', alignItems: 'center', gap: '6px', marginLeft: '4px' } },
                    uiStatusDot('ok'),
                    h('span', null, uiInterp(t('checks_all_passed'), { passed: checks.length, total: checks.length })),
                  ),
                ),
                h('div', { style: { marginTop: '6px' } }, checks.map((c, i) => renderCheck(c, i))),
              )
            : h('div', null,
                h('div', { style: { fontWeight: 600, fontSize: '13px', marginTop: '6px' } }, t('runtime_checks')),
                checks.map((c, i) => renderCheck(c, i)),
              ),

          model ? renderModelDetails(model, showModel, () => setExpanded(e => !e)) : null,
        )
      }

      // ---- record detail body (labels localized; user data rendered verbatim) ----

      function detailField(label, value, opts) {
        const o = opts || {}
        return h('div', { style: { display: 'grid', gap: '3px', minWidth: 0 } },
          h('div', { style: { fontSize: '12px', color: UI.text2 } }, label),
          h('div', {
            // User data (ids, keys, paths, sessions, sources) must not be auto-
            // translated by the browser (§12): preserve identifiers verbatim.
            translate: o.noTranslate ? 'no' : undefined,
            style: {
              fontSize: o.mono ? '13px' : '14px',
              lineHeight: 1.5,
              overflowWrap: 'anywhere',
              fontFamily: o.mono ? UI_MONO : undefined,
            },
          }, value == null || value === '' ? '—' : value))
      }

      function renderRecordDetail(record, data, confirm, busy, issue) {
        if (!record) return null
        const titles = data?.sessionTitles ?? {}
        const paths = {}
        for (const p of (Array.isArray(data?.byProject) ? data.byProject : [])) {
          if (p?.projectKey == null) continue
          if (!Array.isArray(paths[p.projectKey])) paths[p.projectKey] = []
          if (p.path && !paths[p.projectKey].includes(p.path)) paths[p.projectKey].push(p.path)
        }
        const scope = record.projectKey ? 'project' : 'global'
        const archived = recordArchived(record, data?.sampledAt)
        const tags = Array.isArray(record.tags) ? record.tags : []

        return h('div', { style: { display: 'flex', flexDirection: 'column', gap: '18px' } },
          h('div', null,
            h('div', { style: { fontSize: '12px', color: UI.text2, marginBottom: '6px' } }, t('content')),
            h('div', { style: { fontSize: '15px', lineHeight: 1.55, whiteSpace: 'pre-wrap', overflowWrap: 'anywhere' }, translate: 'no' },
              record.content ?? '—'),
          ),
          h('div', null,
            h('div', { style: { fontSize: '12px', color: UI.text2, marginBottom: '6px' } }, t('tags')),
            tags.length
              ? h('div', { style: { display: 'flex', flexWrap: 'wrap', gap: '6px' }, translate: 'no' },
                  tags.map(tag => h(React.Fragment, { key: tag }, uiChip(tag))))
              : h('div', { style: { fontSize: '13px', opacity: .6 } }, '—'),
          ),
          h('div', { style: { display: 'flex', flexWrap: 'wrap', gap: '16px' } },
            detailField(t('record_scope'), scopeLabel(scope)),
            record.kind && detailField(t('record_kind'), record.kind, {noTranslate:true}),
            record.recordKey && detailField(t('record_key'), record.recordKey, {mono:true,noTranslate:true}),
            record.kind === 'directive' && record.pinned != null &&
              detailField(t('record_pin'), record.pinned ? t('record_pinned') : t('record_unpinned')),
            detailField(t('record_status'), record.archivedAt ? t('archived_only') : archived ? t('expired_only') : t('active_only')),
          ),
          data.usageSince && h('section',{style:{display:'grid',gap:'8px'}},
            h('small',null,uiInterp(t('usage_runtime'),{time:uiFmtTime(data.usageSince)})),
            record.usage ? h('div',null,t('usage_hits')+' · '+record.usage.retrieved+' · '+t('usage_used')+' · '+record.usage.confirmed)
              : h('small',null,t('usage_unknown')),
            record.review && uiWarnBox(record.expiresAt ? t('expiry_hint') : t('age_hint')),
            record.usage?.receipt && !archived && uiBtn(t('usage_confirm'),()=>confirm(record),{disabled:busy}),
            issue && uiErrorBox(issue)),
          h('div', null,
            h('div', { style: { fontSize: '12px', color: UI.text2, marginBottom: '6px', fontWeight: 600 } }, t('raw_identifiers')),
            h('div', { style: { display: 'flex', flexDirection: 'column', gap: '8px' } },
              detailField(t('id'), String(record.id ?? '—'), { mono: true, noTranslate: true }),
              detailField(t('project_key'), record.projectKey ?? '—', { mono: true, noTranslate: true }),
              record.projectKey && paths[record.projectKey]?.length
                ? detailField(t('project'), paths[record.projectKey].join('\n'), { mono: true, noTranslate: true })
                : null,
              detailField(t('session'), record.sessionId ? uiSessionCell(record.sessionId, titles) : '—', { noTranslate: true }),
              detailField(t('source_message'), record.sourceMessageId ?? '—', { mono: true, noTranslate: true }),
            ),
          ),
          h('div', { style: { borderTop: '1px solid ' + UI.border, paddingTop: '12px', display: 'flex', flexWrap: 'wrap', gap: '16px' } },
            detailField(t('created'), record.createdAt ? uiFmtDate(record.createdAt) : '—'),
            detailField(t('updated'), record.updatedAt ? uiFmtDate(record.updatedAt) : '—'),
            detailField(t('expires_at'), record.expiresAt ? uiFmtDate(record.expiresAt) : '—'),
            detailField(t('archived_at'), record.archivedAt ? uiFmtDate(record.archivedAt) : '—'),
          ),
        )
      }

      // ---- read-only policy controls (from /memory-status/web.controls) ----

      function renderControls(controls) {
        const c = controls ?? {}
        const onOff = (v) => (v === true ? t('on') : v === false ? t('off') : '—')
        const allow = (v) => (v === true ? t('allowed') : v === false ? t('not_allowed') : '—')
        const row = (label, value) => h('div', {
          style: { display: 'flex', justifyContent: 'space-between', alignItems: 'baseline', gap: '16px', fontSize: '13px', padding: '6px 0' },
        },
          h('span', { style: { color: UI.text2 } }, label),
          h('span', { style: { fontWeight: 600, whiteSpace: 'nowrap' } }, value))
        return h('div', { style: { display: 'flex', flexDirection: 'column', gap: '4px' } },
          h('div', { style: { fontSize: '12px', color: UI.text2, lineHeight: 1.5 } }, t('controls_hint')),
          row(t('enabled'), onOff(c.enabled)),
          row(t('autoSave'), onOff(c.autoSave)),
          row(t('suggestSave'), onOff(c.suggestSave)),
          row(t('adaptiveRecall'), onOff(c.adaptiveRecall)),
          row(t('autoRecall'), allow(c.autoRecall)),
        )
      }

      function Dashboard() {
        const openPage = () => {
          if (typeof window.open !== 'function') return
          window.open('/memory-status/dashboard', '_blank', 'noopener,noreferrer')
        }
        return h('section', null,
          uiBtn(t('open_dashboard'), openPage))
      }

      // ---- StatusPage (main panel, reached from the sidebar) ----

      function StatusPage() {
        useLocaleTick()
        const [data, setData] = useState(null)
        const [loading, setLoading] = useState(true)
        const [error, setError] = useState(null)
        const [ownerDenied, setOwnerDenied] = useState(false)
        const [groupLimit,setGroupLimit] = useState(10)
        const [scope, setScope] = useState('all')
        const [status, setStatus] = useState('all')
        const [project, setProject] = useState('')
        const [query, setQuery] = useState('')
        const [selectedId, setSelectedId] = useState(null)
        const [notice, setNotice] = useState('')
        const [expanded, setExpanded] = useState(false)
        const abortRef = useRef(null)
        const listRef = useRef(null)
        const hostRef = useRef(null)

        const load = useCallback(async (request) => {
          abortRef.current?.abort()
          const controller = new AbortController()
          abortRef.current = controller
          setLoading(true)
          try {
            const extra = typeof request?.applyResult === 'function'
            const res = await fetchJson(extra ? request.path : '/memory-status/web?limit=' + RECORD_LIMIT,
              { ...request?.options, signal: controller.signal })
            if (controller.signal.aborted) return
            if (extra) request.applyResult(res)
            else {
              setGroupLimit(10)
              setData(res)
            }
            setError(null)
            setOwnerDenied(false)
          } catch (err) {
            if (controller.signal.aborted || err?.name === 'AbortError') return
            if (err?.status === 401 || err?.status === 403) {
              setOwnerDenied(true)
              setData(null)
              setError(null)
              setSelectedId(null)
              setNotice('')
            } else {
              setError(request?.applyResult && [404,409].includes(err.status) ? t('usage_stale') : String(err?.message ?? err))
            }
          } finally {
            if (!controller.signal.aborted) setLoading(false)
          }
        }, [t])

        useEffect(() => { load(); return () => abortRef.current?.abort() }, [load])

        function moreGroups() {
          const offset = data.conflictNext
          if (offset == null) return setGroupLimit(n=>n+10)
          load({path:'/memory-status/conflicts?offset='+offset,applyResult(page) {
            if (page.conflictTotal !== data.conflictTotal) throw Object.assign(Error(),{status:409})
            setData({...data,...page,conflictGroups:[...data.conflictGroups,...page.conflictGroups]})
            setGroupLimit(n=>n+10)
          }})
        }
        function moreMembers(group) {
          const first = group[0]
          load({path:'/memory-status/conflicts?anchor='+first.id+'&reason='+first.reason+'&after='+group.at(-1).id,
            applyResult(page) {
              setData({...data,conflictGroups:data.conflictGroups.map(g=>g===group ? [...g,...page.conflictGroups[0]] : g)})
            }})
        }
        function openConflict(id) {
          function select() {
            setScope('all')
            setProject('')
            setStatus('all')
            setQuery('')
            setNotice('')
            setSelectedId(id)
          }
          if (data.memories.some(r=>r.id===id)) return select()
          load({path:'/memory-status/conflicts?record='+id,applyResult({record}) {
            setData({...data,memories:[...data.memories,record]})
            select()
          }})
        }
        function confirmUse(item) {
          load({path:'/memory-status/confirm-use',
            options:{method:'POST',headers:{'x-dsh-memory-id':item.id,'x-dsh-memory-receipt':item.usage.receipt}},
            applyResult({record}) {
              setData({...data,memories:data.memories.map(r=>r.id===record.id ? record : r)})
            }})
        }

        const memories = Array.isArray(data?.memories) ? data.memories : []
        const sampledAt = data?.sampledAt ?? null
        const projIndex = projectIndex(data?.byProject)
        const filtered = filterRecords(memories, { query, scope, status, sampledAt, project: scope === 'project' ? project : null, projectIndex: projIndex })
        // U3: resolve the selected id against the LATEST visible rows. Never claim a
        // record was deleted solely because a fresh sample/filter no longer contains
        // it — clear, announce and move focus back to the list instead.
        const selectedRecord = selectedId ? filtered.find(r => r.id === selectedId) : null
        useEffect(() => {
          if (!selectedId) return
          if (selectedRecord) return
          setSelectedId(null)
          setNotice(t('selection_cleared'))
          const el = listRef.current
          if (el && typeof el.focus === 'function') el.focus()
        }, [selectedId, selectedRecord])
        const stale = data ? isStale(sampledAt) : false
        const inventory = data?.inventory ?? null
        const projectCount = memories.filter(m => m?.projectKey).length
        const globalCount = memories.length - projectCount
        const activeCount = memories.filter(m => !recordArchived(m, sampledAt)).length
        const archivedCount = memories.filter(m => m.archivedAt).length
        const hasFilters = query.trim() !== '' || scope !== 'all' || status !== 'all' || project !== ''
        // Partial sample: we loaded fewer than the inventory total, or we hit the
        // client-side record cap — either way a missing match may simply not be
        // loaded yet, so say "no matches in loaded records" instead of "none".
        const isPartial = (inventory?.total != null && memories.length < inventory.total) || memories.length >= RECORD_LIMIT
        const emptyLabel = hasFilters
          ? (isPartial ? t('no_matching_loaded') : t('no_matches'))
          : t('no_activity_scope')
        const relLabels = { justNow: t('rel_just_now'), min: t('rel_min'), hour: t('rel_hour'), day: t('rel_day') }

        const actions = h('div', { style: { display: 'flex', gap: '8px', alignItems: 'center', flexWrap: 'wrap' } },
          h(Dashboard),
          uiBtn(loading ? t('refreshing') : t('refresh'), load, { disabled: loading }))

        if (ownerDenied) {
          return h('div', { style: { padding: '20px', maxWidth: '760px', display: 'flex', flexDirection: 'column', gap: '14px' } },
            h(uiPageHeader, { title: t('panel_title'), actions }),
            uiErrorBox(t('owner_required')),
            uiBtn(t('retry'), load))
        }

        const scopeOptions = [
          { value: 'all', label: t('scope_all'), count: memories.length },
          { value: 'project', label: t('scope_project'), count: projectCount },
          { value: 'global', label: t('scope_global'), count: globalCount },
        ]
        const statusOptions = [
          { value: 'all', label: t('status_all'), count: memories.length },
          { value: 'active', label: t('active_only'), count: activeCount },
          { value:'review', label:t('expiry_review'), count:memories.filter(r=>r.review).length },
          { value: 'manual', label: t('archived_only'), count: archivedCount },
          { value: 'expired', label: t('expired_only'), count: memories.length-activeCount-archivedCount },
        ]
        const projectOptions = [
          { value: '', label: t('scope_all_projects'), count: projectCount },
          ...Object.keys(projIndex).map(key => ({
            value: key,
            label: projIndex[key].short,
            count: memories.filter(m => m?.projectKey === key).length,
          })),
        ]
        const rows = filtered.map(record => {
          const archived = recordArchived(record, sampledAt)
          // U5: per-row short project label (disambiguated basename), full key
          // stays available in the detail drawer.
          const scopeText = record.projectKey
            ? (projIndex[record.projectKey]?.short ?? record.projectKey)
            : scopeLabel('global')
          const tagText = Array.isArray(record.tags) && record.tags.length ? record.tags.join(', ') : ''
          const meta = [scopeText, record.review && t('expiry_review'), tagText, uiFmtRelative(record.updatedAt || record.createdAt, relLabels)].filter(Boolean).join(' · ')
          return h(React.Fragment, { key: record.id },
            uiListRow({
              title: h('span', { translate: 'no' }, uiPreview(record.content, 120)),
              meta,
              status: uiStatusBadge(archived ? 'idle' : 'ok',
                record.archivedAt ? t('archived_only') : archived ? t('expired_only') : t('active_only')),
              trailing: h('span', { style: { fontFamily: UI_MONO, fontSize: '12px', color: UI.text2, minWidth: 0, overflowWrap: 'anywhere' }, translate: 'no' }, '#' + record.id),
              onOpen: () => { if (!loading) { setNotice(''); setSelectedId(record.id) } },
              selected: selectedId === record.id,
              ariaLabel: [uiPreview(record.content, 120), scopeText, record.archivedAt ? t('archived_only') : archived ? t('expired_only') : t('active_only')].join(' · '),
            }))
        })

        return h('div', { ref: hostRef, style: { padding: '20px', minWidth: 0, maxWidth: '1120px', margin: '0 auto', display: 'flex', flexDirection: 'column', gap: '16px' } },
          h(uiPageHeader, {
            title: t('panel_title'),
            meta: (data?.databasePath ? data.databasePath + ' · ' : '') + uiInterp(t('sampled_at'), { time: uiFmtTime(sampledAt) }),
            actions,
          }),
          data ? h('details', { style: { border: '1px solid ' + UI.border, borderRadius: '10px', padding: '10px 12px', overflowWrap: 'anywhere' } },
            h('summary', { style: { fontSize: '13px', cursor: 'pointer', lineHeight: 1.6 } },
              h('strong', null, t('controls')), ' · ',
              [t('enabled') + ' ' + (data.controls?.enabled === true ? t('on') : data.controls?.enabled === false ? t('off') : '—'),
                t('autoSave') + ' ' + (data.controls?.autoSave === true ? t('on') : data.controls?.autoSave === false ? t('off') : '—'),
                t('autoRecall') + ' ' + (data.controls?.autoRecall === true ? t('allowed') : data.controls?.autoRecall === false ? t('not_allowed') : '—'),
                (stale || error) ? t('stale') : null].filter(Boolean).join(' · ')),
            h('div', { style: { marginTop: '10px', maxWidth: '520px' } }, renderControls(data.controls))) : null,
          h('div', { style: { display: 'flex', flexWrap: 'wrap', gap: '10px', alignItems: 'flex-end' } },
            h(uiSegmented, { label: t('record_scope'), value: scope, options: scopeOptions, onChange: setScope, disabled: loading && !data }),
            h(uiSegmented, { label: t('record_status'), value: status, options: statusOptions, onChange: setStatus, disabled: loading && !data }),
            scope === 'project'
              ? h(uiSegmented, { label: t('project_filter'), value: project, options: projectOptions, onChange: setProject, disabled: loading && !data })
              : null,
            h(uiSearch, { label: t('search_loaded'), placeholder: t('search_placeholder'), value: query, onCommit: setQuery, disabled: loading && !data }),
          ),
          h('div', { style: { fontSize: '12px', color: UI.text2, lineHeight: 1.5 } },
            uiInterp(t('search_counts'), {
              matching: filtered.length,
              loaded: memories.length,
              total: inventory?.total != null ? inventory.total : '—',
            }),
            isPartial ? ' · ' + uiInterp(t('partial_sample'), { loaded: memories.length, total: inventory?.total ?? '—' }) : '',
            query.trim() ? ' · ' + t('phase2_server_search') : ''),
          inventory
            ? uiMetrics([
                { key: 'total', label: t('total_memories'), value: inventory.total },
                { key: 'active', label: t('active_memories'), value: inventory.active },
                { key: 'archived', label: t('archived_memories'), value: inventory.archivedOnly ?? inventory.archived },
                ...(inventory.expired == null ? [] : [{key:'expired',label:t('expired_only'),value:inventory.expired}]),
              ])
            : null,
          conflictReview(data,t,openConflict,groupLimit,moreGroups,moreMembers,loading),
          h(uiAsyncState, {
              loading, error, empty: filtered.length === 0, hasData: !!data, stale, onRetry: load,
              labels: {
                loading: t('loading'), error: t('load_failed'), staleError: t('refresh_failed'),
                stale: t('stale'), refreshing: t('refreshing'), empty: emptyLabel, retry: t('retry'),
              },
            },
            h('div', { role: 'list', ref: listRef, tabIndex: -1, style: { display: 'flex', flexDirection: 'column', gap: '8px', outline: 'none' } }, rows)),
          data
            ? h('details', { style: { borderTop: '1px solid ' + UI.border, paddingTop: '12px' } },
                h('summary', { style: { fontSize: '13px', fontWeight: 600, cursor: 'pointer' } }, t('health')),
                h('div', { style: { marginTop: '10px' } },
                  h(StatusBody, { snap: data, error: null, expanded, setExpanded })))
            : null,
          h(uiDetailDrawer, {
            open: !!selectedRecord,
            onClose: () => setSelectedId(null),
            title: t('record_detail'),
            closeLabel: t('close'),
            fallbackFocusRef: listRef, hostRef,
            children: renderRecordDetail(selectedRecord, data, confirmUse, loading, error),
          }),
          h('div', { 'aria-live': 'polite', role: 'status', style: { position: 'absolute', width: '1px', height: '1px', overflow: 'hidden', clip: 'rect(0 0 0 0)', whiteSpace: 'nowrap' } }, notice),
        )
      }

      // ---- MemoryTab (conversation.view) ----

      function MemoryTab({sessionId}) {
        return h(MemorySession, {key:sessionId, sessionId})
      }

      function MemorySession({sessionId}) {
        useLocaleTick()
        const [act, setAct] = useState(null)
        const [loading, setLoading] = useState(true)
        const [error, setError] = useState(null)
        const [ownerDenied, setOwnerDenied] = useState(false)
        const [snap, setSnap] = useState(null)
        const [snapError, setSnapError] = useState(null)
        const [expanded, setExpanded] = useState(false)
        const abortRef = useRef(null)
        const load = useCallback(async () => {
          if (sessionId == null) return
          abortRef.current?.abort()
          const controller = new AbortController()
          abortRef.current = controller
          setLoading(true)
          // Transient errors affect only their own panel. A denial must
          // invalidate both panels even when the other request never settles.
          const read = async url => {
            try {
              return {data:await fetchJson(url, {signal:controller.signal})}
            } catch (err) {
              if (err?.status === 401 || err?.status === 403) throw err
              return {error:String(err?.message ?? err)}
            }
          }
          try {
            const [activity, snapshot] = await Promise.all([
              read('/memory-status/session?sessionId=' + encodeURIComponent(sessionId)),
              read('/memory-status/snapshot'),
            ])
            if (controller.signal.aborted) return
            setOwnerDenied(false)
            setError(activity.error ?? null)
            setSnapError(snapshot.error ?? null)
            if ('data' in activity) setAct(activity.data)
            if ('data' in snapshot) setSnap(snapshot.data)
          } catch {
            if (controller.signal.aborted) return
            controller.abort()
            setOwnerDenied(true)
            setAct(null)
            setSnap(null)
            setError(null)
            setSnapError(null)
            setExpanded(false)
          }
          setLoading(false)
        }, [sessionId])

        useEffect(() => { load(); return () => abortRef.current?.abort() }, [load])

        const actions = h('div', { style: { display: 'flex', gap: '8px', alignItems: 'center', flexWrap: 'wrap' } },
          h(Dashboard),
          uiBtn(loading ? t('refreshing') : t('refresh'), load, { disabled: loading }))

        if (sessionId == null) {
          return h('div', { style: { padding: '16px' } },
            h(uiPageHeader, { title: t('this_conversation') }),
            uiEmpty(t('no_session')))
        }

        if (ownerDenied) {
          return h('div', { style: { padding: '16px', display: 'flex', flexDirection: 'column', gap: '12px' } },
            h(uiPageHeader, { title: t('this_conversation'), actions }),
            uiErrorBox(t('owner_required')),
            uiBtn(t('retry'), load))
        }

        return h('div', { style: { padding: '16px', display: 'flex', flexDirection: 'column', gap: '14px' } },
          h(uiPageHeader, {
            title: t('this_conversation'),
            meta: h('span', { title: sessionId, style: { fontFamily: UI_MONO } }, uiShortId(sessionId, 48)),
            actions,
          }),
          h(uiAsyncState, {
              loading, error, empty: false, hasData: !!act, stale: false, onRetry: load,
              labels: {
                loading: t('loading'), error: t('load_failed'), staleError: t('refresh_failed'),
                stale: t('stale'), refreshing: t('refreshing'), retry: t('retry'),
              },
            },
            h(React.Fragment, null,
              uiMetrics([
                { key: 'saved', label: t('memories_saved_here'), value: act?.savedCount },
                { key: 'calls', label: t('memory_tool_calls'), value: act?.callCount },
                { key: 'last', label: t('last_activity'), value: act?.lastActivityAt ? uiFmtTime(act.lastActivityAt) : '—' },
              ]),

              uiCard(h(React.Fragment, null,
                uiSectionTitle(t('recent_recall')),
                h(LastSearch, { ls: act?.lastSearch }))),
              uiCard(h(React.Fragment, null,
                uiSectionTitle(t('recent_activity')),
                h('div', { style: { fontSize: '12px', color: UI.text2, lineHeight: 1.5 } }, t('history_note')),
                renderEvents(act?.events))),

              h('details', { style: { borderTop: '1px solid ' + UI.border, paddingTop: '12px', marginTop: '4px' } },
                h('summary', { style: { fontSize: '13px', fontWeight: 600, cursor: 'pointer' } }, t('global_status')),
                h('div', { style: { marginTop: '10px' } },
                  h(StatusBody, { snap, error: snapError, expanded, setExpanded }))),
            )),
        )
      }

      // ---- PanelIcon (sidebar.panellist) ----

      function PanelIcon(props) {
        return h('svg', {
          width: props?.size ?? 18,
          height: props?.size ?? 18,
          viewBox: '0 0 16 16',
          fill: 'none',
        },
          h('circle', { cx: 8, cy: 8, r: 6.25, stroke: 'currentColor', strokeWidth: 1.4 }),
          h('path', { d: 'M4.5 6.5h7M4.5 9.5h7M6.25 4.5v7M9.75 4.5v7', stroke: 'currentColor', strokeWidth: 1.2, strokeLinecap: 'round' }),
        )
      }

      // ---- slot registrations ----

      ctx.slots.inject('sidebar.panellist', () => ctx.slots.register({
        name: 'sidebar.panellist',
        id: 'memory-status',
        order: 5,
        label: () => t('panel_title'),
        locale: NS,
      }, PanelIcon))

      ctx.slots.inject('main', () => ctx.slots.register({
        name: 'main',
        key: 'memory-status',
        locale: NS,
      }, StatusPage))

      ctx.slots.inject('conversation.view', () => ctx.slots.register({
        name: 'conversation.view',
        id: 'memory-status',
        order: 30,
        label: () => t('tab_label'),
        locale: NS,
      }, MemoryTab))
    }

    return { inject: ['slots', 'locale'], apply, __test: { conflictReview, filterRecords, recordArchived, isStale, fetchJson, projectIndex } }
  },
})
