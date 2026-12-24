import { createInterface } from 'node:readline'

const scenario = process.argv[2] ?? 'success'
const THREAD_ID = 'thread-fixture'
const TURN_ID = 'turn-fixture'

const send = value => process.stdout.write(`${JSON.stringify(value)}\n`)
const respond = (id, result) => send({ jsonrpc: '2.0', id, result })
const notify = (method, params) => send({ jsonrpc: '2.0', method, params })
const agentMessage = (text, phase) => ({
  type: 'agentMessage', id: `msg-${Math.random().toString(36).slice(2)}`,
  text, phase, moderation: null, memoryCitation: null, delivery: null, questions: null,
})
const itemCompleted = item => notify('item/completed', { threadId: THREAD_ID, turnId: TURN_ID, item })
const turnCompleted = (status, error = null) => notify('turn/completed', {
  threadId: THREAD_ID,
  turn: { id: TURN_ID, clientTurnId: null, rootTurnId: TURN_ID, items: [], status, error },
})

const pendingApprovals = new Map()
let threadParams

function beginTurn(id, params) {
  respond(id, {
    turn: {
      id: TURN_ID, clientTurnId: null, rootTurnId: TURN_ID,
      items: [], status: 'inProgress', error: null,
    },
  })
  notify('turn/started', {
    threadId: THREAD_ID,
    turn: { id: TURN_ID, clientTurnId: null, rootTurnId: TURN_ID, items: [], status: 'inProgress', error: null },
  })
  switch (scenario) {
    case 'success':
      itemCompleted(agentMessage('fixture answer', 'final_answer'))
      turnCompleted('completed')
      break
    case 'model-effort':
      if (threadParams?.model === 'gpt-6.3-astra' && params?.effort === 'high') {
        itemCompleted(agentMessage('model effort answer', 'final_answer'))
        turnCompleted('completed')
      } else {
        turnCompleted('failed', { message: 'model or effort missing', codexErrorInfo: 'other' })
      }
      break
    case 'mixed-phases':
      itemCompleted(agentMessage('commentary text', 'commentary'))
      itemCompleted(agentMessage('unphased text', null))
      itemCompleted(agentMessage('partial text', 'partial_answer'))
      itemCompleted(agentMessage('final text', 'final_answer'))
      turnCompleted('completed')
      break
    case 'partial-only':
      itemCompleted(agentMessage('unphased text', null))
      itemCompleted(agentMessage('partial text', 'partial_answer'))
      turnCompleted('completed')
      break
    case 'unphased-only':
      itemCompleted(agentMessage('commentary text', 'commentary'))
      itemCompleted(agentMessage('unphased text', null))
      turnCompleted('completed')
      break
    case 'no-answer':
      itemCompleted(agentMessage('commentary text', 'commentary'))
      turnCompleted('completed')
      break
    case 'failed-model':
      turnCompleted('failed', { message: 'native detail stays in fixture', codexErrorInfo: 'modelNotFound' })
      break
    case 'failed-transport':
      turnCompleted('failed', {
        message: 'native detail stays in fixture',
        codexErrorInfo: { responseStreamDisconnected: { httpStatusCode: 503 } },
      })
      break
    case 'max-tokens':
      itemCompleted(agentMessage('partial text', 'partial_answer'))
      turnCompleted('failed', { message: 'native detail stays in fixture', codexErrorInfo: 'contextWindowExceeded' })
      break
    case 'approval': {
      const approvalId = 'approval-1'
      pendingApprovals.set(approvalId, () => {
        itemCompleted(agentMessage('after approval', 'final_answer'))
        turnCompleted('completed')
      })
      send({
        jsonrpc: '2.0', id: approvalId, method: 'item/commandExecution/requestApproval',
        params: { threadId: THREAD_ID, turnId: TURN_ID, availableDecisions: ['cancel', 'decline'] },
      })
      break
    }
    case 'unsupported-request': {
      const requestId = 'dynamic-1'
      pendingApprovals.set(requestId, () => {})
      send({
        jsonrpc: '2.0', id: requestId, method: 'item/tool/call',
        params: { threadId: THREAD_ID, turnId: TURN_ID, tool: 'fixture' },
      })
      break
    }
    case 'mid-turn-exit':
      setTimeout(() => process.exit(7), 20)
      break
    case 'cancel':
      break
    default:
      turnCompleted('failed', { message: 'unknown fixture scenario', codexErrorInfo: 'other' })
  }
}

const lines = createInterface({ input: process.stdin })
lines.on('line', line => {
  if (!line.trim()) return
  const frame = JSON.parse(line)
  if (frame.method === 'initialize') {
    if (scenario === 'early-exit') process.exit(3)
    respond(frame.id, { userAgent: 'fixture', codexHome: '/fixture', platformFamily: 'unix', platformOs: 'test' })
    return
  }
  if (frame.method === 'initialized') return
  if (frame.method === 'thread/start') {
    threadParams = frame.params
    respond(frame.id, {
      thread: {
        id: THREAD_ID,
        ephemeral: scenario === 'non-ephemeral' ? false : true,
      },
    })
    return
  }
  if (frame.method === 'turn/start') {
    beginTurn(frame.id, frame.params)
    return
  }
  if (frame.method === 'turn/interrupt') {
    respond(frame.id, {})
    turnCompleted('interrupted')
    return
  }
  if (frame.id !== undefined && pendingApprovals.has(frame.id)) {
    const settle = pendingApprovals.get(frame.id)
    pendingApprovals.delete(frame.id)
    settle(frame)
  }
})
process.stdin.on('end', () => process.exit(0))
