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
      createAndStartTask: 'Create and run task',
      createNeedsSession: 'Create and run requires a current session sessionId. Create a ready task instead or open a session first.',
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
      executionStatusLabel: 'Execution status',
      verificationStatusLabel: 'Verification status',
      sessionIdLabel: 'Session ID',
      currentStepLabel: 'Current step',
      assignedAgentsLabel: 'Assigned agents',
      historyLabel: 'History',
      noHistory: 'No history recorded yet.',
      failureLabel: 'Failure',
      retryableLabel: 'retryable',
      none: 'None',
      outputsLabel: 'Outputs',
      outputUnavailable: 'Output content unavailable.',
      noOutputs: 'No outputs available yet.',
      resultRefsLabel: 'Result references',
      resultRefLabel: 'Result ref',
      noResultRefs: 'No result references.',
      resourcesLabel: 'Resources',
      tokensLabel: 'Tokens',
      startTask: 'Start',
      approveTask: 'Approve',
      restartTask: 'Restart as new task',
      retryTask: 'Retry task',
      repairTask: 'Repair',
      reverifyTask: 'Reverify',
      reconcileTask: 'Reconcile',
      reconcileTitle: 'Reconcile UNKNOWN nodes',
      reconcileSelectNode: 'Select UNKNOWN node',
      reconcileOutcomeLabel: 'Outcome status',
      reconcileSelectOutcome: 'Select outcome',
      reconcileResultLabel: 'Result text or JSON (required for SUCCEEDED)',
      reconcileResultPlaceholder: 'Actual result text or JSON',
      reconcileAttemptIdLabel: 'Attempt ID (optional)',
      reconcileNodeRunIdLabel: 'Node run ID (optional)',
      reconcileRequiresContent: 'SUCCEEDED requires actual result text or JSON.',
      retry: 'Retry',
      pause: 'Pause',
      resume: 'Resume',
      cancel: 'Cancel',
      actionInProgress: 'Updating…',
      noArtifacts: 'No artifact references found.',
      artifactRef: 'Artifact ref',
      previewArtifact: 'Preview',
      closePreview: 'Close preview',
      artifactContentLabel: 'Artifact content',
      artifactUnavailable: 'Artifact content is unavailable.',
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
      selectTaskForWorkingMemory: 'Working memory search requires sessionId. Select a task with a sessionId first.',
      workingScopeNeedsSession: 'This working memory operation requires sessionId. Select a task with a sessionId first.',
      taskScopeNeedsTask: 'This task memory operation requires a selected task (taskId).',
      memoryNewSectionLabel: 'New memory (current layer)',
      memoryNewContentLabel: 'New memory content',
      memoryNewContentPlaceholder: 'Content to save explicitly',
      memoryTagsLabel: 'Tags (comma separated, optional)',
      memorySaveNew: 'Save new memory',
      memoryPin: 'Pin',
      memoryUnpin: 'Unpin',
      memoryPinnedLabel: 'Pinned',
      memoryHistoryButton: 'View history',
      memoryHistoryTitle: 'Memory history',
      memoryHistoryClose: 'Close history',
      noMemoryHistory: 'No history records found.',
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
      createAndStartTask: '创建并执行任务',
      createNeedsSession: '创建并执行需要当前会话的 sessionId；可改为创建就绪任务，或先进入会话。',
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
      executionStatusLabel: '执行状态',
      verificationStatusLabel: '验证状态',
      sessionIdLabel: '会话 ID',
      currentStepLabel: '当前步骤',
      assignedAgentsLabel: '执行代理',
      historyLabel: '历史记录',
      noHistory: '暂无历史记录。',
      failureLabel: '失败信息',
      retryableLabel: '可重试',
      none: '无',
      outputsLabel: '任务输出',
      outputUnavailable: '输出内容不可用。',
      noOutputs: '暂无可用输出。',
      resultRefsLabel: '结果引用',
      resultRefLabel: '结果引用',
      noResultRefs: '暂无结果引用。',
      resourcesLabel: '资源消耗',
      tokensLabel: 'Token 用量',
      startTask: '开始执行',
      approveTask: '批准继续',
      restartTask: '作为新任务重建',
      retryTask: '重试任务',
      repairTask: '修复',
      reverifyTask: '重新验证',
      reconcileTask: '状态协调',
      reconcileTitle: '协调 UNKNOWN 节点',
      reconcileSelectNode: '选择 UNKNOWN 节点',
      reconcileOutcomeLabel: '结果状态',
      reconcileSelectOutcome: '请选择结果状态',
      reconcileResultLabel: '结果文本或 JSON（SUCCEEDED 必填）',
      reconcileResultPlaceholder: '实际结果文本或 JSON',
      reconcileAttemptIdLabel: 'Attempt ID（可选）',
      reconcileNodeRunIdLabel: 'Node run ID（可选）',
      reconcileRequiresContent: 'SUCCEEDED 必须填写实际结果文本或 JSON。',
      retry: '重试',
      pause: '暂停',
      resume: '恢复',
      cancel: '取消',
      actionInProgress: '正在更新…',
      noArtifacts: '未找到产物引用。',
      artifactRef: '产物引用',
      previewArtifact: '预览',
      closePreview: '关闭预览',
      artifactContentLabel: '产物内容',
      artifactUnavailable: '产物内容不可用。',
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
      selectTaskForWorkingMemory: '搜索工作记忆需要 sessionId，请先选择带有 sessionId 的任务。',
      workingScopeNeedsSession: '工作记忆操作需要 sessionId，请先选择带有 sessionId 的任务。',
      taskScopeNeedsTask: '任务记忆操作需要已选择的任务（taskId）。',
      memoryNewSectionLabel: '新建记忆（当前层）',
      memoryNewContentLabel: '新记忆内容',
      memoryNewContentPlaceholder: '要显式保存的内容',
      memoryTagsLabel: '标签（逗号分隔，可选）',
      memorySaveNew: '保存新记忆',
      memoryPin: '固定',
      memoryUnpin: '取消固定',
      memoryPinnedLabel: '已固定',
      memoryHistoryButton: '查看历史',
      memoryHistoryTitle: '记忆历史',
      memoryHistoryClose: '关闭历史',
      noMemoryHistory: '未找到历史记录。',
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
        return JSON.stringify(value ?? null, null, 2) ?? 'null'
      } catch {
        return '[unserializable]'
      }
    }

    function objectiveText(objective) {
      if (typeof objective === 'string') return objective
      if (objective && typeof objective === 'object' && typeof objective.text === 'string') return objective.text
      return ''
    }

    const TASK_CONTROL_PATHS = {
      start: '/intelligence/tasks/start',
      pause: '/intelligence/tasks/pause',
      resume: '/intelligence/tasks/resume',
      cancel: '/intelligence/tasks/cancel',
      retry: '/intelligence/tasks/retry',
      repair: '/intelligence/tasks/repair',
      reverify: '/intelligence/tasks/reverify',
      restart: '/intelligence/tasks/restart',
      approve: '/intelligence/tasks/approve',
      reconcile: '/intelligence/tasks/reconcile',
    }
    const TASK_ACTION_LABELS = {
      start: 'startTask', pause: 'pause', resume: 'resume', cancel: 'cancel',
      retry: 'retryTask', repair: 'repairTask', reverify: 'reverifyTask',
      restart: 'restartTask', approve: 'approveTask', reconcile: 'reconcileTask',
    }
    const RECONCILE_OUTCOMES = ['SUCCEEDED', 'FAILED', 'CANCELLED', 'UNKNOWN']
    const emptyReconcileForm = () => ({ nodeId: '', outcome: '', resultText: '', attemptId: '', nodeRunId: '' })

    function unknownNodesOf(task) {
      return Array.isArray(task?.nodes) ? task.nodes.filter(node => node?.status === 'UNKNOWN' && typeof node?.nodeId === 'string' && node.nodeId) : []
    }

    function reconcileFormValid(form, unknownNodes, busy) {
      return !busy && Boolean(form.nodeId) && unknownNodes.some(node => node.nodeId === form.nodeId) &&
        RECONCILE_OUTCOMES.includes(form.outcome) &&
        (form.outcome !== 'SUCCEEDED' || Boolean(form.resultText.trim()))
    }

    function reconcileRequestBody(taskId, form) {
      const outcome = { status: form.outcome }
      const raw = form.resultText.trim()
      if (raw) {
        let parsed
        let parsedOk = true
        try { parsed = JSON.parse(raw) } catch { parsedOk = false }
        if (parsedOk && typeof parsed === 'string') outcome.text = parsed
        else if (parsedOk && parsed !== null && parsed !== undefined) outcome.structured = parsed
        else outcome.text = raw
      }
      return {
        taskId,
        nodeId: form.nodeId,
        outcome,
        ...(form.attemptId.trim() ? { attemptId: form.attemptId.trim() } : {}),
        ...(form.nodeRunId.trim() ? { nodeRunId: form.nodeRunId.trim() } : {}),
      }
    }

    function legalTaskActions(task) {
      const actions = new Set()
      if (!task || typeof task !== 'object') return actions
      if (task.availableActions && typeof task.availableActions === 'object' && !Array.isArray(task.availableActions)) {
        for (const [action, available] of Object.entries(task.availableActions)) {
          if (available === true && Object.hasOwn(TASK_CONTROL_PATHS, action)) actions.add(action)
        }
        return actions
      }
      const status = typeof task.status === 'string' ? task.status : ''
      const execution = typeof task.executionStatus === 'string' ? task.executionStatus : ''
      const verification = typeof task.verificationStatus === 'string' ? task.verificationStatus : ''
      const terminal = status === 'COMPLETED' || status === 'CANCELLED'
      if (status === 'READY' && (!execution || execution === 'PENDING')) actions.add('start')
      if (!terminal && (status === 'RUNNING' || (status !== 'PAUSED' && execution === 'RUNNING'))) actions.add('pause')
      if (status === 'PAUSED' && execution === 'PAUSED') actions.add('resume')
      if (!terminal && (['CREATED', 'PLANNING', 'READY', 'RUNNING', 'WAITING', 'PAUSED', 'VERIFYING', 'REPAIRING'].includes(status) ||
          ['PENDING', 'RUNNING', 'WAITING_APPROVAL', 'PAUSED'].includes(execution))) actions.add('cancel')
      if (status === 'FAILED' && execution === 'FAILED') actions.add('retry')
      if ((status === 'FAILED' || status === 'BLOCKED') && execution === 'SUCCEEDED' && verification !== 'PASS' &&
          !(Number.isSafeInteger(task.budget?.maxRepairs) && (task.repairCount ?? 0) >= task.budget.maxRepairs)) {
        actions.add('repair')
      }
      if (execution === 'SUCCEEDED' && !['RUNNING', 'VERIFYING', 'REPAIRING'].includes(status)) actions.add('reverify')
      if (['COMPLETED', 'FAILED', 'CANCELLED', 'BLOCKED', 'UNKNOWN'].includes(status)) actions.add('restart')
      const approvals = Array.isArray(task.nodes) ? task.nodes.filter(node => node?.status === 'BLOCKED' && node?.approval?.required === true && node?.approval?.approved !== true) : []
      if (execution === 'WAITING_APPROVAL' && approvals.length === 1) actions.add('approve')
      if (execution === 'UNKNOWN') actions.add('reconcile')
      return actions
    }

    function hasOutputEnvelope(value) {
      return value !== null && typeof value === 'object' && !Array.isArray(value) &&
        ['text', 'content', 'structured', 'blocks', 'resultRef', 'available'].some(key => Object.hasOwn(value, key))
    }

    function outputParts(value) {
      if (value === null || value === undefined) return { texts: [], structured: [], refs: [] }
      if (typeof value === 'string') return { texts: value ? [value] : [], structured: [], refs: [] }
      if (typeof value === 'number' || typeof value === 'boolean') return { texts: [String(value)], structured: [], refs: [] }
      if (typeof value !== 'object') return { texts: [], structured: [], refs: [] }
      if (!hasOutputEnvelope(value)) return { texts: [], structured: [value], refs: [] }
      const texts = []
      if (typeof value.text === 'string' && value.text) texts.push(value.text)
      if (typeof value.content === 'string' && value.content && value.content !== value.text) texts.push(value.content)
      if (Array.isArray(value.blocks)) {
        for (const block of value.blocks) {
          if (typeof block === 'string' && block) texts.push(block)
          else if (block && typeof block.text === 'string' && block.text) texts.push(block.text)
          else if (block && typeof block === 'object') texts.push(jsonText(block))
        }
      }
      const structured = value.structured !== undefined && value.structured !== null ? [value.structured] : []
      const refs = []
      if (typeof value.resultRef === 'string' && value.resultRef) refs.push(value.resultRef)
      else if (typeof value.resultRef === 'number' && Number.isFinite(value.resultRef)) refs.push(String(value.resultRef))
      return { texts, structured, refs }
    }

    function outputEntries(outputs) {
      if (Array.isArray(outputs)) {
        return outputs.map((value, index) => ({
          key: firstString(value?.nodeId, value?.id) || String(index),
          value,
        }))
      }
      if (hasOutputEnvelope(outputs)) return [{ key: firstString(outputs.nodeId) || 'output', value: outputs }]
      if (outputs && typeof outputs === 'object') return Object.entries(outputs).map(([key, value]) => ({ key, value }))
      return []
    }

    function assignedAgentsOf(task) {
      const found = []
      const push = value => {
        if (typeof value !== 'string') return
        const trimmed = value.trim()
        if (trimmed && !found.includes(trimmed)) found.push(trimmed)
      }
      if (Array.isArray(task?.assignedAgents)) {
        for (const item of task.assignedAgents) {
          if (typeof item === 'string') push(item)
          else if (item && typeof item === 'object') push(firstString(item.agentId, item.id, item.name, item.role, item.model))
        }
      }
      if (!found.length) {
        const nodes = task?.definition?.nodes || task?.plan?.definition?.nodes || task?.plan?.nodes
        if (Array.isArray(nodes)) {
          for (const node of nodes) push(firstString(node?.agentId, node?.role, node?.requirements?.agentId, node?.requirements?.role, node?.model))
        }
      }
      return found
    }

    function currentStepOf(task, t) {
      const step = task?.currentStep
      if (typeof step === 'string' && step.trim()) return step
      if (step && typeof step === 'object') {
        const label = firstString(step.nodeId, step.id, step.label, objectiveText(step.objective))
        if (label) return label
      }
      if (Array.isArray(task?.nodes)) {
        const active = task.nodes.find(node => node?.status === 'RUNNING') ||
          task.nodes.find(node => node?.status === 'UNKNOWN') ||
          task.nodes.find(node => node?.status === 'WAITING_APPROVAL')
        if (active?.nodeId) return `${active.nodeId} (${active.status})`
      }
      return t('none')
    }

    function historyEntriesOf(task) {
      if (Array.isArray(task?.history)) return task.history
      if (Array.isArray(task?.evidence?.events)) return task.evidence.events
      if (Array.isArray(task?.events)) return task.events
      if (Array.isArray(task?.attempts)) {
        return task.attempts.map(attempt => ({
          nodeId: attempt?.nodeId,
          attemptNumber: attempt?.attemptNumber,
          status: attempt?.status,
        }))
      }
      return []
    }

    function historyLine(entry) {
      if (typeof entry === 'string') return entry
      if (entry === null || entry === undefined) return ''
      if (typeof entry !== 'object') return String(entry)
      const nodeId = firstString(entry.nodeId, entry.data?.nodeId)
      const parts = []
      if (typeof entry.type === 'string') parts.push(entry.type)
      else if (typeof entry.event === 'string') parts.push(entry.event)
      if (nodeId) parts.push(nodeId)
      if (entry.attemptNumber !== undefined && entry.attemptNumber !== null) parts.push(`#${entry.attemptNumber}`)
      const outcome = firstString(entry.status, entry.outcome, entry.data?.status, entry.data?.outcome)
      if (outcome) parts.push(outcome)
      return parts.length ? parts.join(' · ') : jsonText(entry)
    }

    function failureText(failure, t) {
      if (failure === null || failure === undefined || failure === '') return t('none')
      if (typeof failure === 'string') return failure
      if (typeof failure !== 'object') return String(failure)
      const parts = [firstString(failure.category, failure.code), firstString(failure.message)].filter(Boolean)
      if (typeof failure.retryable === 'boolean') parts.push(`${t('retryableLabel')}: ${failure.retryable}`)
      return parts.length ? parts.join(' · ') : jsonText(failure)
    }

    function resultRefsOf(task) {
      const refs = []
      const push = (ref, nodeId) => {
        if (typeof ref !== 'string' || !ref) return
        if (refs.some(item => item.ref === ref && item.nodeId === (nodeId || null))) return
        refs.push({ ref, nodeId: nodeId || null })
      }
      if (Array.isArray(task?.artifacts)) {
        for (const item of task.artifacts) {
          if (typeof item === 'string') push(item, null)
          else push(item?.artifactId, typeof item?.nodeId === 'string' ? item.nodeId : null)
        }
      }
      for (const entry of outputEntries(task?.outputs)) {
        for (const ref of outputParts(entry.value).refs) push(ref, entry.key)
      }
      return refs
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

    function memoryOperationScope(record, layer, searchScope, selectedTaskId, selectedSessionId) {
      const scopeLayer = typeof record?.layer === 'string' && record.layer ? record.layer : layer
      const taskId = firstString(
        record?.taskId,
        record?.access?.taskId,
        scopeLayer === 'task' ? selectedTaskId : undefined,
        scopeLayer === 'task' ? searchScope?.taskId : undefined,
      )
      const sessionId = firstString(
        record?.sessionId,
        record?.access?.sessionId,
        record?.provenance?.sessionId,
        scopeLayer === 'working' ? selectedSessionId : undefined,
        scopeLayer === 'working' && searchScope?.layer === 'working' ? searchScope?.sessionId : undefined,
      )
      return { scopeLayer, taskId, sessionId }
    }

    function memoryScopeBlocked(scopeLayer, taskId, sessionId) {
      return (scopeLayer === 'working' && !sessionId) || (scopeLayer === 'task' && !taskId)
    }

    function memoryRecordPinned(record) {
      return record?.access?.pinned === true || record?.pinned === true
    }

    function memoryWritePayload(kind, record, layer, content, searchScope, selectedTaskId, selectedSessionId) {
      const { scopeLayer, taskId, sessionId } = memoryOperationScope(record, layer, searchScope, selectedTaskId, selectedSessionId)
      const base = {
        id: memoryRecordId(record),
        layer: scopeLayer,
        ...(taskId ? { taskId } : {}),
        ...(sessionId ? { sessionId } : {}),
      }
      if (kind === 'update') return { ...base, content }
      if (kind === 'pin' || kind === 'unpin') return { ...base, pinned: kind === 'pin' }
      return base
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
      const [reconcileForm, setReconcileForm] = React.useState(emptyReconcileForm)
      const currentSessionId = firstString(props?.sessionId, props?.session?.id, props?.currentSessionId, props?.session?.sessionId)
      const [artifactPreview, setArtifactPreview] = React.useState({ taskId: null, artifactId: null, loading: false, data: null, error: null })
      const artifactPreviewController = React.useRef(null)
      const artifactPreviewGeneration = React.useRef(0)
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
      const [newMemoryContent, setNewMemoryContent] = React.useState('')
      const [newMemoryTags, setNewMemoryTags] = React.useState('')
      const [memoryHistory, setMemoryHistory] = React.useState({ id: null, loading: false, data: null, error: null })
      const memoryHistoryController = React.useRef(null)
      const memoryHistoryGeneration = React.useRef(0)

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

      const taskList = Array.isArray(tasksState.data?.tasks) ? tasksState.data.tasks : []
      const rawDetailTask = detailState.data?.task
      const detailTask = rawDetailTask && selectedTaskId && rawDetailTask.taskId && rawDetailTask.taskId !== selectedTaskId ? null : (rawDetailTask || null)
      const selectedSummary = taskList.find(task => task?.taskId === selectedTaskId) || null
      const taskForControls = detailTask || selectedSummary
      const legalActions = legalTaskActions(taskForControls)
      const selectedSessionId = firstString(detailTask?.sessionId, selectedSummary?.sessionId)
      const unknownNodes = unknownNodesOf(detailTask || taskForControls)

      React.useEffect(() => () => {
        actionController.current?.abort()
        artifactPreviewController.current?.abort()
        artifactPreviewGeneration.current += 1
        memoryController.current?.abort()
        memoryWriteController.current?.abort()
        memoryHistoryController.current?.abort()
        memoryGeneration.current += 1
        memoryWriteGeneration.current += 1
        memoryHistoryGeneration.current += 1
      }, [])
      React.useEffect(() => {
        setReconcileForm(previous => (previous.nodeId || previous.outcome || previous.resultText || previous.attemptId || previous.nodeRunId ? emptyReconcileForm() : previous))
      }, [selectedTaskId])
      React.useEffect(() => {
        artifactPreviewGeneration.current += 1
        artifactPreviewController.current?.abort()
        artifactPreviewController.current = null
        setArtifactPreview(previous => (previous.loading ? { ...previous, loading: false } : previous))
        return undefined
      }, [section, selectedTaskId])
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
        memoryHistoryGeneration.current += 1
        memoryHistoryController.current?.abort()
        memoryHistoryController.current = null
        setMemoryState(previous => (previous.loading ? { ...previous, loading: false } : previous))
        setMemoryHistory(previous => (previous.id || previous.loading || previous.data || previous.error ? { id: null, loading: false, data: null, error: null } : previous))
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

      const createTask = (event, start = false) => {
        event?.preventDefault?.()
        const trimmed = objective.trim()
        const executeNow = start === true
        if (!trimmed || actionBusy || (executeNow && !currentSessionId)) return
        runAction(async signal => {
          const body = { objective: trimmed, start: executeNow, ...(currentSessionId ? { sessionId: currentSessionId } : {}) }
          const result = await fetchJson('/intelligence/tasks', { method: 'POST', body, signal })
          const createdId = result?.task?.taskId
          if (typeof createdId !== 'string' || !createdId) throw Object.assign(new Error('invalid response'), { code: 'invalid-response' })
          setObjective('')
          setSelectedTaskId(createdId)
          refreshTasks()
        })
      }

      const controlTask = action => {
        const path = TASK_CONTROL_PATHS[action]
        if (!selectedTaskId || !path || actionBusy || !legalActions.has(action)) return
        const approvalNode = action === 'approve' && Array.isArray(taskForControls?.nodes)
          ? taskForControls.nodes.find(node => node?.status === 'BLOCKED' && node?.approval?.required === true && node?.approval?.approved !== true)
          : null
        if (action === 'approve' && !approvalNode?.nodeId) return
        const body = {
          taskId: selectedTaskId,
          ...(approvalNode ? { nodeId: approvalNode.nodeId, approved: true } : {}),
          ...(action === 'restart' ? { start: false } : {}),
        }
        runAction(async signal => {
          await fetchJson(path, { method: 'POST', body, signal })
          refreshTasks()
          refreshDetail()
        })
      }

      const submitReconcile = event => {
        event?.preventDefault?.()
        if (!selectedTaskId || !reconcileFormValid(reconcileForm, unknownNodes, actionBusy)) return
        const body = reconcileRequestBody(selectedTaskId, reconcileForm)
        runAction(async signal => {
          await fetchJson('/intelligence/tasks/reconcile', { method: 'POST', body, signal })
          setReconcileForm(emptyReconcileForm())
          refreshTasks()
          refreshDetail()
        })
      }

      const previewArtifact = artifact => {
        const artifactId = typeof artifact === 'string' ? artifact : artifact?.artifactId
        const taskId = firstString(typeof artifact === 'object' ? artifact?.taskId : undefined, selectedTaskId)
        if (typeof artifactId !== 'string' || !artifactId || !taskId) return Promise.resolve()
        artifactPreviewController.current?.abort()
        const controller = new AbortController()
        artifactPreviewController.current = controller
        const generation = ++artifactPreviewGeneration.current
        setArtifactPreview({ taskId, artifactId, loading: true, data: null, error: null })
        let pending
        try {
          pending = fetchJson(`/intelligence/tasks/artifact?taskId=${encodeURIComponent(taskId)}&artifactId=${encodeURIComponent(artifactId)}`, { signal: controller.signal })
        } catch (error) {
          pending = Promise.reject(error)
        }
        return Promise.resolve(pending).then(data => {
          if (generation === artifactPreviewGeneration.current && !controller.signal.aborted) {
            if (artifactPreviewController.current === controller) artifactPreviewController.current = null
            setArtifactPreview({ taskId, artifactId, loading: false, data, error: null })
          }
        }, error => {
          if (generation === artifactPreviewGeneration.current && !controller.signal.aborted && error?.name !== 'AbortError') {
            if (artifactPreviewController.current === controller) artifactPreviewController.current = null
            setArtifactPreview({ taskId, artifactId, loading: false, data: null, error: errorText(error, t) })
          }
        })
      }

      const closeArtifactPreview = () => {
        artifactPreviewGeneration.current += 1
        artifactPreviewController.current?.abort()
        artifactPreviewController.current = null
        setArtifactPreview({ taskId: null, artifactId: null, loading: false, data: null, error: null })
      }

      const runMemorySearch = scope => {
        if (!scope?.query || !scope.layer || (scope.layer === 'working' && !scope.sessionId)) return Promise.resolve()
        memoryController.current?.abort()
        const controller = new AbortController()
        memoryController.current = controller
        const generation = ++memoryGeneration.current
        lastMemorySearch.current = scope
        const params = new URLSearchParams({ layer: scope.layer, query: scope.query, limit: '20' })
        if (scope.taskId) params.set('taskId', scope.taskId)
        if (scope.sessionId) params.set('sessionId', scope.sessionId)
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
        if (!trimmed || (layer === 'task' && !selectedTaskId) || (layer === 'working' && !selectedSessionId) || memoryState.loading || memoryWriteBusy) return
        return runMemorySearch({
          layer,
          query: trimmed,
          ...(layer === 'task' && selectedTaskId ? { taskId: selectedTaskId } : {}),
          ...((layer === 'working' || layer === 'task') && selectedSessionId ? { sessionId: selectedSessionId } : {}),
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

      const runMemoryPost = (path, body, onSuccess) => {
        const scope = lastMemorySearch.current || { layer, query: query.trim() }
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
        return Promise.resolve(pending).then(data => {
          if (generation !== memoryWriteGeneration.current || controller.signal.aborted) return undefined
          if (memoryWriteController.current === controller) memoryWriteController.current = null
          setMemoryWriteBusy(false)
          if (data?.available === false || data?.status === 'unavailable') {
            setMemoryWriteError(t('memoryUnavailable'))
            return undefined
          }
          setMemoryWriteError(null)
          onSuccess?.()
          return runMemorySearch(scope)
        }, error => {
          if (generation !== memoryWriteGeneration.current || controller.signal.aborted || error?.name === 'AbortError') return undefined
          if (memoryWriteController.current === controller) memoryWriteController.current = null
          setMemoryWriteBusy(false)
          setMemoryWriteError(errorText(error, t))
          return undefined
        })
      }

      const runMemoryWrite = (kind, record, event) => {
        event?.preventDefault?.()
        const id = memoryRecordId(record)
        if (!id || memoryWriteBusy || memoryWriteController.current) return Promise.resolve()
        if (kind === 'update' && !memoryDraft.trim()) return Promise.resolve()
        const scope = lastMemorySearch.current || { layer, query: query.trim() }
        const resolved = memoryOperationScope(record, layer, scope, selectedTaskId, selectedSessionId)
        if (memoryScopeBlocked(resolved.scopeLayer, resolved.taskId, resolved.sessionId)) return Promise.resolve()
        const body = memoryWritePayload(kind, record, layer, memoryDraft, scope, selectedTaskId, selectedSessionId)
        const path = kind === 'update' ? '/intelligence/memory/update' :
          kind === 'pin' || kind === 'unpin' ? '/intelligence/memory/pin' : '/intelligence/memory/delete'
        return runMemoryPost(path, body, () => {
          if (kind === 'update' || editingMemoryId === id) {
            setEditingMemoryId(null)
            setMemoryDraft('')
          }
        })
      }

      const runMemorySaveNew = event => {
        event?.preventDefault?.()
        if (memoryWriteBusy || memoryWriteController.current || !newMemoryContent.trim()) return Promise.resolve()
        const scope = lastMemorySearch.current
        const resolved = memoryOperationScope(null, layer, scope, selectedTaskId, selectedSessionId)
        if (memoryScopeBlocked(resolved.scopeLayer, resolved.taskId, resolved.sessionId)) return Promise.resolve()
        const tags = newMemoryTags.split(/[,，]/).map(tag => tag.trim()).filter(Boolean).slice(0, 64)
        const body = {
          layer: resolved.scopeLayer,
          content: newMemoryContent.trim(),
          ...(resolved.taskId ? { taskId: resolved.taskId } : {}),
          ...(resolved.sessionId ? { sessionId: resolved.sessionId } : {}),
          ...(tags.length ? { tags } : {}),
        }
        return runMemoryPost('/intelligence/memory/save', body, () => {
          setNewMemoryContent('')
          setNewMemoryTags('')
        })
      }

      const runMemoryHistory = (record, event) => {
        event?.preventDefault?.()
        const id = memoryRecordId(record)
        if (!id) return Promise.resolve()
        const scope = lastMemorySearch.current
        const resolved = memoryOperationScope(record, layer, scope, selectedTaskId, selectedSessionId)
        if (memoryScopeBlocked(resolved.scopeLayer, resolved.taskId, resolved.sessionId)) return Promise.resolve()
        memoryHistoryController.current?.abort()
        const controller = new AbortController()
        memoryHistoryController.current = controller
        const generation = ++memoryHistoryGeneration.current
        const params = new URLSearchParams({ id, layer: resolved.scopeLayer })
        if (resolved.taskId) params.set('taskId', resolved.taskId)
        if (resolved.sessionId) params.set('sessionId', resolved.sessionId)
        setMemoryHistory({ id, loading: true, data: null, error: null })
        let pending
        try {
          pending = fetchJson(`/intelligence/memory/history?${params.toString()}`, { signal: controller.signal })
        } catch (error) {
          pending = Promise.reject(error)
        }
        return Promise.resolve(pending).then(data => {
          if (generation === memoryHistoryGeneration.current && !controller.signal.aborted) {
            if (memoryHistoryController.current === controller) memoryHistoryController.current = null
            setMemoryHistory({ id, loading: false, data, error: null })
          }
        }, error => {
          if (generation === memoryHistoryGeneration.current && !controller.signal.aborted && error?.name !== 'AbortError') {
            if (memoryHistoryController.current === controller) memoryHistoryController.current = null
            setMemoryHistory({ id, loading: false, data: null, error: errorText(error, t) })
          }
        })
      }

      const closeMemoryHistory = event => {
        event?.preventDefault?.()
        memoryHistoryGeneration.current += 1
        memoryHistoryController.current?.abort()
        memoryHistoryController.current = null
        setMemoryHistory({ id: null, loading: false, data: null, error: null })
      }

      const renderLoadingOrError = (state, onRetry) => h('div', null,
        state.loading ? h('p', { role: 'status', style: styles.muted }, t('loading')) : null,
        state.error ? h('p', { role: 'alert', style: styles.error }, state.error) : null,
        state.error && onRetry ? h('button', { type: 'button', style: buttonStyle(false), onClick: onRetry }, t('retry')) : null,
      )

      const renderContentParts = (value, unavailableLabel) => {
        const parts = outputParts(value)
        if (!parts.texts.length && !parts.structured.length && !parts.refs.length) {
          return h('p', { style: styles.muted }, unavailableLabel)
        }
        return h('div', null,
          parts.texts.map((text, index) => h('p', { key: `text-${index}`, style: { whiteSpace: 'pre-wrap', margin: '4px 0' } }, text)),
          parts.structured.map((item, index) => h('pre', { key: `structured-${index}`, style: styles.pre }, jsonText(item))),
          parts.refs.map((ref, index) => h('div', { key: `ref-${index}` }, `${t('resultRefLabel')}: ${ref}`)),
        )
      }

      const renderArtifactPreview = () => {
        if (!artifactPreview.taskId && !artifactPreview.artifactId) return null
        const envelope = artifactPreview.data?.artifact && typeof artifactPreview.data.artifact === 'object'
          ? artifactPreview.data.artifact : artifactPreview.data
        const value = envelope && typeof envelope === 'object' && Object.hasOwn(envelope, 'value') ? envelope.value : envelope
        const unavailable = t('artifactUnavailable')
        return h('div', { style: styles.card, 'data-artifact-preview': artifactPreview.artifactId || undefined },
          h('div', { style: styles.row },
            h('strong', null, `${t('artifactContentLabel')}: ${artifactPreview.artifactId}`),
            h('button', { type: 'button', style: buttonStyle(false), onClick: closeArtifactPreview }, t('closePreview')),
          ),
          artifactPreview.loading ? h('p', { role: 'status', style: styles.muted }, t('loading')) : null,
          artifactPreview.error ? h('p', { role: 'alert', style: styles.error }, artifactPreview.error) : null,
          !artifactPreview.loading && !artifactPreview.error && artifactPreview.data !== null
            ? renderContentParts(value, unavailable) : null,
        )
      }

      const renderTaskSummary = (task, key) => h('div', { key: key || task.taskId, style: styles.card },
        h('div', null, `${t('taskStatus')}: ${formatStatus(task.status, t)}`),
        h('div', null, `${t('progressLabel')}: ${formatProgress(task, t)}`),
        h('div', null, `${t('knownCostLabel')}: ${formatKnownCost(task, t)}`),
      )

      const renderTaskDetailBody = task => {
        const agents = assignedAgentsOf(task)
        const history = historyEntriesOf(task).slice(-50).map(historyLine).filter(Boolean)
        const refs = resultRefsOf(task)
        const outputs = outputEntries(task.resultDetails ?? task.outputs)
        const objectiveValue = objectiveText(task.objective)
        const failure = task.failure ?? (Array.isArray(task.nodes) ? task.nodes.find(node => node?.failure)?.failure ?? null : null)
        const tokens = task.resources?.tokens
        return h('div', null,
          renderTaskSummary(task),
          h('div', null, `${t('executionStatusLabel')}: ${task.executionStatus || t('unknown')}`),
          h('div', null, `${t('verificationStatusLabel')}: ${task.verificationStatus || t('unknown')}`),
          h('div', { 'data-task-objective': 'true' }, `${t('objectiveLabel')}: ${objectiveValue || t('unknown')}`),
          h('div', null, `${t('sessionIdLabel')}: ${task.sessionId || t('unknown')}`),
          h('div', null, `${t('currentStepLabel')}: ${currentStepOf(task, t)}`),
          h('div', null, `${t('assignedAgentsLabel')}: ${agents.length ? agents.join(', ') : t('unknown')}`),
          h('div', null, `${t('tokensLabel')}: ${Number.isFinite(tokens) ? String(tokens) : t('unknown')}`),
          h('div', { style: { marginTop: '6px' } }, t('failureLabel')),
          h('p', { style: failure ? undefined : styles.muted }, failureText(failure, t)),
          h('div', { style: { marginTop: '6px' } }, t('outputsLabel')),
          outputs.length ? h('div', null, outputs.map(entry => h('div', { key: entry.key, 'data-output-node': entry.key, style: styles.card },
            h('div', { style: styles.muted }, `${t('nodeLabel')}: ${entry.key}`),
            renderContentParts(entry.value, t('outputUnavailable')),
          ))) : h('p', { style: styles.muted }, t('noOutputs')),
          h('div', { style: { marginTop: '6px' } }, t('resultRefsLabel')),
          refs.length ? h('ul', { style: { margin: '4px 0', paddingLeft: '18px' } }, refs.map((item, index) =>
            h('li', { key: `${item.ref}-${index}` },
              `${t('resultRefLabel')}: ${item.ref}${item.nodeId ? ` · ${t('nodeLabel')}: ${item.nodeId}` : ''} `,
              h('button', {
                type: 'button', style: buttonStyle(false), 'data-result-ref': item.ref,
                disabled: !task.taskId && !selectedTaskId,
                onClick: () => previewArtifact({ taskId: task.taskId || selectedTaskId, artifactId: item.ref }),
              }, t('previewArtifact')),
            ))) : h('p', { style: styles.muted }, t('noResultRefs')),
          h('div', { style: { marginTop: '6px' } }, t('historyLabel')),
          history.length ? h('ul', { style: { margin: '4px 0', paddingLeft: '18px' } }, history.map((line, index) => h('li', { key: index }, line))) : h('p', { style: styles.muted }, t('noHistory')),
          renderArtifactPreview(),
        )
      }

      const renderTasks = () => h('section', null,
        h('div', { style: styles.row },
          h('button', { type: 'button', style: buttonStyle(false), onClick: () => { refreshTasks(); if (selectedTaskId) refreshDetail() } }, t('refresh')),
        ),
        renderLoadingOrError(tasksState, refreshTasks),
        !tasksState.loading && !tasksState.error && taskList.length === 0 ? h('p', { style: styles.muted }, t('noTasks')) : null,
        h('div', null, taskList.map(task => h('div', { key: task.taskId, style: styles.card },
          h('button', {
            type: 'button', style: buttonStyle(selectedTaskId === task.taskId),
            'aria-pressed': selectedTaskId === task.taskId, onClick: () => setSelectedTaskId(task.taskId),
          },
          h('div', null, task.taskId),
          objectiveText(task.objective) ? h('div', null, objectiveText(task.objective)) : null,
          h('div', null, `${t('taskStatus')}: ${formatStatus(task.status, t)}`),
          h('div', null, `${t('progressLabel')}: ${formatProgress(task, t)}`),
          h('div', null, `${t('knownCostLabel')}: ${formatKnownCost(task, t)}`)),
        ))),
        h('form', { onSubmit: event => createTask(event, false), style: styles.card },
          h('label', { style: styles.muted },
            t('objectiveLabel'),
            h('textarea', { value: objective, rows: 2, placeholder: t('objectivePlaceholder'), style: styles.input, onChange: event => setObjective(event.target.value) }),
          ),
          h('div', { style: styles.row },
            h('button', { type: 'submit', disabled: actionBusy || !objective.trim(), style: buttonStyle(false) }, actionBusy ? t('actionInProgress') : t('createTask')),
            h('button', { type: 'button', disabled: actionBusy || !objective.trim() || !currentSessionId, style: buttonStyle(false), onClick: event => createTask(event, true) }, t('createAndStartTask')),
          ),
          !currentSessionId ? h('p', { style: styles.muted, 'data-create-session-hint': 'true' }, t('createNeedsSession')) : null,
        ),
        h('section', { style: styles.card },
          h('h3', { style: { marginTop: 0, fontSize: '14px' } }, t('detailsTitle')),
          !selectedTaskId ? h('p', { style: styles.muted }, t('selectTaskHint')) : null,
          selectedTaskId ? renderLoadingOrError(detailState, refreshDetail) : null,
          detailTask ? renderTaskDetailBody(detailTask) : null,
          selectedTaskId ? h('div', { style: styles.row },
            Object.keys(TASK_CONTROL_PATHS).filter(action => action !== 'reconcile' || unknownNodes.length === 0).map(action => h('button', {
              key: action, type: 'button', 'data-task-action': action,
              disabled: actionBusy || !taskForControls || !legalActions.has(action),
              style: buttonStyle(false), onClick: () => controlTask(action),
            }, t(TASK_ACTION_LABELS[action]))),
          ) : null,
          selectedTaskId && unknownNodes.length > 0 ? h('form', {
            style: { ...styles.card, marginTop: '8px' }, 'data-reconcile-form': 'true',
            onSubmit: submitReconcile,
          },
          h('h4', { style: { margin: '0 0 6px', fontSize: '13px' } }, t('reconcileTitle')),
          h('label', { style: styles.muted },
            t('reconcileSelectNode'),
            h('select', {
              value: reconcileForm.nodeId, 'aria-label': t('reconcileSelectNode'), style: styles.input,
              onChange: event => setReconcileForm(previous => ({ ...previous, nodeId: event.target.value })),
            },
            h('option', { value: '' }, t('reconcileSelectNode')),
            unknownNodes.map(node => h('option', { key: node.nodeId, value: node.nodeId }, `${node.nodeId} (${node.status})`))),
          ),
          h('label', { style: styles.muted },
            t('reconcileOutcomeLabel'),
            h('select', {
              value: reconcileForm.outcome, 'aria-label': t('reconcileOutcomeLabel'), style: styles.input,
              onChange: event => setReconcileForm(previous => ({ ...previous, outcome: event.target.value })),
            },
            h('option', { value: '' }, t('reconcileSelectOutcome')),
            RECONCILE_OUTCOMES.map(status => h('option', { key: status, value: status }, status))),
          ),
          h('label', { style: styles.muted },
            t('reconcileResultLabel'),
            h('textarea', {
              value: reconcileForm.resultText, rows: 3, 'aria-label': t('reconcileResultLabel'),
              placeholder: t('reconcileResultPlaceholder'), style: styles.input,
              onChange: event => setReconcileForm(previous => ({ ...previous, resultText: event.target.value })),
            }),
          ),
          reconcileForm.outcome === 'SUCCEEDED' && !reconcileForm.resultText.trim() ? h('p', { style: styles.muted }, t('reconcileRequiresContent')) : null,
          h('div', { style: styles.row },
            h('input', {
              type: 'text', value: reconcileForm.attemptId, 'aria-label': t('reconcileAttemptIdLabel'),
              placeholder: t('reconcileAttemptIdLabel'), style: { ...styles.input, flex: 1, minWidth: '140px' },
              onChange: event => setReconcileForm(previous => ({ ...previous, attemptId: event.target.value })),
            }),
            h('input', {
              type: 'text', value: reconcileForm.nodeRunId, 'aria-label': t('reconcileNodeRunIdLabel'),
              placeholder: t('reconcileNodeRunIdLabel'), style: { ...styles.input, flex: 1, minWidth: '140px' },
              onChange: event => setReconcileForm(previous => ({ ...previous, nodeRunId: event.target.value })),
            }),
          ),
          h('button', {
            type: 'submit', disabled: !reconcileFormValid(reconcileForm, unknownNodes, actionBusy), style: buttonStyle(false),
          }, t('reconcileTask')),
          ) : null,
        ),
        actionError ? h('p', { role: 'alert', style: styles.error }, actionError) : null,
      )

      const renderArtifacts = () => {
        const artifacts = Array.isArray(artifactsState.data?.artifacts) ? artifactsState.data.artifacts : []
        return h('section', null,
          h('div', { style: styles.row }, h('button', { type: 'button', style: buttonStyle(false), onClick: refreshArtifacts }, t('refresh'))),
          renderLoadingOrError(artifactsState, refreshArtifacts),
          !artifactsState.loading && !artifactsState.error && artifacts.length === 0 ? h('p', { style: styles.muted }, t('noArtifacts')) : null,
          renderArtifactPreview(),
          h('div', null, artifacts.map((artifact, index) => {
            const ref = typeof artifact === 'string' ? artifact : artifact?.artifactId
            const artifactTaskId = (typeof artifact === 'object' && artifact !== null ? artifact.taskId : undefined) || selectedTaskId
            const canPreview = typeof ref === 'string' && ref.length > 0 && Boolean(artifactTaskId)
            return h('div', {
              key: `${artifact?.taskId ?? ''}:${ref ?? index}:${index}`, style: styles.card,
              ...(ref ? { 'data-artifact-id': String(ref) } : {}),
            },
            h('div', null, `${t('artifactRef')}: ${ref ?? t('unknown')}`),
            typeof artifact === 'object' && artifact !== null ? h('div', { style: styles.muted }, `${t('taskLabel')}: ${artifact.taskId ?? t('unknown')} · ${t('nodeLabel')}: ${artifact.nodeId ?? t('unknown')}`) : null,
            h('button', {
              type: 'button', style: buttonStyle(false), disabled: !canPreview,
              onClick: () => previewArtifact(artifact),
            }, t('previewArtifact')),
            )
          })),
        )
      }

      const renderMemory = () => {
        const records = Array.isArray(memoryState.data?.records) ? memoryState.data.records : []
        const taskLayerBlocked = layer === 'task' && !selectedTaskId
        const workingLayerBlocked = layer === 'working' && !selectedSessionId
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
            h('button', { type: 'submit', disabled: memoryState.loading || memoryWriteBusy || !query.trim() || taskLayerBlocked || workingLayerBlocked, style: buttonStyle(false) }, t('searchMemory')),
          ),
          taskLayerBlocked ? h('p', { style: styles.muted }, t('selectTaskForMemory')) : null,
          workingLayerBlocked ? h('p', { style: styles.muted, 'data-memory-scope-hint': 'working' }, t('selectTaskForWorkingMemory')) : null,
          h('form', { onSubmit: runMemorySaveNew, style: styles.card, 'data-memory-save-form': 'true' },
            h('div', { style: styles.muted }, `${t('memoryNewSectionLabel')}: ${layer}`),
            h('label', { style: styles.muted },
              t('memoryNewContentLabel'),
              h('input', { type: 'text', value: newMemoryContent, 'aria-label': t('memoryNewContentLabel'), placeholder: t('memoryNewContentPlaceholder'), style: styles.input, onChange: event => setNewMemoryContent(event.target.value) }),
            ),
            h('label', { style: styles.muted },
              t('memoryTagsLabel'),
              h('input', { type: 'text', value: newMemoryTags, 'aria-label': t('memoryTagsLabel'), placeholder: t('memoryTagsLabel'), style: styles.input, onChange: event => setNewMemoryTags(event.target.value) }),
            ),
            h('button', {
              type: 'submit',
              disabled: memoryWriteBusy || !newMemoryContent.trim() || taskLayerBlocked || workingLayerBlocked,
              style: buttonStyle(false),
            }, t('memorySaveNew')),
            taskLayerBlocked ? h('p', { style: styles.muted }, t('taskScopeNeedsTask')) : null,
            workingLayerBlocked ? h('p', { style: styles.muted }, t('workingScopeNeedsSession')) : null,
          ),
          memoryState.loading ? h('p', { role: 'status', style: styles.muted }, t('loading')) : null,
          memoryState.error ? h('p', { role: 'alert', style: styles.error }, memoryState.error) : null,
          memoryWriteError ? h('p', { role: 'alert', style: styles.error }, memoryWriteError) : null,
          (!memoryState.searched || !memoryState.data) && !memoryState.loading && !memoryState.error ? h('p', { style: styles.muted }, t('memoryPrompt')) : null,
          !memoryState.loading && !memoryState.error && memoryState.data?.available === false ? h('p', { style: styles.muted }, t('memoryUnavailable')) : null,
          !memoryState.loading && !memoryState.error && memoryState.data && memoryState.data.available !== false && records.length === 0 ? h('p', { style: styles.muted }, t('noMemoryRecords')) : null,
          h('div', null, records.map((record, index) => {
            const id = memoryRecordId(record)
            const isEditing = id !== null && editingMemoryId === id
            const recordScope = memoryOperationScope(record, layer, lastMemorySearch.current, selectedTaskId, selectedSessionId)
            const scopeBlocked = memoryScopeBlocked(recordScope.scopeLayer, recordScope.taskId, recordScope.sessionId)
            const pinned = memoryRecordPinned(record)
            const showingHistory = id !== null && memoryHistory.id === id
            const historyRecords = showingHistory
              ? Array.isArray(memoryHistory.data?.records) ? memoryHistory.data.records : Array.isArray(memoryHistory.data) ? memoryHistory.data : []
              : []
            const historyUnavailable = showingHistory && (memoryHistory.data?.available === false || memoryHistory.data?.status === 'unavailable')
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
              pinned ? h('div', { style: styles.muted }, t('memoryPinnedLabel')) : null,
              !isEditing && id !== null ? h('div', { style: styles.row },
                h('button', { type: 'button', disabled: memoryWriteBusy, style: buttonStyle(false), onClick: () => startMemoryEdit(record) }, t('memoryEdit')),
                h('button', { type: 'button', disabled: memoryWriteBusy, 'aria-busy': memoryWriteBusy, style: buttonStyle(false), onClick: event => runMemoryWrite('delete', record, event) }, t('memoryDelete')),
                h('button', {
                  type: 'button', disabled: memoryWriteBusy || scopeBlocked, 'aria-busy': memoryWriteBusy,
                  'data-memory-pin-toggle': pinned ? 'unpin' : 'pin', style: buttonStyle(false),
                  onClick: event => runMemoryWrite(pinned ? 'unpin' : 'pin', record, event),
                }, t(pinned ? 'memoryUnpin' : 'memoryPin')),
                h('button', {
                  type: 'button', disabled: memoryWriteBusy || scopeBlocked,
                  'aria-expanded': showingHistory, 'data-memory-history-toggle': 'true', style: buttonStyle(false),
                  onClick: event => runMemoryHistory(record, event),
                }, t('memoryHistoryButton')),
              ) : null,
              showingHistory ? h('div', { style: styles.card, 'data-memory-history': id },
                h('div', { style: styles.row },
                  h('strong', null, t('memoryHistoryTitle')),
                  h('button', { type: 'button', style: buttonStyle(false), onClick: closeMemoryHistory }, t('memoryHistoryClose')),
                ),
                memoryHistory.loading ? h('p', { role: 'status', style: styles.muted }, t('loading')) : null,
                memoryHistory.error ? h('p', { role: 'alert', style: styles.error }, memoryHistory.error) : null,
                historyUnavailable ? h('p', { style: styles.muted }, t('memoryUnavailable')) : null,
                !memoryHistory.loading && !memoryHistory.error && !historyUnavailable && memoryHistory.data
                  ? historyRecords.length
                    ? h('ul', { style: { margin: '4px 0', paddingLeft: '18px' } }, historyRecords.map((item, itemIndex) =>
                      h('li', { key: memoryRecordId(item) ?? itemIndex },
                        `${memoryRecordContent(item)}${item?.updatedAt ? ` (${item.updatedAt})` : ''}`)))
                    : h('p', { style: styles.muted }, t('noMemoryHistory'))
                  : null,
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
