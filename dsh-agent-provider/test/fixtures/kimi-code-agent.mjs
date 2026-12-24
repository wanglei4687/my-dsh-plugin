import { createInterface } from 'node:readline'

const scenario = process.argv[2] ?? 'success'
const sessionId = 'kimi-fixture-session'
let promptId
const permissionRequests = new Map()

const send = value => process.stdout.write(`${JSON.stringify(value)}\n`)
const respond = (id, result) => send({ jsonrpc: '2.0', id, result })
const notify = (method, params) => send({ jsonrpc: '2.0', method, params })
const chunk = text => notify('session/update', {
  sessionId,
  update: {
    sessionUpdate: 'agent_message_chunk',
    content: { type: 'text', text },
  },
})

function beginPrompt(id) {
  promptId = id
  switch (scenario) {
    case 'success':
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
    case 'permission': {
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
    respond(frame.id, {
      protocolVersion: 1,
      agentCapabilities: {
        promptCapabilities: { image: false, audio: false, embeddedContext: false },
      },
      authMethods: [],
    })
    return
  }
  if (frame.method === 'session/new') {
    respond(frame.id, { sessionId })
    return
  }
  if (frame.method === 'session/prompt') {
    beginPrompt(frame.id)
    return
  }
  if (frame.method === 'session/cancel') {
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
    respond(id, { stopReason: 'refusal' })
    promptId = undefined
  }
})

process.stdin.on('end', () => process.exit(0))
