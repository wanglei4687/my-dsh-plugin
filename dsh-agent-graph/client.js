window.__ModuleLoader__.load({
  id: '@local/dsh-agent-graph',
  factory(require) {
    const React = require('react')
    const h = React.createElement
    const ID = '@local/dsh-agent-graph'
    const KIND = 'intelligence'
    const NS = 'agentGraph'
    const en = {
      tabTitle: 'Intelligence',
      guideTitle: 'Intelligence tasks',
      guideDescription: 'Inspect tasks, artifacts, memory and capability settings.',
      navLabel: 'Intelligence sections',
      navTasks: 'Tasks',
      navArtifacts: 'Artifacts',
      navMemory: 'Memory',
      navSettings: 'Settings',
      loading: 'Loading…',
      refresh: 'Refresh',
      requestFailed: 'The request could not be completed.',
      networkError: 'Network request failed. Check the connection and try again.',
      httpError: 'Request failed (HTTP {status}): {message}',
      invalidResponse: 'The server returned an unreadable response.',
      unknownError: 'Unknown error',
      objectiveLabel: 'Task objective',
      objectivePlaceholder: 'Describe the objective for a new task',
      createTask: 'Create ready task',
      creating: 'Creating…',
      noTasks: 'No tasks found.',
      taskStatus: 'Status',
      progressLabel: 'Progress',
      progressValue: '{percent}% ({finished}/{total})',
      progressFraction: '{finished}/{total}',
      knownCostLabel: 'Known cost',
      costUnknown: 'Unknown',
      unknown: 'Unknown',
      statusCreated: 'Created',
      statusPlanning: 'Planning',
      statusReady: 'Ready',
      statusRunning: 'Running',
      statusWaiting: 'Waiting',
      statusPaused: 'Paused',
      statusVerifying: 'Verifying',
      statusRepairing: 'Repairing',
      statusCompleted: 'Completed',
      statusFailed: 'Failed',
      statusCancelled: 'Cancelled',
      statusBlocked: 'Blocked',
      statusUnknown: 'Unknown',
      detailsTitle: 'Task details',
      selectTaskHint: 'Select a task to inspect its details and run controls.',
      retry: 'Retry',
      pause: 'Pause',
      resume: 'Resume',
      cancel: 'Cancel',
      actionInProgress: 'Updating…',
      noArtifacts: 'No artifact references found.',
      artifactRef: 'Artifact ref',
      taskLabel: 'Task',
      nodeLabel: 'Node',
      memoryLayerLabel: 'Memory layer',
      layerPersonal: 'Personal',
      layerProject: 'Project',
      layerExperience: 'Experience',
      layerTask: 'Task',
      layerWorking: 'Working',
      memoryQueryLabel: 'Memory search query',
      memoryQueryPlaceholder: 'Enter a query to search explicitly',
      searchMemory: 'Search memory',
      memoryPrompt: 'Enter a layer and query, then search. Memory is never searched or written automatically.',
      selectTaskForMemory: 'Select a task in Tasks before searching the task layer.',
      noMemoryRecords: 'No memory records matched this query.',
      memoryUnavailable: 'Memory search is currently unavailable.',
      memoryEdit: 'Edit',
      memorySave: 'Save',
      memoryCancel: 'Cancel',
      memoryDelete: 'Delete',
      memoryEditLabel: 'Edit memory content',
      capabilitiesTitle: 'Capability summary',
      settingsTitle: 'Settings summary',
      capabilityCount: '{count} capabilities reported',
      noCapabilities: 'No capability entries were reported.',
      advancedDiagnostics: 'Advanced diagnostics',
      selectTaskForDiagnostics: 'Select a task in Tasks to inspect its diagnostics.',
    }
    const zh = {
      tabTitle: '智能任务',
      guideTitle: '智能任务面板',
      guideDescription: '查看任务、产物、记忆与能力设置。',
      navLabel: '智能任务分区',
      navTasks: '任务',
      navArtifacts: '产物',
      navMemory: '记忆',
      navSettings: '设置',
      loading: '加载中…',
      refresh: '刷新',
      requestFailed: '请求未能完成。',
      networkError: '网络请求失败，请检查连接后重试。',
      httpError: '请求失败（HTTP {status}）：{message}',
      invalidResponse: '服务器返回了无法解析的响应。',
      unknownError: '未知错误',
      objectiveLabel: '任务目标',
      objectivePlaceholder: '输入新任务的目标',
      createTask: '创建就绪任务',
      creating: '正在创建…',
      noTasks: '未找到任务。',
      taskStatus: '状态',
      progressLabel: '进度',
      progressValue: '{percent}%（{finished}/{total}）',
      progressFraction: '{finished}/{total}',
      knownCostLabel: '已知成本',
      costUnknown: '未知',
      unknown: '未知',
      statusCreated: '已创建',
      statusPlanning: '规划中',
      statusReady: '就绪',
      statusRunning: '运行中',
      statusWaiting: '等待中',
      statusPaused: '已暂停',
      statusVerifying: '验证中',
      statusRepairing: '修复中',
      statusCompleted: '已完成',
      statusFailed: '失败',
      statusCancelled: '已取消',
      statusBlocked: '受阻',
      statusUnknown: '未知',
      detailsTitle: '任务详情',
      selectTaskHint: '选择一个任务以查看详情并执行控制操作。',
      retry: '重试',
      pause: '暂停',
      resume: '恢复',
      cancel: '取消',
      actionInProgress: '正在更新…',
      noArtifacts: '未找到产物引用。',
      artifactRef: '产物引用',
      taskLabel: '任务',
      nodeLabel: '节点',
      memoryLayerLabel: '记忆层',
      layerPersonal: '个人',
      layerProject: '项目',
      layerExperience: '经验',
      layerTask: '任务',
      layerWorking: '工作',
      memoryQueryLabel: '记忆搜索词',
      memoryQueryPlaceholder: '输入查询词后显式搜索',
      searchMemory: '搜索记忆',
      memoryPrompt: '请选择记忆层并输入查询词后搜索。记忆不会被自动搜索或写入。',
      selectTaskForMemory: '请先在任务页选择任务，再搜索任务记忆层。',
      noMemoryRecords: '没有匹配该查询的记忆记录。',
      memoryUnavailable: '记忆搜索当前不可用。',
      memoryEdit: '编辑',
      memorySave: '保存',
      memoryCancel: '取消',
      memoryDelete: '删除',
      memoryEditLabel: '编辑记忆内容',
      capabilitiesTitle: '能力摘要',
      settingsTitle: '设置摘要',
      capabilityCount: '共报告 {count} 项能力',
      noCapabilities: '未报告能力条目。',
      advancedDiagnostics: '高级诊断',
      selectTaskForDiagnostics: '请在任务页选择任务以查看诊断信息。',
    }

    const styles = {
      root: { display: 'flex', flexDirection: 'column', gap: '10px', padding: '10px', color: 'var(--dsw-alias-label-primary, currentColor)', fontSize: 'var(--dsh-content-font-size-secondary, 13px)', overflowWrap: 'anywhere' },
      nav: { display: 'flex', flexWrap: 'wrap', gap: '4px' },
      row: { display: 'flex', flexWrap: 'wrap', alignItems: 'center', gap: '6px' },
      card: { border: '1px solid var(--dsw-alias-border-l2, rgba(127,127,127,0.3))', borderRadius: 'var(--dsw-radius-sm, 6px)', padding: '8px', marginBottom: '6px' },
      muted: { color: 'var(--dsw-alias-label-secondary, inherit)', margin: '4px 0' },
      error: { color: 'var(--dsw-alias-state-error-primary, #c33)', margin: '6px 0' },
      pre: { whiteSpace: 'pre-wrap', overflowWrap: 'anywhere', maxHeight: '220px', overflow: 'auto', margin: '6px 0', fontSize: '12px' },
      input: { width: '100%', boxSizing: 'border-box', padding: '6px', color: 'var(--dsw-alias-label-primary, currentColor)', background: 'var(--dsw-alias-bg-layer-1, transparent)', border: '1px solid var(--dsw-alias-border-l2, rgba(127,127,127,0.4))', borderRadius: 'var(--dsw-radius-sm, 6px)' },
      title: { color: 'var(--dsw-alias-label-primary, currentColor)' },
    }
    const buttonStyle = active => ({
      padding: '5px 8px',
      cursor: 'pointer',
      color: 'var(--dsw-alias-label-primary, currentColor)',
      background: active ? 'var(--dsw-alias-interactive-bg-active, var(--dsw-alias-interactive-bg-hover, transparent))' : 'var(--dsw-alias-interactive-bg-hover, transparent)',
      border: '1px solid var(--dsw-alias-border-l2, rgba(127,127,127,0.4))',
      borderRadius: 'var(--dsw-radius-sm, 6px)',
    })

    function interpolate(template, params) {
      return params ? String(template).replace(/\{(\w+)\}/g, (match, name) => (name in params ? String(params[name]) : match)) : String(template)
    }
    const defaultT = (key, params) => interpolate(Object.prototype.hasOwnProperty.call(en, key) ? en[key] : key, params)
    const propT = (props, fallback) => (typeof props?.t === 'function' ? props.t : fallback)

    async function fetchJson(path, { method = 'GET', body, signal } = {}) {
      const response = await fetch(path, {
        method,
        credentials: 'same-origin',
        signal,
        headers: body === undefined ? { accept: 'application/json' } : { accept: 'application/json', 'content-type': 'application/json' },
        ...(body === undefined ? {} : { body: JSON.stringify(body) }),
      })
      let data = null
      try {
        data = await response.json()
      } catch (error) {
        if (signal?.aborted || error?.name === 'AbortError') throw error
        throw Object.assign(new Error('invalid response'), { code: 'invalid-response' })
      }
      if (!response.ok) {
        throw Object.assign(new Error('request failed'), { status: response.status, detail: typeof data?.error === 'string' ? data.error : null })
      }
      return data
    }

    function errorText(error, t) {
      if (error?.code === 'invalid-response') return t('invalidResponse')
      if (Number.isInteger(error?.status)) return t('httpError', { status: String(error.status), message: error.detail || t('unknownError') })
      if (error instanceof TypeError) return t('networkError')
      return t('requestFailed')
    }

    function useFetchResource(loader, deps, enabled, t) {
      const [nonce, setNonce] = React.useState(0)
      const [state, setState] = React.useState({ loading: enabled, data: null, error: null })
      React.useEffect(() => {
        if (!enabled) {
          setState(previous => (previous.loading ? { ...previous, loading: false } : previous))
          return undefined
        }
        const controller = new AbortController()
        let active = true
        setState(previous => ({ loading: true, data: previous.data, error: null }))
        let pending
        try {
          pending = loader(controller.signal)
        } catch (error) {
          pending = Promise.reject(error)
        }
        Promise.resolve(pending).then(value => {
          if (active && !controller.signal.aborted) setState({ loading: false, data: value, error: null })
        }, error => {
          if (active && !controller.signal.aborted && error?.name !== 'AbortError') {
            setState(previous => ({ loading: false, data: previous.data, error: errorText(error, t) }))
          }
        })
        return () => {
          active = false
          controller.abort()
        }
      }, [enabled, nonce, ...deps])
      const refresh = React.useCallback(() => setNonce(value => value + 1), [])
      return [state, refresh]
    }

    function formatStatus(status, t) {
      const keys = {
        CREATED: 'statusCreated', PLANNING: 'statusPlanning', READY: 'statusReady', RUNNING: 'statusRunning',
        WAITING: 'statusWaiting', PAUSED: 'statusPaused', VERIFYING: 'statusVerifying', REPAIRING: 'statusRepairing',
        COMPLETED: 'statusCompleted', FAILED: 'statusFailed', CANCELLED: 'statusCancelled', BLOCKED: 'statusBlocked',
        UNKNOWN: 'statusUnknown',
      }
      return keys[status] ? t(keys[status]) : t('unknown')
    }

    function formatProgress(task, t) {
      const progress = task?.progress
      if (progress && Number.isFinite(progress.finished) && Number.isFinite(progress.total)) {
        if (Number.isFinite(progress.ratio)) {
          return t('progressValue', { percent: String(Math.round(progress.ratio * 100)), finished: String(progress.finished), total: String(progress.total) })
        }
        return t('progressFraction', { finished: String(progress.finished), total: String(progress.total) })
      }
      return t('unknown')
    }

    function formatKnownCost(task, t) {
      const resources = task?.resources
      const parts = []
      const pushCost = (amount, currency) => {
        if (Number.isFinite(amount)) parts.push(`${amount}${currency ? ` ${currency}` : ''}`)
      }
      if (resources?.cost && Number.isFinite(resources.cost.amount)) pushCost(resources.cost.amount, resources.cost.currency)
      if (!parts.length && resources?.costs && typeof resources.costs === 'object') {
        for (const [currency, entry] of Object.entries(resources.costs)) pushCost(entry?.amount, currency)
      }
      return parts.length ? parts.join(', ') : t('costUnknown')
    }

    function jsonText(value) {
      try {
        return JSON.stringify(value ?? null, null, 2)
      } catch {
        return String(value)
      }
    }

    function memoryRecordId(record) {
      if (!record || typeof record !== 'object' || record.id === null || record.id === undefined || record.id === '') return null
      return String(record.id)
    }

    function memoryRecordContent(record) {
      if (typeof record === 'string') return record
      if (typeof record?.content === 'string') return record.content
      if (typeof record?.text === 'string') return record.text
      return record ? jsonText(record) : ''
    }

    function firstString(...values) {
      return values.find(value => typeof value === 'string' && value.trim().length > 0)
    }

    function memoryWritePayload(kind, record, layer, content, searchScope, selectedTaskId) {
      const scopeLayer = typeof record?.layer === 'string' && record.layer ? record.layer : layer
      const taskId = firstString(
        record?.taskId,
        record?.access?.taskId,
        scopeLayer === 'task' ? searchScope?.taskId : undefined,
        scopeLayer === 'task' ? selectedTaskId : undefined,
      )
      const sessionId = firstString(record?.sessionId, record?.access?.sessionId, record?.provenance?.sessionId)
      const base = {
        id: memoryRecordId(record),
        layer: scopeLayer,
        ...(taskId ? { taskId } : {}),
        ...(sessionId ? { sessionId } : {}),
      }
      return kind === 'update' ? { ...base, content } : base
    }

    function capabilitySummaryLines(value) {
      if (Array.isArray(value)) {
        return value.slice(0, 30).map(item => {
          if (item === null || typeof item !== 'object') return String(item)
          const name = item.id ?? item.name ?? item.kind ?? item.type ?? ''
          const details = [item.kind, item.availability, item.health].filter(part => typeof part === 'string')
          return [name, ...details].filter(Boolean).join(' · ') || jsonText(item)
        })
      }
      if (value && typeof value === 'object') {
        return Object.entries(value).slice(0, 30).map(([key, item]) => `${key}: ${typeof item === 'object' ? jsonText(item) : String(item)}`)
      }
      return []
    }

    function IntelligenceTitle(props) {
      const t = propT(props, defaultT)
      return h('span', { style: styles.title }, t('tabTitle'))
    }

    function IntelligenceBody(props) {
      const t = propT(props, defaultT)
      const [section, setSection] = React.useState('tasks')
      const [objective, setObjective] = React.useState('')
      const [selectedTaskId, setSelectedTaskId] = React.useState(null)
      const [actionBusy, setActionBusy] = React.useState(false)
      const [actionError, setActionError] = React.useState(null)
      const actionController = React.useRef(null)

      const [layer, setLayer] = React.useState('personal')
      const [query, setQuery] = React.useState('')
      const [memoryState, setMemoryState] = React.useState({ loading: false, searched: false, data: null, error: null })
      const memoryController = React.useRef(null)
      const memoryGeneration = React.useRef(0)
      const lastMemorySearch = React.useRef(null)
      const [editingMemoryId, setEditingMemoryId] = React.useState(null)
      const [memoryDraft, setMemoryDraft] = React.useState('')
      const [memoryWriteBusy, setMemoryWriteBusy] = React.useState(false)
      const [memoryWriteError, setMemoryWriteError] = React.useState(null)
      const memoryWriteController = React.useRef(null)
      const memoryWriteGeneration = React.useRef(0)

      const [diagnosticsOpen, setDiagnosticsOpen] = React.useState(false)

      const [tasksState, refreshTasks] = useFetchResource(
        signal => fetchJson('/intelligence/tasks', { signal }),
        [], section === 'tasks', t,
      )
      const inspectUrl = selectedTaskId ? `/intelligence/tasks/inspect?taskId=${encodeURIComponent(selectedTaskId)}` : '/intelligence/tasks'
      const [detailState, refreshDetail] = useFetchResource(
        signal => fetchJson(inspectUrl, { signal }),
        [selectedTaskId], section === 'tasks' && Boolean(selectedTaskId), t,
      )
      const [artifactsState, refreshArtifacts] = useFetchResource(
        signal => fetchJson('/intelligence/tasks/artifacts', { signal }),
        [], section === 'artifacts', t,
      )
      const [settingsState, refreshSettings] = useFetchResource(
        signal => fetchJson('/intelligence/settings', { signal }),
        [], section === 'settings', t,
      )
      const diagnosticsUrl = selectedTaskId ? `/intelligence/diagnostics?taskId=${encodeURIComponent(selectedTaskId)}` : '/intelligence/diagnostics'
      const [diagnosticsState, refreshDiagnostics] = useFetchResource(
        signal => fetchJson(diagnosticsUrl, { signal }),
        [selectedTaskId], section === 'settings' && diagnosticsOpen && Boolean(selectedTaskId), t,
      )

      React.useEffect(() => () => {
        actionController.current?.abort()
        memoryController.current?.abort()
        memoryWriteController.current?.abort()
        memoryGeneration.current += 1
        memoryWriteGeneration.current += 1
      }, [])
      React.useEffect(() => {
        if (section === 'tasks') return undefined
        actionController.current?.abort()
        actionController.current = null
        setActionBusy(false)
        setActionError(null)
        return undefined
      }, [section])
      React.useEffect(() => {
        if (section === 'memory') return undefined
        memoryGeneration.current += 1
        memoryController.current?.abort()
        memoryController.current = null
        memoryWriteGeneration.current += 1
        memoryWriteController.current?.abort()
        memoryWriteController.current = null
        setMemoryState(previous => (previous.loading ? { ...previous, loading: false } : previous))
        setEditingMemoryId(null)
        setMemoryDraft('')
        setMemoryWriteBusy(false)
        setMemoryWriteError(null)
        return undefined
      }, [section])

      const runAction = React.useCallback(async work => {
        actionController.current?.abort()
        const controller = new AbortController()
        actionController.current = controller
        setActionBusy(true)
        setActionError(null)
        try {
          await work(controller.signal)
        } catch (error) {
          if (!controller.signal.aborted && error?.name !== 'AbortError') setActionError(errorText(error, t))
        } finally {
          if (actionController.current === controller) {
            actionController.current = null
            setActionBusy(false)
          }
        }
      }, [t])

      const createTask = event => {
        event?.preventDefault?.()
        const trimmed = objective.trim()
        if (!trimmed || actionBusy) return
        runAction(async signal => {
          const result = await fetchJson('/intelligence/tasks', { method: 'POST', body: { objective: trimmed, start: false }, signal })
          const createdId = result?.task?.taskId
          if (typeof createdId !== 'string' || !createdId) throw Object.assign(new Error('invalid response'), { code: 'invalid-response' })
          setObjective('')
          setSelectedTaskId(createdId)
          refreshTasks()
        })
      }

      const controlTask = action => {
        const paths = { pause: '/intelligence/tasks/pause', resume: '/intelligence/tasks/resume', cancel: '/intelligence/tasks/cancel' }
        const path = paths[action]
        if (!selectedTaskId || !path || actionBusy) return
        runAction(async signal => {
          await fetchJson(path, { method: 'POST', body: { taskId: selectedTaskId }, signal })
          refreshTasks()
          refreshDetail()
        })
      }

      const runMemorySearch = scope => {
        if (!scope?.query || !scope.layer) return Promise.resolve()
        memoryController.current?.abort()
        const controller = new AbortController()
        memoryController.current = controller
        const generation = ++memoryGeneration.current
        lastMemorySearch.current = scope
        const params = new URLSearchParams({ layer: scope.layer, query: scope.query, limit: '20' })
        if (scope.taskId) params.set('taskId', scope.taskId)
        setMemoryState(previous => ({ loading: true, searched: true, data: previous.data, error: null }))
        let pending
        try {
          pending = fetchJson(`/intelligence/memory?${params.toString()}`, { signal: controller.signal })
        } catch (error) {
          pending = Promise.reject(error)
        }
        return Promise.resolve(pending).then(data => {
          if (generation === memoryGeneration.current && !controller.signal.aborted) {
            if (memoryController.current === controller) memoryController.current = null
            setMemoryState({ loading: false, searched: true, data, error: null })
          }
        }, error => {
          if (generation === memoryGeneration.current && !controller.signal.aborted && error?.name !== 'AbortError') {
            if (memoryController.current === controller) memoryController.current = null
            setMemoryState({ loading: false, searched: true, data: null, error: errorText(error, t) })
          }
        })
      }

      const searchMemory = event => {
        event?.preventDefault?.()
        const trimmed = query.trim()
        if (!trimmed || (layer === 'task' && !selectedTaskId) || memoryState.loading || memoryWriteBusy) return
        return runMemorySearch({
          layer,
          query: trimmed,
          ...(layer === 'task' && selectedTaskId ? { taskId: selectedTaskId } : {}),
        })
      }

      const startMemoryEdit = record => {
        const id = memoryRecordId(record)
        if (!id || memoryWriteController.current) return
        memoryWriteGeneration.current += 1
        memoryWriteController.current = null
        setEditingMemoryId(id)
        setMemoryDraft(memoryRecordContent(record))
        setMemoryWriteError(null)
      }

      const cancelMemoryEdit = () => {
        memoryWriteGeneration.current += 1
        memoryWriteController.current?.abort()
        memoryWriteController.current = null
        setMemoryWriteBusy(false)
        setMemoryWriteError(null)
        setEditingMemoryId(null)
        setMemoryDraft('')
      }

      const runMemoryWrite = (kind, record, event) => {
        event?.preventDefault?.()
        const id = memoryRecordId(record)
        if (!id || memoryWriteBusy || memoryWriteController.current) return Promise.resolve()
        if (kind === 'update' && !memoryDraft.trim()) return Promise.resolve()
        const scope = lastMemorySearch.current || { layer, query: query.trim() }
        const body = memoryWritePayload(kind, record, layer, memoryDraft, scope, selectedTaskId)
        const path = kind === 'update' ? '/intelligence/memory/update' : '/intelligence/memory/delete'
        memoryWriteGeneration.current += 1
        const generation = memoryWriteGeneration.current
        const controller = new AbortController()
        memoryWriteController.current = controller
        setMemoryWriteBusy(true)
        setMemoryWriteError(null)
        let pending
        try {
          pending = fetchJson(path, { method: 'POST', body, signal: controller.signal })
        } catch (error) {
          pending = Promise.reject(error)
        }
        return Promise.resolve(pending).then(() => {
          if (generation !== memoryWriteGeneration.current || controller.signal.aborted) return undefined
          if (memoryWriteController.current === controller) memoryWriteController.current = null
          setMemoryWriteBusy(false)
          setMemoryWriteError(null)
          if (kind === 'update' || editingMemoryId === id) {
            setEditingMemoryId(null)
            setMemoryDraft('')
          }
          return runMemorySearch(scope)
        }, error => {
          if (generation !== memoryWriteGeneration.current || controller.signal.aborted || error?.name === 'AbortError') return undefined
          if (memoryWriteController.current === controller) memoryWriteController.current = null
          setMemoryWriteBusy(false)
          setMemoryWriteError(errorText(error, t))
          return undefined
        })
      }

      const renderLoadingOrError = (state, onRetry) => h('div', null,
        state.loading ? h('p', { role: 'status', style: styles.muted }, t('loading')) : null,
        state.error ? h('p', { role: 'alert', style: styles.error }, state.error) : null,
        state.error && onRetry ? h('button', { type: 'button', style: buttonStyle(false), onClick: onRetry }, t('retry')) : null,
      )

      const renderTaskSummary = (task, key) => h('div', { key: key || task.taskId, style: styles.card },
        h('div', null, `${t('taskStatus')}: ${formatStatus(task.status, t)}`),
        h('div', null, `${t('progressLabel')}: ${formatProgress(task, t)}`),
        h('div', null, `${t('knownCostLabel')}: ${formatKnownCost(task, t)}`),
      )

      const renderTasks = () => {
        const tasks = Array.isArray(tasksState.data?.tasks) ? tasksState.data.tasks : []
        const detailTask = detailState.data?.task
        return h('section', null,
          h('div', { style: styles.row },
            h('button', { type: 'button', style: buttonStyle(false), onClick: refreshTasks }, t('refresh')),
          ),
          renderLoadingOrError(tasksState, refreshTasks),
          !tasksState.loading && !tasksState.error && tasks.length === 0 ? h('p', { style: styles.muted }, t('noTasks')) : null,
          h('div', null, tasks.map(task => h('div', { key: task.taskId, style: styles.card },
            h('button', {
              type: 'button', style: buttonStyle(selectedTaskId === task.taskId),
              'aria-pressed': selectedTaskId === task.taskId, onClick: () => setSelectedTaskId(task.taskId),
            },
            h('div', null, task.taskId),
            h('div', null, `${t('taskStatus')}: ${formatStatus(task.status, t)}`),
            h('div', null, `${t('progressLabel')}: ${formatProgress(task, t)}`),
            h('div', null, `${t('knownCostLabel')}: ${formatKnownCost(task, t)}`)),
          ))),
          h('form', { onSubmit: createTask, style: styles.card },
            h('label', { style: styles.muted },
              t('objectiveLabel'),
              h('textarea', { value: objective, rows: 2, placeholder: t('objectivePlaceholder'), style: styles.input, onChange: event => setObjective(event.target.value) }),
            ),
            h('button', { type: 'submit', disabled: actionBusy || !objective.trim(), style: buttonStyle(false) }, actionBusy ? t('actionInProgress') : t('createTask')),
          ),
          h('section', { style: styles.card },
            h('h3', { style: { marginTop: 0, fontSize: '14px' } }, t('detailsTitle')),
            !selectedTaskId ? h('p', { style: styles.muted }, t('selectTaskHint')) : null,
            selectedTaskId ? renderLoadingOrError(detailState, refreshDetail) : null,
            detailTask ? renderTaskSummary(detailTask) : null,
            detailTask?.objective ? h('p', null, detailTask.objective) : null,
            selectedTaskId ? h('div', { style: styles.row },
              h('button', { type: 'button', disabled: actionBusy, style: buttonStyle(false), onClick: () => controlTask('pause') }, t('pause')),
              h('button', { type: 'button', disabled: actionBusy, style: buttonStyle(false), onClick: () => controlTask('resume') }, t('resume')),
              h('button', { type: 'button', disabled: actionBusy, style: buttonStyle(false), onClick: () => controlTask('cancel') }, t('cancel')),
            ) : null,
          ),
          actionError ? h('p', { role: 'alert', style: styles.error }, actionError) : null,
        )
      }

      const renderArtifacts = () => {
        const artifacts = Array.isArray(artifactsState.data?.artifacts) ? artifactsState.data.artifacts : []
        return h('section', null,
          h('div', { style: styles.row }, h('button', { type: 'button', style: buttonStyle(false), onClick: refreshArtifacts }, t('refresh'))),
          renderLoadingOrError(artifactsState, refreshArtifacts),
          !artifactsState.loading && !artifactsState.error && artifacts.length === 0 ? h('p', { style: styles.muted }, t('noArtifacts')) : null,
          h('div', null, artifacts.map((artifact, index) => {
            const ref = typeof artifact === 'string' ? artifact : artifact?.artifactId
            return h('div', { key: `${artifact?.taskId ?? ''}:${ref ?? index}:${index}`, style: styles.card },
              h('div', null, `${t('artifactRef')}: ${ref ?? t('unknown')}`),
              typeof artifact === 'object' && artifact !== null ? h('div', { style: styles.muted }, `${t('taskLabel')}: ${artifact.taskId ?? t('unknown')} · ${t('nodeLabel')}: ${artifact.nodeId ?? t('unknown')}`) : null,
            )
          })),
        )
      }

      const renderMemory = () => {
        const records = Array.isArray(memoryState.data?.records) ? memoryState.data.records : []
        const taskLayerBlocked = layer === 'task' && !selectedTaskId
        const layerOptions = [
          ['personal', t('layerPersonal')], ['project', t('layerProject')], ['experience', t('layerExperience')],
          ['task', t('layerTask')], ['working', t('layerWorking')],
        ]
        return h('section', null,
          h('form', { onSubmit: searchMemory },
            h('label', { style: styles.muted },
              t('memoryLayerLabel'),
              h('select', { value: layer, 'aria-label': t('memoryLayerLabel'), style: styles.input, onChange: event => setLayer(event.target.value) },
                layerOptions.map(([value, label]) => h('option', { key: value, value }, label))),
            ),
            h('label', { style: styles.muted },
              t('memoryQueryLabel'),
              h('input', { type: 'text', value: query, placeholder: t('memoryQueryPlaceholder'), style: styles.input, onChange: event => setQuery(event.target.value) }),
            ),
            h('button', { type: 'submit', disabled: memoryState.loading || memoryWriteBusy || !query.trim() || taskLayerBlocked, style: buttonStyle(false) }, t('searchMemory')),
          ),
          taskLayerBlocked ? h('p', { style: styles.muted }, t('selectTaskForMemory')) : null,
          memoryState.loading ? h('p', { role: 'status', style: styles.muted }, t('loading')) : null,
          memoryState.error ? h('p', { role: 'alert', style: styles.error }, memoryState.error) : null,
          memoryWriteError ? h('p', { role: 'alert', style: styles.error }, memoryWriteError) : null,
          (!memoryState.searched || !memoryState.data) && !memoryState.loading && !memoryState.error ? h('p', { style: styles.muted }, t('memoryPrompt')) : null,
          !memoryState.loading && !memoryState.error && memoryState.data?.available === false ? h('p', { style: styles.muted }, t('memoryUnavailable')) : null,
          !memoryState.loading && !memoryState.error && memoryState.data && memoryState.data.available !== false && records.length === 0 ? h('p', { style: styles.muted }, t('noMemoryRecords')) : null,
          h('div', null, records.map((record, index) => {
            const id = memoryRecordId(record)
            const isEditing = id !== null && editingMemoryId === id
            return h('div', { key: id ?? index, 'data-memory-id': id ?? undefined, style: styles.card },
              isEditing ? h('div', null,
                h('label', { style: styles.muted },
                  t('memoryEditLabel'),
                  h('textarea', { value: memoryDraft, rows: 3, 'aria-label': t('memoryEditLabel'), style: styles.input, onChange: event => setMemoryDraft(event.target.value) }),
                ),
                h('div', { style: styles.row },
                  h('button', { type: 'button', disabled: memoryWriteBusy || !memoryDraft.trim(), 'aria-busy': memoryWriteBusy, style: buttonStyle(false), onClick: event => runMemoryWrite('update', record, event) }, t('memorySave')),
                  h('button', { type: 'button', style: buttonStyle(false), onClick: cancelMemoryEdit }, t('memoryCancel')),
                ),
              ) : h('div', null, memoryRecordContent(record)),
              !isEditing && id !== null ? h('div', { style: styles.row },
                h('button', { type: 'button', disabled: memoryWriteBusy, style: buttonStyle(false), onClick: () => startMemoryEdit(record) }, t('memoryEdit')),
                h('button', { type: 'button', disabled: memoryWriteBusy, 'aria-busy': memoryWriteBusy, style: buttonStyle(false), onClick: event => runMemoryWrite('delete', record, event) }, t('memoryDelete')),
              ) : null,
            )
          })),
        )
      }

      const renderSettings = () => {
        const data = settingsState.data
        const capabilities = data?.capabilities
        const capabilityLines = capabilitySummaryLines(capabilities)
        const capabilityCount = Array.isArray(capabilities) ? capabilities.length : capabilities && typeof capabilities === 'object' ? Object.keys(capabilities).length : 0
        const diagnostics = diagnosticsState.data?.diagnostics
        return h('section', null,
          h('div', { style: styles.row }, h('button', { type: 'button', style: buttonStyle(false), onClick: refreshSettings }, t('refresh'))),
          renderLoadingOrError(settingsState, refreshSettings),
          data ? h('div', { style: styles.card },
            h('h3', { style: { marginTop: 0, fontSize: '14px' } }, t('capabilitiesTitle')),
            h('p', { style: styles.muted }, t('capabilityCount', { count: String(capabilityCount) })),
            capabilityLines.length ? h('ul', null, capabilityLines.map((line, index) => h('li', { key: index }, line))) : h('p', { style: styles.muted }, t('noCapabilities')),
            h('h3', { style: { fontSize: '14px' } }, t('settingsTitle')),
            h('pre', { style: styles.pre }, jsonText(data.settings)),
          ) : null,
          h('div', { style: styles.card },
            h('button', { type: 'button', 'aria-expanded': diagnosticsOpen, style: buttonStyle(diagnosticsOpen), onClick: () => setDiagnosticsOpen(value => !value) }, t('advancedDiagnostics')),
            diagnosticsOpen ? h('div', null,
              !selectedTaskId ? h('p', { style: styles.muted }, t('selectTaskForDiagnostics')) : null,
              selectedTaskId ? renderLoadingOrError(diagnosticsState, refreshDiagnostics) : null,
              selectedTaskId && !diagnosticsState.loading && !diagnosticsState.error && diagnostics !== undefined ? h('pre', { style: styles.pre }, jsonText(diagnostics)) : null,
            ) : null,
          ),
        )
      }

      const sections = [
        ['tasks', t('navTasks')], ['artifacts', t('navArtifacts')], ['memory', t('navMemory')], ['settings', t('navSettings')],
      ]
      return h('div', { style: styles.root },
        h('nav', { 'aria-label': t('navLabel'), style: styles.nav }, sections.map(([key, label]) =>
          h('button', { key, type: 'button', 'aria-pressed': section === key, style: buttonStyle(section === key), onClick: () => setSection(key) }, label))),
        section === 'tasks' ? renderTasks() : null,
        section === 'artifacts' ? renderArtifacts() : null,
        section === 'memory' ? renderMemory() : null,
        section === 'settings' ? renderSettings() : null,
      )
    }

    return {
      inject: ['slots', 'locale', 'sidebarRight', 'sidebarRightTabs'],
      apply(ctx) {
        ctx.effect(() => ctx.locale.register(NS, { en, zh }), 'agent-graph: locale')
        const t = ctx.locale.bind(NS)
        ctx.effect(() => ctx.sidebarRightTabs.register({
          id: ID,
          kind: KIND,
          title: () => t('tabTitle'),
          guide: [{
            id: 'intelligence',
            order: 40,
            title: () => t('guideTitle'),
            description: () => t('guideDescription'),
          }],
        }), 'agent-graph: tab type')
        ctx.effect(() => ctx.slots.inject('sidebar.right.pane.tab', () => ctx.slots.register({
          name: 'sidebar.right.pane.tab',
          key: ID,
          locale: NS,
        }, IntelligenceBody)), 'agent-graph: tab body')
        ctx.effect(() => ctx.slots.inject('sidebar.right.pane.tab.title', () => ctx.slots.register({
          name: 'sidebar.right.pane.tab.title',
          key: ID,
          locale: NS,
        }, IntelligenceTitle)), 'agent-graph: tab title')
      },
    }
  },
})
