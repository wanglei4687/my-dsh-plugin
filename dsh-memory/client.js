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
      open_web_ui: 'Open Web UI',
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
      memory_tool_calls: 'Memory tool calls',
      last_activity: 'Last activity',
      recent_activity: 'Recent activity',
      no_activity: 'No memory activity in this conversation yet.',
      saved_id: 'Saved · ID {id}',
      updated_id: 'Updated · ID {id}',
      deleted: 'Deleted',
      hits: '{count} hits',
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
    }

    const zh = {
      panel_title: '记忆状态',
      tab_label: '记忆',
      refresh: '刷新',
      refreshing: '刷新中…',
      open_web_ui: '打开 Web 界面',
      cannot_reach: '无法连接到 DSH',
      sampled_at: '采样时间 {time}',
      current_database: '当前数据库',
      all_projects: '所有项目',
      total_memories: '记忆总数',
      active_memories: '有效记忆',
      archived_memories: '已归档',
      global_memories: '全局记忆',
      project_memories: '项目记忆',
      last_content_update: '上次内容更新',
      no_records: '无记录。',
      no_memories: '暂无记忆。',
      runtime_checks: '运行检查',
      check_sqlite: 'SQLite',
      check_sqlite_vec: 'sqlite-vec',
      check_model: '模型配置',
      check_embedding: '嵌入生成',
      model_details: '模型详情',
      provider: '提供方',
      model: '模型',
      configured_dimensions: '配置维度',
      stored_dimensions: '存储维度',
      stored_revision: '存储版本',
      observed_revision: '观测版本',
      provider_ollama: 'Ollama',
      provider_openai: 'OpenAI 兼容',
      summary_cannot_connect: '无法连接到记忆数据库',
      summary_awaiting_init: '等待初始化',
      summary_schema_mismatch: '检查存储结构 / 模型配置',
      summary_embedding_failed: '上次嵌入调用失败',
      summary_unverified: '部分检查未验证',
      summary_readable: '记忆数据库可读取',
      detail_connected: '已连接',
      detail_installed: '已安装 · {version}',
      detail_matches: '与存储元数据一致',
      detail_last_ok: '上次调用成功',
      reason_connect_failed: '连接失败',
      reason_read_failed: '读取失败',
      reason_no_connection: '无连接，无法获取',
      reason_sqlite_vec_missing: '未安装 sqlite-vec 扩展',
      reason_metadata_missing: '缺少模型元数据',
      reason_config_mismatch: '配置与存储值不一致',
      reason_revision_unverified: '版本无法比较',
      reason_no_calls: '未记录调用',
      reason_timeout: '超时',
      reason_upstream_error: '上游错误',
      reason_request_rejected: '请求被拒绝',
      reason_dimension_mismatch: '维度不匹配',
      reason_request_failed: '请求失败',
      field_model: '模型',
      field_dimensions: '维度',
      field_revision: '版本',
      this_conversation: '本会话',
      memories_saved_here: '此处保存的记忆',
      memory_tool_calls: '记忆工具调用',
      last_activity: '上次活动',
      recent_activity: '最近活动',
      no_activity: '本会话暂无记忆活动。',
      saved_id: '已保存 · ID {id}',
      updated_id: '已更新 · ID {id}',
      deleted: '已删除',
      hits: '{count} 条命中',
      outcome_ok: '成功',
      event_reason_embedding_failed: '嵌入失败',
      event_reason_not_found: '未找到',
      event_reason_conflict: '已存在',
      event_reason_project_unresolved: '项目未解析',
      event_reason_invalid_args: '参数无效',
      event_reason_unknown: '错误',
      hint_cannot_connect: '请检查数据库路径和文件访问权限。',
      hint_awaiting_init: '插件启用时会初始化数据库。',
      last_successful_read: '上次成功读取 {time}',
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

    async function fetchJson(url) {
      const res = await fetch(url)
      if (!res.ok) throw new Error(`HTTP ${res.status}`)
      return res.json()
    }

    function openWebUi(origin) {
      if (!origin || typeof window.open !== 'function') return
      window.open(origin + '/memory-status/web', '_blank', 'noopener,noreferrer')
    }

    function apply(ctx) {
      ctx.effect(() => ctx.locale.register(NS, { zh, en }), 'memory: locale')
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

      function eventOutcome(ev) {
        if (ev.outcome === 'failed') {
          const reason = 'event_reason_' + (ev.reasonCode ?? 'unknown')
          return h('span', { style: { color: FAIL } }, '✗ ' + t(reason))
        }
        let text
        if (ev.tool === 'memory_save') text = interp(t('saved_id'), { id: ev.memoryId ?? '?' })
        else if (ev.tool === 'memory_update') text = interp(t('updated_id'), { id: ev.memoryId ?? '?' })
        else if (ev.tool === 'memory_search') text = interp(t('hits'), { count: ev.hitCount ?? 0 })
        else if (ev.tool === 'memory_delete') text = t('deleted')
        else text = t('outcome_ok')
        return h('span', null, h('span', { style: { color: OK } }, '✓ '), text)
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

          h('div', { style: { fontWeight: 600, fontSize: '13px', marginTop: '6px' } }, t('runtime_checks')),
          checks.map((c, i) => renderCheck(c, i)),

          model ? renderModelDetails(model, showModel, () => setExpanded(e => !e)) : null,
        )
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
              h('button', {
                type: 'button',
                onClick: () => openWebUi(snap?.webOrigin),
                disabled: !snap?.webOrigin,
                style: btnStyle,
              }, t('open_web_ui')),
              h('button', { type: 'button', onClick: load, disabled: loading, style: btnStyle }, loading ? t('refreshing') : t('refresh')),
            ),
          ),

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
          if (actRes.status === 'fulfilled') setAct(actRes.value)
          if (snapRes.status === 'fulfilled') setSnap(snapRes.value)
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
              h('button', {
                type: 'button',
                onClick: () => openWebUi(act?.webOrigin),
                disabled: !act?.webOrigin,
                style: btnStyle,
              }, t('open_web_ui')),
              h('button', { type: 'button', onClick: load, disabled: loading, style: btnStyle }, loading ? t('refreshing') : t('refresh')),
            ),
          ),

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
