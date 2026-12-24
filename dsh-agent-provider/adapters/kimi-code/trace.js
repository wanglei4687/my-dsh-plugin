// Metadata-only folding for ACP session updates. Only identifiers, tool kinds
// and terminal statuses cross this boundary; titles, raw input and content stay
// inside the adapter.
const TERMINAL_STATUS = { completed: 'completed', failed: 'failed', cancelled: 'failed' }
const TOOL_KIND = {
  execute: 'command',
  edit: 'fileChange',
  delete: 'fileChange',
  move: 'fileChange',
  think: 'reasoning',
}

function kindOf(kind) {
  return TOOL_KIND[kind] ?? 'toolCall'
}

function toolCallId(update) {
  return typeof update?.toolCallId === 'string' && update.toolCallId.length > 0
    ? update.toolCallId
    : undefined
}

export function createKimiTrace(trace) {
  const toolCalls = new Map()
  let reasoningItemId = null
  let reasoningCount = 0

  function applyToolUpdate(update) {
    const id = toolCallId(update)
    if (id === undefined) return
    let state = toolCalls.get(id)
    if (!state) {
      state = { kind: kindOf(update.kind), started: false, completed: false }
      toolCalls.set(id, state)
    } else if (update.kind !== undefined) {
      state.kind = kindOf(update.kind)
    }
    if (!state.started) {
      state.started = true
      trace.emit({ kind: state.kind, itemId: id, phase: 'started' })
    }
    const status = TERMINAL_STATUS[update.status]
    if (status !== undefined && !state.completed) {
      state.completed = true
      trace.emit({ kind: state.kind, itemId: id, phase: 'completed', status })
    }
  }

  return {
    reasoningChunk() {
      if (reasoningItemId !== null) return
      reasoningCount += 1
      reasoningItemId = `reasoning-${reasoningCount}`
      trace.emit({ kind: 'reasoning', itemId: reasoningItemId, phase: 'started' })
    },
    closeReasoning() {
      if (reasoningItemId === null) return
      trace.emit({ kind: 'reasoning', itemId: reasoningItemId, phase: 'completed', status: 'completed' })
      reasoningItemId = null
    },
    toolCall(update) {
      applyToolUpdate(update)
    },
    toolCallUpdate(update) {
      // tool_call_update is a partial patch: omitted fields keep their folded value.
      applyToolUpdate(update)
    },
  }
}
