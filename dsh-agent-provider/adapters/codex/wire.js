import { JsonRpcLineTransport } from '@deepseek-ai/dsh-sdk-protocol'

export const CODEX_PROTOCOL_VERSION = '0.180.0'

function object(value, label) {
  if (value === null || typeof value !== 'object' || Array.isArray(value)) {
    throw new Error(`codex: app-server returned invalid ${label}`)
  }
  return value
}

function string(value, label) {
  if (typeof value !== 'string' || value.length === 0) {
    throw new Error(`codex: app-server returned invalid ${label}`)
  }
  return value
}

function unattendedDecision(params) {
  const available = params.availableDecisions
  if (available === undefined || available === null) return 'decline'
  if (Array.isArray(available)) {
    if (available.includes('cancel')) return 'cancel'
    if (available.includes('decline')) return 'decline'
  }
  throw new Error('codex: app-server offered no unattended approval decision')
}

function numericHttpStatus(value) {
  return typeof value === 'number' && Number.isInteger(value) && value >= 0 && value <= 65_535
    ? value
    : undefined
}

function objectFailureInfo(value) {
  const keys = Object.keys(value)
  const category = keys[0]
  if (keys.length !== 1 || category === undefined) return { category: 'unknown' }
  const detail = value[category]
  if (detail === null || typeof detail !== 'object' || Array.isArray(detail)) return { category: 'unknown' }
  switch (category) {
    case 'httpConnectionFailed':
    case 'responseStreamConnectionFailed':
    case 'responseStreamDisconnected':
    case 'responseTooManyFailedAttempts': {
      const httpStatus = numericHttpStatus(detail.httpStatusCode)
      return httpStatus === undefined ? { category: 'transport' } : { category: 'transport', httpStatus }
    }
    case 'activeTurnNotSteerable':
      return { category: 'product-error' }
    default:
      return { category: 'unknown' }
  }
}

function failureInfo(turn) {
  if (turn.status !== 'failed') return { category: 'unknown' }
  const error = turn.error
  if (error === null || typeof error !== 'object' || Array.isArray(error)) return { category: 'unknown' }
  const info = error.codexErrorInfo
  if (typeof info === 'string') {
    switch (info) {
      case 'contextWindowExceeded':
        return { category: 'limit', maxTokens: true }
      case 'sessionBudgetExceeded':
      case 'usageLimitExceeded':
      case 'apiKeySpendLimitExceeded':
      case 'projectSpendLimitExceeded':
      case 'organizationSpendLimitExceeded':
      case 'gatewaySpendLimitExceeded':
      case 'rateLimitExceeded':
        return { category: 'limit' }
      case 'serverOverloaded':
      case 'internalServerError':
      case 'policyCapacityUnavailable':
      case 'flexUnavailable':
        return { category: 'service' }
      case 'cyberPolicy':
      case 'bioPolicy':
      case 'misalignmentPolicyViolation':
      case 'unauthorized':
      case 'tooManyDenials':
      case 'inferenceHookDenied':
        return { category: 'access-policy' }
      case 'badRequest':
      case 'threadRollbackFailed':
      case 'modelNotFound':
      case 'other':
        return { category: 'product-error' }
      case 'sandboxError':
        return { category: 'access-policy', sandboxFailure: true }
      default:
        return { category: 'unknown' }
    }
  }
  return info !== null && typeof info === 'object' && !Array.isArray(info)
    ? objectFailureInfo(info)
    : { category: 'unknown' }
}

function unattendedDiagnostic(request, decision, reason) {
  return `Codex unattended decision (mode: never; request: ${request}; decision: ${decision}): ${reason}`
}

function thrown(value) {
  return value instanceof Error ? value : new Error(String(value))
}

const TRACE_ITEM_KINDS = new Map([
  ['reasoning', 'reasoning'],
  ['commandExecution', 'command'],
  ['fileChange', 'fileChange'],
  ['toolCall', 'toolCall'],
  ['mcpToolCall', 'toolCall'],
  ['dynamicToolCall', 'toolCall'],
  ['collabAgentToolCall', 'toolCall'],
  ['webSearch', 'toolCall'],
  ['imageView', 'toolCall'],
])
const TRACE_STATUSES = new Set(['completed', 'failed', 'declined'])

function abortError(signal) {
  return signal.reason instanceof Error
    ? signal.reason
    : new Error(`codex: app-server request aborted: ${String(signal.reason)}`)
}

