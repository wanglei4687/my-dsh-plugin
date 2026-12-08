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
    const { useState, useEffect, useCallback } = React

    const NS = 'dsh-plugin-memory'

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
      conflict_groups: 'Conflict groups',
      conflict_hint: '{count} group(s) have multiple active versions — resolve with memory_restore + rollback: true',
    }

    const OK = 'var(--dsw-alias-success, #30a46c)'
    const FAIL = 'var(--dsw-alias-danger, #e5484d)'
    const WARN = 'var(--dsw-alias-warning, #f5a623)'

    const CHECK_NAMES = ['check_sqlite', 'check_sqlite_vec', 'check_model', 'check_embedding']

    const btnStyle = {
      fontSize: '12px',
      padding: '4px 10px',
      borderRadius: '6px',
      border: '1px solid rgba(128,128,128,.35)',
      background: 'transparent',
      color: 'inherit',
      cursor: 'pointer',
    }

    function interp(template, params) {
      return String(template).replace(/\{(\w+)\}/g, (_, k) =>
        params && params[k] != null ? String(params[k]) : `{${k}}`,
      )
    }

    function fmtTime(iso) {
      if (!iso) return '—'
      const d = new Date(iso)
      return Number.isNaN(d.getTime()) ? '—' : d.toLocaleTimeString()
    }

    function fmtDate(iso) {
      if (!iso) return '—'
      const d = new Date(iso)
      return Number.isNaN(d.getTime()) ? '—' : d.toLocaleString()
    }

    async function fetchJson(url, options) {
      const res = await fetch(url, options)
      if (!res.ok) throw new Error(`HTTP ${res.status}`)
      return res.json()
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
      function statusColor(status) {
        if (status === 'ok') return OK
        if (status === 'fail') return FAIL
        return WARN
      }
      function summaryGlyph(code) {
        if (code === 'readable') return { g: '✓', c: OK }
        if (code === 'cannot_connect' || code === 'schema_mismatch' || code === 'embedding_failed') {
          return { g: '✗', c: FAIL }
        }
        return { g: '?', c: WARN }
      }
      function summaryHint(code) {
        if (code === 'cannot_connect') return t('hint_cannot_connect')
        if (code === 'awaiting_init') return t('hint_awaiting_init')
        return null
      }

      function countBlock(label, value) {
        return h('div', null,
          h('div', { style: { fontSize: '20px', fontWeight: 600 } }, value == null ? '—' : String(value)),
          h('div', { style: { fontSize: '12px', opacity: .7 } }, label),
        )
      }

      function checkDetailText(c, idx) {
        if (c.status === 'ok') {
          if (idx === 0) return t('detail_connected')
          if (idx === 1) return interp(t('detail_installed'), { version: c.version ?? '' })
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
        const color = statusColor(c.status)
        return h('div', {
          key: CHECK_NAMES[idx],
          style: { padding: '6px 0', borderBottom: '1px solid rgba(128,128,128,.18)' },
        },
          h('div', { style: { display: 'flex', alignItems: 'center', gap: '8px', fontSize: '13px' } },
            h('span', { style: { color, width: '14px', textAlign: 'center', fontWeight: 600 } }, glyph),
            h('span', { style: { fontWeight: 500 } }, t(CHECK_NAMES[idx])),
            c.observedAt
              ? h('span', { style: { marginLeft: 'auto', fontSize: '11px', opacity: .55 } }, fmtTime(c.observedAt))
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
          h('span', { style: { wordBreak: 'break-all', textAlign: 'right', color: diff ? WARN : undefined } }, value),
        )
      }

      function renderModelDetails(model, expanded, toggle) {
        const providerLabel = model.provider === 'ollama' ? t('provider_ollama') : t('provider_openai')
        const configuredDims = model.configuredDimensions ?? '—'
        const storedDims = model.storedDimensions ?? '—'
        const dimsDiffer = model.storedDimensions != null && Number(model.storedDimensions) !== Number(model.configuredDimensions)
        const modelDiffer = model.storedModel != null && model.storedModel !== model.configuredModel
        const revisionDiffer = model.storedRevision != null && model.observedRevision != null && model.storedRevision !== model.observedRevision

        return h('div', { style: { borderTop: '1px solid rgba(128,128,128,.18)', paddingTop: '8px' } },
          h('button', {
            type: 'button',
            onClick: toggle,
            style: { ...btnStyle, border: 'none', padding: '4px 0', fontWeight: 600, fontSize: '13px' },
          }, (expanded ? '▾ ' : '▸ ') + t('model_details')),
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
        return mode ?? null
      }

      function eventOutcome(ev) {
        if (ev.outcome === 'failed') {
          const reason = 'event_reason_' + (ev.reasonCode ?? 'unknown')
          return h('span', { style: { color: FAIL } }, '✗ ' + t(reason))
        }
        if (ev.tool === 'memory_search') {
          const mode = modeLabel(ev.mode)
          const suffix = mode
            ? ' · ' + mode + (ev.fallback === true ? ' ' + t('fell_back') : '')
            : ''
          return h('span', null,
            h('span', { style: { color: OK } }, '✓ '),
            interp(t('hits'), { count: ev.hitCount ?? 0 }),
            suffix
              ? h('span', { style: { opacity: .6, fontSize: '11px' } }, suffix)
              : null,
          )
        }
        let text
        if (ev.tool === 'memory_save') text = `${ev.action ?? 'saved'} · ID ${ev.memoryId ?? '?'}`
        else if (ev.tool === 'memory_update') text = interp(t('updated_id'), { id: ev.memoryId ?? '?' })
        else if (ev.tool === 'memory_delete') text = t('deleted')
        else text = t('outcome_ok')
        return h('span', null, h('span', { style: { color: OK } }, '✓ '), text)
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
          return h('div', { style: { fontSize: '13px', opacity: .55, padding: '2px 0' } }, t('no_searches_yet'))
        }
        if (ls.outcome !== 'ok') {
          const reason = t('event_reason_' + (ls.reasonCode ?? 'unknown'))
          return h('div', { style: { fontSize: '13px' } },
            h('span', { style: { color: FAIL, fontWeight: 600 } }, '✗ '),
            t('last_search') + ' · ' + reason,
          )
        }
        const text = interp(t('last_search_summary'), {
          mode: modeLabel(ls.mode) ?? '—',
          n: ls.hitCount ?? 0,
          p: ls.projectHits ?? 0,
          g: ls.globalHits ?? 0,
          time: fmtTime(ls.at),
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
              ? h('div', { style: { fontSize: '11px', opacity: .6, fontFamily: 'monospace', marginTop: '1px' } },
                  `${t('id')} ${th.id} · ${t('hit_score')} ${hitScoreLabel(th.score)} · ${t('hit_source')} ${th.sourceMessageId ?? '—'}`)
              : null,
          )
        })
        return h('div', { style: { fontSize: '13px' } },
          h('div', null,
            text + (ls.fallback === true ? ' ' + t('fell_back') : ''),
            topHits.length
              ? h('button', {
                  type: 'button',
                  onClick: () => setExpanded(e => !e),
                  style: { ...btnStyle, border: 'none', padding: '0 6px', marginLeft: '6px', fontSize: '11px' },
                }, (expanded ? '▾ ' : '▸ ') + t('top_hits'))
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
        return h('div', { style: { display: 'flex', flexDirection: 'column' } },
          list.map((ev, i) => h('div', {
            key: i,
            style: { display: 'flex', gap: '12px', alignItems: 'baseline', fontSize: '12px', padding: '4px 0' },
          },
            h('span', { style: { opacity: .6, whiteSpace: 'nowrap', fontVariantNumeric: 'tabular-nums' } }, fmtTime(ev.at)),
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
        const sg = summaryGlyph(code)

        return h('div', { style: { display: 'flex', flexDirection: 'column', gap: '14px' } },
          error
            ? h('div', { style: { fontSize: '13px', color: FAIL, padding: '8px 10px', borderRadius: '6px', border: `1px solid ${FAIL}` } },
                t('cannot_reach') +
                  (snap ? ' · ' + interp(t('last_successful_read'), { time: fmtTime(snap.sampledAt) }) : '') +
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
                countBlock(t('total_memories'), inventory.total),
                countBlock(t('global_memories'), inventory.global),
                countBlock(t('project_memories'), inventory.project),
                countBlock(t('active_memories'), inventory.active),
                countBlock(t('archived_memories'), inventory.archived),
              )
            : null,

          inventory
            ? h('div', { style: { fontSize: '13px' } },
                h('span', { style: { opacity: .7 } }, t('last_content_update') + ': '),
                h('span', null, inventory.lastUpdatedAt ? fmtDate(inventory.lastUpdatedAt) : t('no_records')),
              )
            : null,

          inventory && inventory.total === 0
            ? h('div', { style: { fontSize: '13px', opacity: .7 } }, t('no_memories'))
            : null,

          Array.isArray(snap?.conflictGroups) && snap.conflictGroups.length
            ? h('div', { style: { fontSize: '13px', color: WARN, padding: '8px 10px', borderRadius: '6px', border: `1px solid ${WARN}` } },
                t('conflict_groups') + ' · ' + interp(t('conflict_hint'), { count: snap.conflictGroups.length }))
            : null,

          h('div', { style: { fontWeight: 600, fontSize: '13px', marginTop: '6px' } }, t('runtime_checks')),
          checks.map((c, i) => renderCheck(c, i)),

          model ? renderModelDetails(model, showModel, () => setExpanded(e => !e)) : null,
        )
      }

      function Dashboard() {
        const openPage = () => {
          if (typeof window.open !== 'function') return
          window.open('/memory-status/dashboard', '_blank', 'noopener,noreferrer')
        }
        return h('section', null,
          h('button', { type: 'button', style: btnStyle, onClick: openPage },
            t('open_dashboard')))
      }

      // ---- StatusPage (main panel, reached from the sidebar) ----

      function StatusPage() {
        useLocaleTick()
        const [snap, setSnap] = useState(null)
        const [loading, setLoading] = useState(true)
        const [error, setError] = useState(null)
        const [expanded, setExpanded] = useState(false)

        const load = useCallback(async () => {
          setLoading(true)
          try {
            setSnap(await fetchJson('/memory-status/snapshot'))
            setError(null)
          } catch (err) {
            setSnap(null)
            setError(String(err?.message ?? err))
          } finally {
            setLoading(false)
          }
        }, [])

        useEffect(() => { load() }, [load])

        return h('div', { style: { padding: '20px', maxWidth: '760px', display: 'flex', flexDirection: 'column', gap: '14px' } },
          h('div', { style: { display: 'flex', alignItems: 'flex-start', justifyContent: 'space-between', gap: '12px' } },
            h('div', null,
              h('div', { style: { fontWeight: 600, fontSize: '16px' } }, t('panel_title')),
              h('div', { style: { fontSize: '12px', opacity: .6, marginTop: '2px' } },
                t('current_database') + ' · ' + t('all_projects') + ' · ' + interp(t('sampled_at'), { time: snap ? fmtTime(snap.sampledAt) : '—' }),
              ),
            ),
            h('div', { style: { display: 'flex', gap: '8px' } },
              h('button', { type: 'button', onClick: load, disabled: loading, style: btnStyle }, loading ? t('refreshing') : t('refresh')),
            ),
          ),

          h(Dashboard),
          h(StatusBody, { snap, error, expanded, setExpanded }),
        )
      }

      // ---- MemoryTab (conversation.view) ----

      function MemoryTab(props) {
        useLocaleTick()
        const sessionId = props?.sessionId
        const [act, setAct] = useState(null)
        const [loading, setLoading] = useState(true)
        const [error, setError] = useState(null)
        const [snap, setSnap] = useState(null)
        const [snapError, setSnapError] = useState(null)
        const [expanded, setExpanded] = useState(false)

        const load = useCallback(async () => {
          if (sessionId == null) { setLoading(false); return }
          setLoading(true)
          const sessionUrl = '/memory-status/session?sessionId=' + encodeURIComponent(sessionId)
          const results = await Promise.allSettled([
            fetchJson(sessionUrl),
            fetchJson('/memory-status/snapshot'),
          ])
          const actRes = results[0]
          const snapRes = results[1]
          setError(actRes.status === 'fulfilled' ? null : String(actRes.reason?.message ?? actRes.reason))
          setSnapError(snapRes.status === 'fulfilled' ? null : String(snapRes.reason?.message ?? snapRes.reason))
          setAct(actRes.status === 'fulfilled' ? actRes.value : null)
          setSnap(snapRes.status === 'fulfilled' ? snapRes.value : null)
          setLoading(false)
        }, [sessionId])

        useEffect(() => { load() }, [load])

        const code = act?.readiness ?? null
        const sg = summaryGlyph(code)

        return h('div', { style: { padding: '16px', display: 'flex', flexDirection: 'column', gap: '12px' } },
          h('div', { style: { display: 'flex', alignItems: 'center', gap: '8px', flexWrap: 'wrap' } },
            code ? h('span', { style: { color: sg.c, fontWeight: 600 } }, sg.g) : null,
            code ? h('span', { style: { fontSize: '14px', fontWeight: 600 } }, t('summary_' + code)) : null,
            h('span', { style: { marginLeft: 'auto', display: 'flex', gap: '8px' } },
              h('button', { type: 'button', onClick: load, disabled: loading, style: btnStyle }, loading ? t('refreshing') : t('refresh')),
            ),
          ),

          h(Dashboard),
          error ? h('div', { style: { fontSize: '13px', color: FAIL } }, t('cannot_reach') + ' · ' + error) : null,

          h('div', { style: { fontWeight: 600, fontSize: '13px' } }, t('this_conversation')),
          h('div', { style: { display: 'flex', gap: '32px', flexWrap: 'wrap', alignItems: 'flex-start' } },
            countBlock(t('memories_saved_here'), act?.savedCount),
            countBlock(t('memory_tool_calls'), act?.callCount),
            h('div', null,
              h('div', { style: { fontSize: '12px', opacity: .7 } }, t('last_activity')),
              h('div', { style: { fontSize: '15px', fontWeight: 600 } }, act?.lastActivityAt ? fmtTime(act.lastActivityAt) : '—'),
            ),
          ),
          h(LastSearch, { ls: act?.lastSearch }),

          h('div', { style: { fontWeight: 600, fontSize: '13px', marginTop: '6px' } }, t('recent_activity')),
          renderEvents(act?.events),

          h('div', { style: { borderTop: '1px solid rgba(128,128,128,.18)', paddingTop: '12px', marginTop: '4px' } },
            h(StatusBody, { snap, error: snapError, expanded, setExpanded })),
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

    return { inject: ['slots', 'locale'], apply }
  },
})
