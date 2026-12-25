import { createInterface } from 'node:readline'

const scenario = process.argv[2] ?? 'success'
const sessionId = 'kimi-fixture-session'
let promptId
const permissionRequests = new Map()

const send = value => process.stdout.write(`${JSON.stringify(value)}\n`)
const respond = (id, result) => send({ jsonrpc: '2.0', id, result })
const respondError = (id, message) => send({
  jsonrpc: '2.0', id, error: { code: -32603, message },
})
const notify = (method, params) => send({ jsonrpc: '2.0', method, params })
const chunk = text => notify('session/update', {
  sessionId,
  update: {
    sessionUpdate: 'agent_message_chunk',
    content: { type: 'text', text },
  },
})
const sessionUpdate = update => notify('session/update', { sessionId, update })

function beginPrompt(id) {
  promptId = id
  switch (scenario) {
    case 'success':
    case 'ignore-eof':
      notify('session/update', {
        sessionId,
        update: {
          sessionUpdate: 'agent_thought_chunk',
          content: { type: 'text', text: 'ignored thought' },
        },
      })
      chunk('fixture ')
      chunk('answer')
      respond(id, { stopReason: 'end_turn' })
      break
    case 'max_tokens':
      chunk('partial text')
      respond(id, { stopReason: 'max_tokens' })
      break
    case 'refusal':
      chunk('refusal text')
      respond(id, { stopReason: 'refusal' })
      break
    case 'max_turn_requests':
      chunk('limited text')
      respond(id, { stopReason: 'max_turn_requests' })
      break
    case 'permission':
    case 'permission-end-turn': {
      const permissionId = 'permission-1'
      permissionRequests.set(permissionId, id)
      send({
        jsonrpc: '2.0',
        id: permissionId,
        method: 'session/request_permission',
        params: {
          sessionId,
          toolCall: {
            toolCallId: 'fixture-tool',
            title: 'fixture private side effect',
            kind: 'execute',
          },
          options: [
            { optionId: 'allow', name: 'Allow', kind: 'allow_once' },
            { optionId: 'deny', name: 'Deny', kind: 'reject_once' },
          ],
        },
      })
      break
    }
    case 'mid-prompt-exit':
      chunk('partial process text')
      setImmediate(() => process.exit(7))
      break
    case 'trace':
      sessionUpdate({
        sessionUpdate: 'agent_thought_chunk',
        content: { type: 'text', text: 'CANARY_THOUGHT' },
      })
      sessionUpdate({
        sessionUpdate: 'tool_call',
        toolCallId: 'tool-1',
        kind: 'execute',
        status: 'in_progress',
        title: 'CANARY_TOOL_TITLE',
        rawInput: 'CANARY_RAW_INPUT',
      })
      sessionUpdate({
        sessionUpdate: 'tool_call_update',
        toolCallId: 'tool-1',
        status: 'completed',
        content: [{ type: 'content', content: { type: 'text', text: 'CANARY_TOOL_OUTPUT' } }],
      })
      sessionUpdate({
        sessionUpdate: 'tool_call',
        toolCallId: 'tool-2',
        kind: 'edit',
        status: 'pending',
        title: 'CANARY_EDIT_TITLE',
      })
      sessionUpdate({
        sessionUpdate: 'tool_call_update',
        toolCallId: 'tool-2',
        status: 'failed',
      })
      sessionUpdate({
        sessionUpdate: 'tool_call',
        toolCallId: 'tool-3',
        kind: 'read',
        status: 'pending',
        title: 'CANARY_READ_TITLE',
      })
      sessionUpdate({
        sessionUpdate: 'tool_call_update',
        toolCallId: 'tool-3',
        status: 'failed',
      })
      chunk('trace answer')
      respond(id, { stopReason: 'end_turn' })
      break
    case 'cancel':
      chunk('partial cancellation text')
      process.stderr.write('prompt-ready\n')
      break
    default:
      respond(id, { stopReason: 'refusal' })
  }
}

const lines = createInterface({ input: process.stdin })
lines.on('line', line => {
  if (!line.trim()) return
  const frame = JSON.parse(line)
  if (frame.method === 'initialize') {
    if (scenario === 'early-exit') process.exit(3)
    if (scenario === 'initialize-error') {
      respondError(frame.id, 'fixture private initialize failure')
      return
    }
    respond(frame.id, {
      protocolVersion: 1,
      agentCapabilities: {
        loadSession: scenario !== 'continuation-unsupported',
        sessionCapabilities: scenario === 'continuation-unsupported' ? {} : { resume: {} },
        promptCapabilities: { image: false, audio: false, embeddedContext: false },
      },
      authMethods: [],
    })
    return
  }
  if (frame.method === 'session/new') {
    if (scenario === 'new-session-error') {
      respondError(frame.id, 'fixture private new-session failure')
      return
    }
    respond(frame.id, { sessionId })
    return
  }
  if (frame.method === 'session/resume' || frame.method === 'session/load') {
    if (scenario === 'continuation-error') {
      respondError(frame.id, 'fixture private continuation failure')
      return
    }
    if (frame.params.sessionId !== sessionId) {
      respondError(frame.id, 'fixture unknown session')
      return
    }
    if (frame.method === 'session/load') {
      chunk('historical replay must not leak')
      sessionUpdate({
        sessionUpdate: 'tool_call',
        toolCallId: 'historical-tool',
        kind: 'read',
        status: 'completed',
        title: 'historical replay must not leak',
      })
    }
    respond(frame.id, { configOptions: [] })
    return
  }
  if (frame.method === 'session/prompt') {
    beginPrompt(frame.id)
    return
  }
  if (frame.method === 'session/cancel') {
    if (scenario === 'cancel') process.stderr.write('cancel-received\n')
    if (scenario === 'cancel' && promptId !== undefined) {
      respond(promptId, { stopReason: 'cancelled' })
      promptId = undefined
    }
    return
  }
  if (frame.id !== undefined && permissionRequests.has(frame.id)) {
    const id = permissionRequests.get(frame.id)
    permissionRequests.delete(frame.id)
    if (frame.result?.outcome?.outcome !== 'cancelled') {
      respond(id, { stopReason: 'refusal' })
      return
    }
    chunk('after denied permission')
    respond(id, { stopReason: scenario === 'permission-end-turn' ? 'end_turn' : 'refusal' })
    promptId = undefined
  }
})

if (scenario === 'ignore-eof') setInterval(() => {}, 1_000)
process.stdin.on('end', () => {
  if (scenario !== 'ignore-eof') process.exit(0)
})
