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
    const { useState, useEffect } = React

    const NS = 'dsh-model-routing'

    const en = {
      tab_label: 'Routing', refresh: 'Refresh', refreshing: 'Refreshing…',
      cannot_reach: 'Could not load routing events', scope_session: 'This session', scope_all: 'All sessions',
      total: 'Events', observed: 'Observed only', auxiliary: 'Auxiliary events', delegations: 'Delegation events',
      blocks: 'Blocked', tokens: 'Reported tokens', usage_hint: 'Sum of token totals reported by calls in this scope.',
      last_activity: 'Last activity', all: 'All events', col_time: 'Time', col_event: 'Event', col_model: 'Model',
      col_action: 'Routing action', col_outcome: 'Finish reason', col_tokens: 'Tokens', col_elapsed: 'Call duration',
      col_session: 'Session', no_records: 'No routing events in this scope.', no_matches: 'No events match this filter.',
      no_routes_hint: 'Configure routes to see model suggestions.', kind_shadow: 'Observation', kind_auxiliary: 'Auxiliary',
      kind_delegation_call: 'Child call', kind_delegation_recommendation: 'Child model selection',
      kind_delegation_start: 'Child start', kind_delegation_turn: 'Child turn', kind_privacy_block: 'Privacy check',
      purpose_chat: 'Chat', dispatched: 'Dispatched', no_dispatch: 'No dispatch', recommended: 'Recommended',
      no_candidate: 'No eligible model', started: 'Started', original: 'Original model', blocked: 'Blocked',
      suggested: 'Suggested model', retry: 'Retry scheduled', requested: 'Requested model', turn_n: 'Turn {n}',
      reason_unknown: 'Reason unavailable', reason_no_routes: 'No routes configured', reason_skipped: 'Purpose excluded from evaluation',
      reason_aborted: 'Call aborted before evaluation', showing: 'Showing {count} of {total} matching events',
      newer: 'Newer events', older: 'Older events', database: 'Database',
      policy: 'Current policy', routes_loaded: 'Loaded routes', routes_none: 'No routes loaded',
      task_model: 'Task → model',
      host_selection: 'Host subagent models', host_unavailable: 'Host subagent model selection service unavailable.',
      host_disabled: 'Host subagent model selection is disabled (default). Enable it in Settings → Sub-agents → Sub-agent model selection and select models to allow active delegation.',
      host_empty: 'Host subagent model selection is enabled but has no allowed models.',
      host_bypassed: 'bypassed (respectHostAuthorization: false) — selection uses the configured routes only; current host state:',
      stale_policy: 'Recorded under a previous policy',
      delegation_panel: 'Delegations', delegation_recommended: 'Recommended, no start recorded yet',
      delegation_started: 'Started', delegation_completed: 'Completed', delegation_turns: '{n} turns',
      delegation_not_delegated: 'Not delegated',
      reject_images_required: 'no image input support', reject_metadata_unavailable: 'failed to read model info',
      reject_context_too_small: 'context window too small', reject_tools_required: 'no tool call support',
      reject_unauthorized: 'not authorized', reject_not_local: 'not a local model',
      reject_context_unknown: 'context window unknown', reject_effort_unsupported: 'reasoning effort unsupported',
      requested_model: 'Requested model', recommended_model: 'Recommended model',
      pin_status: 'Specified {requested} → recommended {recommended} ({reason})',
      decision_cost: 'Routing decision cost',
      pin_not_configured: 'pin not configured',
      not_observed: 'Not observed', shadow_simulated: 'Simulated by tier', task_selected: 'Selected by task',
      context_unverified: 'supports images, context capacity unverified', outcome: 'Outcome',
      verdict_accept: 'Accept', verdict_rework: 'Needs rework', samples: 'samples', accepted: 'accepted',
      accept_rate: 'accept rate', outcomes_by_task: 'Outcomes by task', view_timeline: 'Timeline',
    }

    const zh = {
      tab_label: '路由', refresh: '刷新', refreshing: '刷新中…',
      cannot_reach: '无法加载路由事件', scope_session: '本会话', scope_all: '全部会话',
      total: '事件', observed: '仅观察', auxiliary: '辅助路由事件', delegations: '委派事件',
      blocks: '已拦截', tokens: '已上报 Tokens', usage_hint: '当前范围内各次调用上报的 Token 总数之和。',
      last_activity: '最近活动', all: '全部事件', col_time: '时间', col_event: '事件', col_model: '模型',
      col_action: '路由动作', col_outcome: '结束原因', col_tokens: 'Tokens', col_elapsed: '调用耗时',
      col_session: '会话', no_records: '当前范围内暂无路由事件。', no_matches: '没有符合筛选条件的事件。',
      no_routes_hint: '配置路由后可查看候选模型。', kind_shadow: '观察', kind_auxiliary: '辅助调用',
      kind_delegation_call: '子代理调用', kind_delegation_recommendation: '子代理模型选择',
      kind_delegation_start: '子代理启动', kind_delegation_turn: '子代理轮次', kind_privacy_block: '隐私检查',
      purpose_chat: '主对话', dispatched: '已派发', no_dispatch: '未派发', recommended: '已推荐',
      no_candidate: '无符合条件的模型', started: '已启动', original: '沿用请求模型', blocked: '已拦截',
      suggested: '候选模型', retry: '将重试', requested: '请求模型', turn_n: '第 {n} 轮',
      reason_unknown: '原因未记录', reason_no_routes: '未配置路由', reason_skipped: '该用途不参与评估',
      reason_aborted: '调用在评估前取消', showing: '符合条件的 {total} 条事件中显示 {count} 条',
      newer: '较新事件', older: '较早事件', database: '数据库',
      policy: '当前策略', routes_loaded: '已加载候选', routes_none: '未加载候选模型',
      task_model: '任务 → 模型',
      host_selection: '宿主子代理模型', host_unavailable: '宿主未提供子代理模型选择服务。',
      host_disabled: '宿主子代理模型选择未开启（默认关闭）。请在 设置 → 子代理 → 子代理模型选择 中开启并勾选模型，以允许主动委派。',
      host_empty: '宿主子代理模型选择已开启，但未配置任何允许的模型。',
      host_bypassed: '已旁路（respectHostAuthorization: false）——选择器只使用上方路由候选；当前宿主状态：',
      stale_policy: '该记录来自旧策略',
      delegation_panel: '委派', delegation_recommended: '已推荐，尚未收到启动记录',
      delegation_started: '已启动', delegation_completed: '已完成', delegation_turns: '{n} 轮',
      delegation_not_delegated: '未委派',
      reject_images_required: '不支持图片输入', reject_metadata_unavailable: '读取模型信息失败',
      reject_context_too_small: '上下文窗口不足', reject_tools_required: '不支持工具调用',
      reject_unauthorized: '未授权', reject_not_local: '非本地模型',
      reject_context_unknown: '上下文窗口未知', reject_effort_unsupported: '不支持所选推理档',
      requested_model: '请求的模型', recommended_model: '推荐的模型',
      pin_status: '指定 {requested} → 推荐 {recommended}（{reason}）',
      decision_cost: '路由决策成本',
      pin_not_configured: '未配置该 pin',
      not_observed: '未观测到', shadow_simulated: '按档位模拟', task_selected: '按任务选模',
      context_unverified: '支持图像，上下文容量未验证', outcome: '结果',
      verdict_accept: '接受', verdict_rework: '需返工', samples: '样本', accepted: '已接受',
      accept_rate: '接受率', outcomes_by_task: '按任务结果', view_timeline: '时间线',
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

    const FAIL = 'var(--dsw-alias-danger, #e5484d)'
    const failureOutcomes = new Set(['error', 'failed', 'aborted', 'interrupted', 'thrown', 'no-eligible-route'])
    const proposalReasons = {
      'no-routes': 'reason_no_routes', 'purpose-skipped': 'reason_skipped',
      aborted: 'reason_aborted', 'no-eligible-route': 'no_candidate',
    }
    const rejectionReasons = {
      'images-required': 'reject_images_required',
      'metadata-unavailable': 'reject_metadata_unavailable',
      'context-too-small': 'reject_context_too_small',
      'tools-required': 'reject_tools_required',
      'unauthorized': 'reject_unauthorized',
      'not-local': 'reject_not_local',
      'context-unknown': 'reject_context_unknown',
      'effort-unsupported': 'reject_effort_unsupported',
    }
    const cellStyle = { padding: '7px 10px', verticalAlign: 'top', whiteSpace: 'nowrap' }
    const numberStyle = { ...cellStyle, textAlign: 'right', fontVariantNumeric: 'tabular-nums' }
    const divider = '1px solid rgba(128,128,128,.2)'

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

    function badge(text, title) {
      return h('span', { title, style: { fontSize: '11px', opacity: .6, marginLeft: '6px', fontStyle: 'italic' } }, text)
    }

    function fmtTokens(value) {
      if (!Number.isFinite(value)) return '—'
      if (value >= 1e6) return (value / 1e6).toFixed(1) + 'M'
      if (value >= 1e3) return (value / 1e3).toFixed(1) + 'k'
      return String(value)
    }

    function fmtMs(value) {
      if (!Number.isFinite(value)) return '—'
      if (value >= 1000) return (value / 1000).toFixed(1) + 's'
      return value + 'ms'
    }

    function fmtCtx(n) {
      if (!Number.isFinite(n)) return null
      if (n >= 1e6) return (n / 1e6).toFixed(n % 1e6 === 0 ? 0 : 1) + 'M'
      if (n >= 1e3) return (n / 1e3).toFixed(1) + 'k'
      return String(n)
    }

    function routeChips(routes) {
      if (!Array.isArray(routes) || !routes.length) return null
      return routes.map((r, i) => {
        const flags = [r.tier, r.tools ? 'tools' : null, r.images ? 'vision' : null,
          r.local ? 'local' : null, fmtCtx(r.contextWindow) ? fmtCtx(r.contextWindow) + ' ctx' : null]
          .filter(Boolean).join(', ')
        return h('span', { key: i, title: r.description ?? '',
          style: { display: 'inline-block', padding: '2px 8px', margin: '2px 4px 2px 0',
            borderRadius: '10px', border: '1px solid rgba(128,128,128,.35)',
            fontSize: '12px', fontFamily: 'monospace' } },
          fmtPair(r) + (flags ? ' (' + flags + ')' : ''))
      })
    }

    // Two-line session cell: title on top, truncated monospace ID below,
    // full ID on hover. Shared shape with the memory and observability views.
    function sessionCell(id, titles) {
      if (!id) return '—'
      const title = titles?.[id]
      return h('span', { title: id, style: { display: 'block', maxWidth: '26ch', overflow: 'hidden' } },
        h('span', { style: { display: 'block', whiteSpace: 'nowrap', overflow: 'hidden',
          textOverflow: 'ellipsis', fontWeight: title ? 500 : 400, opacity: title ? 1 : .55 } },
          title ?? '—'),
        h('span', { style: { display: 'block', fontFamily: 'monospace', fontSize: '11px', opacity: .55,
          whiteSpace: 'nowrap', overflow: 'hidden', textOverflow: 'ellipsis' } }, id))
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

      function delegationRow(item, titles, onOutcome) {
        const label = item.summary ?? item.task ?? '—'
        const failed = item.status != null && !['recommended', 'started', 'completed'].includes(item.status)
        const head = h('span', { style: { display: 'flex', flexWrap: 'wrap', gap: '4px 8px', alignItems: 'baseline' } },
          h('span', null, label),
          h('span', { style: { fontFamily: 'monospace', fontSize: '12px', opacity: .7 } }, fmtPair(item.route)),
          h('span', { style: { color: failed ? FAIL : undefined } }, delegationStatus(item.status)))
        const rejections = Array.isArray(item.rejected) && item.rejected.length
          ? item.rejected.map((r, i) => h('div', { key: 'rejected-' + i },
              fmtPair(r) + ' · ' + t(rejectionReasons[r.reason] ?? 'reason_unknown')))
          : null
        const modelRow = (key, pair) => h('div', null,
          h('span', { style: { opacity: .7 } }, t(key) + ' · '),
          h('span', { style: { fontFamily: 'monospace' } }, pair ? fmtPair(pair) : t('not_observed')))
        const pinOverridden = item.requestedModel && item.route && item.pinStatus &&
          (item.requestedModel.provider !== item.route.provider || item.requestedModel.model !== item.route.model)
        const pinOverride = pinOverridden ? h('div', null, interp(t('pin_status'), {
          requested: fmtPair(item.requestedModel), recommended: fmtPair(item.route),
          reason: item.pinStatus === 'pin-not-configured' ? t('pin_not_configured')
            : t(rejectionReasons[item.pinStatus] ?? 'reason_unknown'),
        })) : null
        const timeline = item.childSessionId
          ? h('a', { href: '/observability/timeline?session=' + encodeURIComponent(item.childSessionId),
              style: { fontSize: '12px' } }, t('view_timeline'))
          : h('span', { style: { fontSize: '12px', opacity: .6 } }, t('not_observed'))
        const buttons = item.status === 'completed' && item.recommendationId
          ? h('div', { style: { display: 'flex', gap: '6px', marginTop: '2px' } },
              h('button', { type: 'button', style: btnStyle, onClick: () => onOutcome(item.recommendationId, 'accepted') }, t('verdict_accept')),
              h('button', { type: 'button', style: btnStyle, onClick: () => onOutcome(item.recommendationId, 'rework') }, t('verdict_rework')))
          : null
        const detail = h('div', { style: { display: 'grid', gap: '4px' } },
          rejections,
          modelRow('requested_model', item.requestedModel),
          modelRow('recommended_model', item.route),
          pinOverride,
          item.decisionCostUsd != null && h('div', null, t('decision_cost') + ' · ' + item.decisionCostUsd + ' USD'),
          item.verdict != null && h('div', null, t('outcome') + ' · ' + (item.verdict === 'accepted' ? t('verdict_accept') : t('verdict_rework'))),
          h('div', null, sessionCell(item.childSessionId, titles)),
          h('div', null, timeline),
          h('div', null, interp(t('delegation_turns'), { n: item.turnCount })),
          item.lastOutcome != null && h('div', null, t('col_outcome') + ' · ' + item.lastOutcome),
          buttons)
        return disclosure(head, detail)
      }

      function delegationPanel(items, titles, onOutcome) {
        return h('div', { style: { display: 'grid', gap: '6px', padding: '10px',
          border: divider, borderRadius: '8px', background: 'rgba(128,128,128,.05)' } },
          h('div', { style: { fontSize: '12px', fontWeight: 600, opacity: .8 } }, t('delegation_panel')),
          items.map((item, i) => h('div', { key: item.recommendationId ?? item.eventId }, delegationRow(item, titles, onOutcome))))
      }

      function policyStatus(data) {
        if (!data) return null
        const routes = data.routes ?? []
        const host = data.hostSelection
        const pins = Object.entries(data.taskModel ?? {})
        let hostDetail
        if (!host) hostDetail = null
        else if (!host.available) hostDetail = t('host_unavailable')
        else if (host.error) hostDetail = h('span', { style: { color: FAIL } }, t('host_empty') + ' · ' + host.error)
        else if (!host.enabled) hostDetail = t('host_disabled')
        else if (!host.allowedRoutes.length) hostDetail = h('span', { style: { color: FAIL } }, t('host_empty'))
        else hostDetail = host.allowedRoutes.map((m, i) => h('span', { key: i,
          style: { fontFamily: 'monospace' } }, fmtPair(m) + (i < host.allowedRoutes.length - 1 ? ' · ' : '')))
        return h('div', { style: { display: 'grid', gap: '4px', padding: '10px',
          border: divider, borderRadius: '8px', background: 'rgba(128,128,128,.05)' } },
          h('div', { style: { fontSize: '12px' } },
            h('span', { style: { opacity: .7 } }, t('policy') + ' · '),
            h('span', { style: { fontFamily: 'monospace' } }, data.policyId ?? '—')),
          h('div', { style: { fontSize: '12px' } },
            h('span', { style: { opacity: .7 } }, t('routes_loaded') + ' '),
            routes.length ? routeChips(routes) : h('span', null, t('routes_none'))),
          pins.length > 0 && h('div', { style: { fontSize: '12px' } },
            h('span', { style: { opacity: .7 } }, t('task_model') + ' '),
            pins.map(([task, model], i) => h('span', { key: task, style: { fontFamily: 'monospace' } },
              task + ' → ' + model + (i < pins.length - 1 ? ' · ' : '')))),
          hostDetail && h('div', { style: { fontSize: '12px' } },
            h('span', { style: { opacity: .7 } }, t('host_selection') + ' '),
            data.respectHostAuthorization === false &&
              h('span', { style: { opacity: .7 } }, t('host_bypassed') + ' '),
            hostDetail))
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
            if (row.turn != null) event = interp(t('turn_n'), { n: row.turn })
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
              style: { padding: '10px', fontWeight: 600, background: 'rgba(128,128,128,.08)' } }, day)))
            previousDay = day
          }
          const { event, action, model } = eventCells(row)
          const failed = failureOutcomes.has(row.outcome)
          body.push(h('tr', { key: row.id ?? 'row-' + i, style: { borderBottom: divider } },
            h('td', { style: cellStyle, title: (stale ? t('stale_policy') + ' · ' + row.policyId + ' — ' : '') + formatDate(row.time) },
              h('span', null, stale && h('span', { title: t('stale_policy') + ' · ' + row.policyId,
                style: { marginRight: '5px', opacity: .55, fontSize: '11px' } }, '◌'), formatDate(row.time, 'time'))),
            allSessions && h('td', { style: cellStyle }, sessionCell(row.sessionId, sessionTitles)),
            h('td', { style: cellStyle }, event),
            h('td', { style: { ...cellStyle, width: '100%', minWidth: '16ch', whiteSpace: 'normal', overflowWrap: 'anywhere', fontFamily: 'monospace' } }, model),
            h('td', { style: { ...cellStyle, color: row.kind === 'privacy-block' ? FAIL : undefined } }, action),
            h('td', { style: { ...cellStyle, color: failed ? FAIL : undefined } },
              row.outcome ?? '—', row.retry && h('div', null, t('retry'))),
            h('td', { style: numberStyle, title: String(row.usage?.totalTokens ?? '') }, fmtTokens(row.usage?.totalTokens)),
            h('td', { style: numberStyle }, fmtMs(row.elapsedMs))))
        }
        return h('div', { style: { maxWidth: '100%', overflowX: 'auto' } },
          h('table', { 'aria-label': t('tab_label'), style: { width: '100%', borderCollapse: 'collapse', fontSize: '13px', textAlign: 'left' } },
            h('thead', null, h('tr', null, columns.map(key => h('th', { key, scope: 'col',
              style: key === 'col_tokens' || key === 'col_elapsed' ? numberStyle : cellStyle }, t(key))))),
            h('tbody', null, body)))
      }

      function toggle(label, active, onClick, key) {
        return h('button', { key, type: 'button', 'aria-pressed': active, onClick,
          style: { ...btnStyle, fontWeight: active ? 600 : 400, background: active ? 'rgba(128,128,128,.15)' : 'transparent' } }, label)
      }

      function countBlock(label, value, title) {
        return h('div', { title }, h('strong', { style: { fontSize: '18px' } }, value),
          h('div', { style: { fontSize: '12px' } }, label))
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
        const [outcomeError, setOutcomeError] = useState(null)
        const params = new URLSearchParams()
        if (sessionId) params.set('sessionId', sessionId)
        if (selected.length) params.set('kind', selected.join(','))
        if (cursors.length) params.set('before', cursors.at(-1))
        const query = params.toString()
        useEffect(() => {
          const controller = new AbortController()
          async function load() {
            try {
              const res = await fetch('/model-routing/state?' + query, { signal: controller.signal })
              if (!res.ok) throw new Error('HTTP ' + res.status)
              const data = await res.json()
              if (!controller.signal.aborted) setResult({ data, query, revision })
            } catch (err) {
              if (!controller.signal.aborted) setResult({ error: String(err?.message ?? err), query, revision })
            }
          }
          load()
          return () => controller.abort()
        }, [query, revision])

        const current = result?.query === query
        const loading = !current || result.revision !== revision
        const data = result?.data
        const summary = data?.summary
        const rows = current ? data?.rows : null
        const byKind = summary?.byKind ?? {}
        const kinds = [...new Set([...Object.keys(byKind), ...selected])]
        const delegationEvents = Object.entries(byKind).reduce((sum, [kind, n]) => sum + (kind.startsWith('delegation-') ? n : 0), 0)
        const matches = selected.length ? selected.reduce((sum, kind) => sum + (byKind[kind] ?? 0), 0) : summary?.total
        function toggleKind(kind) {
          setCursors([])
          setSelected(prev => prev.includes(kind) ? prev.filter(k => k !== kind) : [...prev, kind])
        }
        async function recordOutcome(recommendationId, verdict) {
          try {
            const res = await fetch('/model-routing/outcome', {
              method: 'POST',
              headers: { 'content-type': 'application/json' },
              body: JSON.stringify({ recommendationId, verdict }),
            })
            if (!res.ok) throw new Error('HTTP ' + res.status)
            setOutcomeError(null)
          } catch (err) {
            setOutcomeError(String(err?.message ?? err))
          }
          setRevision(n => n + 1)
        }
        const taskOutcomes = data?.taskOutcomes
        const outcomesSummary = taskOutcomes && Object.keys(taskOutcomes).length > 0
          ? h('div', { style: { display: 'grid', gap: '4px', padding: '10px',
              border: divider, borderRadius: '8px', background: 'rgba(128,128,128,.05)' } },
              h('div', { style: { fontSize: '12px', fontWeight: 600, opacity: .8 } }, t('outcomes_by_task')),
              Object.entries(taskOutcomes).map(([task, o]) => h('div', { key: task,
                style: { fontSize: '12px', fontFamily: 'monospace' } },
                task + ' · ' + o.samples + ' ' + t('samples') + ' · ' + t('accepted') + ' ' + o.accepted + '/' + o.samples +
                  ' · ' + Math.round(o.acceptRate * 100) + '% ' + t('accept_rate'))))
          : null

        return h('div', { style: { padding: '16px', minWidth: 0, display: 'grid', gridTemplateColumns: 'minmax(0,1fr)', gap: '14px' } },
          h('div', { style: toolbar }, scopeControls,
            h('button', { type: 'button', disabled: loading, onClick: () => { setCursors([]); setRevision(n => n + 1) },
              style: { ...btnStyle, marginLeft: 'auto' } }, t(loading ? 'refreshing' : 'refresh'))),
          current && result.error && h('div', { role: 'alert', style: { color: FAIL } }, t('cannot_reach') + ' · ' + result.error),
          outcomeError && h('div', { role: 'alert', style: { color: FAIL } }, outcomeError),
          data && policyStatus(data),
          summary && h('div', { style: { ...toolbar, gap: '24px' } },
            countBlock(t('total'), summary.total),
            byKind.shadow > 0 && countBlock(t('observed'), byKind.shadow),
            byKind.auxiliary > 0 && countBlock(t('auxiliary'), byKind.auxiliary),
            delegationEvents > 0 && countBlock(t('delegations'), delegationEvents),
            byKind['privacy-block'] > 0 && countBlock(t('blocks'), byKind['privacy-block']),
            countBlock(t('tokens'), fmtTokens(summary.totalTokens), t('usage_hint')),
            summary.lastActivityAt && countBlock(t('last_activity'), formatDate(summary.lastActivityAt))),
          outcomesSummary,
          data?.delegations?.length > 0 && delegationPanel(data.delegations, data?.sessionTitles, recordOutcome),
          (kinds.length > 1 || selected.length > 0) && h('div', { style: toolbar },
            toggle(t('all'), !selected.length, () => { setSelected([]); setCursors([]) }),
            kinds.map(kind => toggle(kindLabel(kind) + ' ' + (byKind[kind] ?? 0), selected.includes(kind), () => toggleKind(kind), kind))),
          rows && (rows.length ? eventTable(rows, !sessionId, data?.policyId, data?.sessionTitles) : h('div', null,
            t(selected.length ? 'no_matches' : 'no_records'),
            !selected.length && data.routesConfigured === 0 && h('div', null, t('no_routes_hint')))),
          rows && h('small', null, interp(t('showing'), { count: rows.length, total: matches })),
          (cursors.length > 0 || data?.nextCursor != null) && h('div', { style: toolbar },
            h('button', { type: 'button', style: btnStyle, disabled: loading || !cursors.length,
              onClick: () => setCursors(prev => prev.slice(0, -1)) }, t('newer')),
            h('button', { type: 'button', style: btnStyle, disabled: loading || data?.nextCursor == null,
              onClick: () => setCursors(prev => [...prev, data.nextCursor]) }, t('older'))),
          data?.databasePath && h('small', { style: { overflowWrap: 'anywhere', opacity: .7 } }, t('database') + ' · ' + data.databasePath))
      }

      ctx.slots.inject('conversation.view', () => ctx.slots.register({
        name: 'conversation.view',
        id: 'model-routing',
        order: 40,
        label: () => t('tab_label'),
        locale: NS,
      }, RoutingTab))
    }

    return { inject: ['slots', 'locale'], apply }
  },
})