async function raceAbort(pending, signal) {
  if (signal.aborted) {
    void pending.catch(() => {})
    throw abortError(signal)
  }
  let rejectAbort
  const aborted = new Promise((_resolve, reject) => { rejectAbort = reject })
  const onAbort = () => { rejectAbort(abortError(signal)) }
  signal.addEventListener('abort', onAbort, { once: true })
  try {
    return await Promise.race([pending, aborted])
  } finally {
    signal.removeEventListener('abort', onAbort)
  }
}

export class CodexWire {
  #input
  #transport
  #fatal = Promise.withResolvers()
  #threadId
  #turnId
  #pendingTurnId
  #turnCompleted
  #earlyTurnNotifications = []
  #lastFinalAnswer
  #lastPartialAnswer
  #lastUnphasedAnswer
  #diagnostic
  #failure
  #diagnosticOrder = 0
  #observationOrder = 0
  #trace
  #pendingDiagnostic
  #inputEnded = false
  #terminalObserved = false
  #closed = false

  constructor(input, output, model, effort, trace) {
    this.#input = input
    this.#trace = trace ?? null
    this.#transport = new JsonRpcLineTransport(input, output)
    void this.#fatal.promise.catch(() => {})
    this.#transport.onRequest((method, params) => this.#handleServerRequest(method, params))
    this.#transport.onNotification((method, params) => {
      try {
        this.#handleNotification(method, params)
      } catch (error) {
        this.#fatal.reject(thrown(error))
      }
    })
    input.on('error', this.#onInputError)
    input.on('end', this.#onInputEnd)
    output.on('error', this.#onOutputError)
    this.model = model
    this.effort = effort
  }

  start() {
    this.#transport.start()
  }

  endedBeforeTerminal() {
    return this.#inputEnded && !this.#terminalObserved
  }

  async initialize(signal) {
    object(await this.#guarded(this.#transport.request('initialize', {
      clientInfo: {
        name: 'dsh-agent-provider',
        title: 'DSH Agent Provider',
        version: '0.1.0',
      },
      capabilities: {
        experimentalApi: false,
        requestAttestation: false,
      },
    }, signal), signal), 'initialize response')
    this.#transport.notify('initialized')
    await this.#guarded(this.#transport.flush(), signal)
  }

  async startThread(cwd, signal) {
    const response = object(await this.#guarded(this.#transport.request('thread/start', {
      cwd,
      ephemeral: true,
      ...this.model === undefined ? {} : { model: this.model },
      approvalPolicy: 'never',
    }, signal), signal), 'thread/start response')
    const thread = object(response.thread, 'thread/start thread')
    this.#threadId = string(thread.id, 'thread/start thread id')
    if (thread.ephemeral !== true) {
      throw new Error('codex: app-server did not create an ephemeral thread')
    }
  }

  async runTurn(texts, signal) {
    const completion = Promise.withResolvers()
    this.#turnCompleted = completion
    try {
      const response = object(await this.#guarded(this.#transport.request('turn/start', {
        threadId: this.#threadId,
        input: texts.map(text => ({ type: 'text', text, text_elements: [] })),
        ...this.effort === undefined ? {} : { effort: this.effort },
      }, signal), signal), 'turn/start response')
      const turn = object(response.turn, 'turn/start turn')
      this.#commitTurnId(string(turn.id, 'turn/start turn id'))
    } catch (error) {
      this.#failure = { stage: 'turn-start', category: 'unknown' }
      throw error
    }

    let completed
    let terminal
    try {
      completed = await this.#guarded(completion.promise, signal)
      terminal = object(completed.params.turn, 'turn/completed turn')
    } catch (error) {
      this.#failure = { stage: 'turn', category: 'unknown' }
      throw error
    }
    const status = terminal.status
    if (status !== 'completed') {
      const parsed = failureInfo(terminal)
      this.#failure = parsed.httpStatus === undefined
        ? { stage: 'turn', category: parsed.category }
        : { stage: 'turn', category: parsed.category, httpStatus: parsed.httpStatus }
      if (parsed.sandboxFailure) {
        this.#recordDiagnostic('sandbox execution', 'failed', 'Codex reported a sandbox failure', completed.order)
      }
      if (parsed.maxTokens) {
        return { output: this.collectOutput(), stopReason: 'max-tokens' }
      }
      const detail = status === 'failed' ? `: ${parsed.category}` : ''
      throw new Error(`codex: Codex turn ended with status ${String(status)}${detail}`)
    }
    const output = this.collectOutput()
    if (output.length === 0) {
      this.#failure = { stage: 'turn', category: 'invalid-result' }
      throw new Error('codex: Codex completed without an answer')
    }
    return { output, stopReason: 'completed' }
  }

  interrupt() {
    if (this.#threadId === undefined || this.#turnId === undefined || this.#closed) return
    void this.#transport.request('turn/interrupt', {
      threadId: this.#threadId,
      turnId: this.#turnId,
    }).catch(() => {})
  }

  collectOutput() {
    const selected = this.#lastFinalAnswer ?? this.#lastPartialAnswer ?? this.#lastUnphasedAnswer
    return selected !== undefined && selected.trim().length > 0
      ? [{ type: 'text', text: selected }]
      : []
  }

  collectDiagnostic() {
    return this.#diagnostic
  }

  collectFailure() {
    return this.#failure
  }

  close() {
    if (this.#closed) return
    this.#closed = true
    this.#input.off('end', this.#onInputEnd)
    this.#transport.close()
  }

  async #guarded(pending, signal) {
    return raceAbort(Promise.race([this.#fatal.promise, pending]), signal)
  }

  #onInputError = error => {
    this.#fatal.reject(error)
  }

  #onOutputError = error => {
    this.#fatal.reject(error)
  }

  #onInputEnd = () => {
    this.#inputEnded = true
    this.#fatal.reject(new Error('codex: app-server protocol stream closed'))
  }

  #observePendingTurnId(id) {
    if (this.#turnCompleted === undefined) {
      throw new Error('codex: app-server referenced a turn before turn/start')
    }
    if (this.#pendingTurnId !== undefined && this.#pendingTurnId !== id) {
      throw new Error('codex: app-server referenced conflicting turns')
    }
    this.#pendingTurnId = id
  }

  #commitTurnId(id) {
    if (this.#pendingTurnId !== undefined && this.#pendingTurnId !== id) {
      throw new Error('codex: turn/start response did not match the active turn')
    }
    this.#turnId = id
    const pendingDiagnostic = this.#pendingDiagnostic
    this.#pendingDiagnostic = undefined
    if (pendingDiagnostic !== undefined) {
      this.#recordDiagnostic(
        pendingDiagnostic.request,
        pendingDiagnostic.decision,
        pendingDiagnostic.reason,
        pendingDiagnostic.order,
      )
    }
    const notifications = this.#earlyTurnNotifications.splice(0)
    for (const notification of notifications) {
      this.#handleNotification(notification.method, notification.params, notification.order)
    }
  }

  #validateRunIds(params, nullableTurn = false) {
    if (params.threadId !== this.#threadId) {
      throw new Error('codex: app-server request referenced another thread')
    }
    if (nullableTurn && params.turnId === null) return false
    const id = string(params.turnId, 'server request turn id')
    if (this.#turnId === undefined) {
      this.#observePendingTurnId(id)
      return true
    }
    if (id !== this.#turnId) {
      throw new Error('codex: app-server request referenced another turn')
    }
    return false
  }

  #recordRequestDiagnostic(provisional, request, decision, reason) {
    const order = this.#nextObservationOrder()
    if (provisional) {
      this.#pendingDiagnostic = { order, request, decision, reason }
      return
    }
    this.#recordDiagnostic(request, decision, reason, order)
  }

  #recordDiagnostic(request, decision, reason, order = this.#nextObservationOrder()) {
    if (order < this.#diagnosticOrder) return
    this.#diagnosticOrder = order
    this.#diagnostic = unattendedDiagnostic(request, decision, reason)
  }

  #nextObservationOrder() {
    this.#observationOrder += 1
    return this.#observationOrder
  }

  #recordDeclinedItem(item, order) {
    if (item.type === 'commandExecution' && item.status === 'declined') {
      this.#recordDiagnostic(
        'command execution', 'declined',
        'Codex declined the command under the selected permission mode', order,
      )
      return true
    }
    if (item.type === 'fileChange' && item.status === 'declined') {
      this.#recordDiagnostic(
        'file change', 'declined',
        'Codex declined the file change under the selected permission mode', order,
      )
      return true
    }
    return false
  }

  // Metadata-only observation. Item text, commands, paths and arguments are
  // never read here, and an observation failure never changes the turn.
  #observeTraceItem(item, phase) {
    if (this.#trace === null) return
    try {
      const kind = TRACE_ITEM_KINDS.get(item.type)
      if (kind === undefined) return
      const itemId = typeof item.id === 'string' ? item.id : null
      if (itemId === null || itemId.length === 0) return
      if (phase === 'completed') {
        const status = TRACE_STATUSES.has(item.status) ? item.status : undefined
        this.#trace.emit({ kind, itemId, phase, ...(status === undefined ? {} : { status }) })
      } else {
        this.#trace.emit({ kind, itemId, phase })
      }
    } catch {
      // Trace observation cannot change the run result.
    }
  }

  #handleServerRequest(method, params) {
    try {
      switch (method) {
        case 'item/commandExecution/requestApproval': {
          const provisional = this.#validateRunIds(params)
          const decision = unattendedDecision(params)
          this.#recordRequestDiagnostic(
            provisional, 'command approval', decision === 'cancel' ? 'cancelled' : 'declined',
            'the provider does not grant interactive approval',
          )
          return Promise.resolve({ decision })
        }
        case 'item/fileChange/requestApproval': {
          const provisional = this.#validateRunIds(params)
          const decision = unattendedDecision(params)
          this.#recordRequestDiagnostic(
            provisional, 'file approval', decision === 'cancel' ? 'cancelled' : 'declined',
            'the provider does not grant interactive approval',
          )
          return Promise.resolve({ decision })
        }
        case 'item/permissions/requestApproval':
          this.#recordRequestDiagnostic(
            this.#validateRunIds(params), 'permission grant', 'denied',
            'the provider grants no additional turn permissions',
          )
          return Promise.resolve({ permissions: {}, scope: 'turn' })
        case 'item/tool/requestUserInput':
          this.#recordRequestDiagnostic(
            this.#validateRunIds(params), 'user input', 'empty response',
            'the provider does not collect interactive answers',
          )
          return Promise.resolve({ answers: {} })
        case 'mcpServer/elicitation/request':
          this.#recordRequestDiagnostic(
            this.#validateRunIds(params, true), 'MCP elicitation', 'declined',
            'the provider does not collect interactive MCP input',
          )
          return Promise.resolve({ action: 'decline', content: null, _meta: null })
        default:
          throw new Error(`codex: unsupported app-server request ${JSON.stringify(method)}`)
      }
    } catch (error) {
      const normalized = thrown(error)
      this.#fatal.reject(normalized)
      return Promise.reject(normalized)
    }
  }

  #handleNotification(method, params, order) {
    if (method === 'turn/started') {
      const threadId = string(params.threadId, 'turn/started thread id')
      if (threadId !== this.#threadId) return
      const turn = object(params.turn, 'turn/started turn')
      if (this.#turnCompleted !== undefined && this.#turnId === undefined) {
        this.#observePendingTurnId(string(turn.id, 'turn/started turn id'))
      }
      return
    }
    if (method === 'item/started' || method === 'item/completed') {
      this.#handleItemNotification(method, params, order)
      return
    }
    if (method !== 'turn/completed') return
    const threadId = string(params.threadId, 'turn/completed thread id')
    if (threadId !== this.#threadId) return
    const turn = object(params.turn, 'turn/completed turn')
    const id = string(turn.id, 'turn/completed turn id')
    const turnCompleted = this.#turnCompleted
    if (turnCompleted === undefined) return
    if (this.#turnId === undefined) {
      this.#observePendingTurnId(id)
      this.#earlyTurnNotifications.push({ method, params, order: this.#nextObservationOrder() })
      return
    }
    if (id !== this.#turnId) return
    this.#terminalObserved = true
    if (!['completed', 'interrupted', 'failed'].includes(String(turn.status))) {
      throw new Error(`codex: app-server returned invalid terminal turn status ${String(turn.status)}`)
    }
    turnCompleted.resolve({ params, order: order ?? this.#nextObservationOrder() })
  }

  #handleItemNotification(method, params, order) {
    const threadId = string(params.threadId, `${method} thread id`)
    if (threadId !== this.#threadId) return
    const id = string(params.turnId, `${method} turn id`)
    if (this.#turnId === undefined) {
      if (this.#turnCompleted !== undefined) {
        this.#observePendingTurnId(id)
        this.#earlyTurnNotifications.push({ method, params, order: this.#nextObservationOrder() })
      }
      return
    }
    if (id !== this.#turnId) return
    const item = object(params.item, `${method} item`)
    if (method === 'item/started') {
      this.#observeTraceItem(item, 'started')
      return
    }
    this.#observeTraceItem(item, 'completed')
    if (this.#recordDeclinedItem(item, order)) return
    if (item.type !== 'agentMessage') return
    const text = typeof item.text === 'string'
      ? item.text
      : (() => { throw new Error('codex: app-server returned an invalid agent message') })()
    if (item.phase === 'final_answer') {
      this.#lastFinalAnswer = text
    } else if (item.phase === 'partial_answer') {
      this.#lastPartialAnswer = text
    } else if (item.phase === null) {
      this.#lastUnphasedAnswer = text
    } else if (item.phase !== 'commentary') {
      throw new Error(`codex: app-server returned an unknown agent message phase ${JSON.stringify(item.phase)}`)
    }
  }
}
