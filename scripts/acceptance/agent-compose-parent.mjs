import assert from 'node:assert/strict'
import { pathToFileURL } from 'node:url'

export const provider = 'agent-compose-fixture'
export const model = 'parent'
export const name = 'agent-compose-parent-adapter'
export const inject = ['llm']

const PREFIX = 'AGENTCOMPOSE '

function textOf(message) {
  return message?.content?.find(block => block.type === 'text')?.text
}

export async function apply(ctx, config) {
  const { LlmAdapter } = await import(pathToFileURL(config.llmModule))
  class AgentComposeParentAdapter extends LlmAdapter {
    async resolveModel(providerId, modelId) {
      assert.equal(providerId, provider)
      assert.equal(modelId, model)
      return {
        provider: providerId, id: modelId, name: modelId, inputModalities: ['text'],
        context: { contextWindow: 65_536 },
      }
    }

    async *stream(options) {
      const latestUser = options.messages.findLast(message => message.role === 'user')
      const operationMessage = options.messages.findLast(message => message.role === 'user'
        && textOf(message)?.startsWith(PREFIX))
      let blocks
      if (latestUser?.source?.kind === 'subagent-settled' || !operationMessage) {
        blocks = [{ type: 'text', text: 'AGENTCOMPOSE completion received' }]
      } else {
        const operation = JSON.parse(textOf(operationMessage).slice(PREFIX.length))
        const callIds = operation.calls?.map(call => call.callId) ?? [operation.callId]
        const completed = callIds.every(callId => options.messages.some(message =>
          message.role === 'tool' && message.toolCallId === callId))
        if (completed) {
          blocks = [{ type: 'text', text: `AGENTCOMPOSE ${operation.caseId} acknowledged` }]
        } else {
          const calls = operation.calls ?? [{
            callId: operation.callId,
            tool: operation.operation === 'control' ? 'agentcompose_control' : operation.tool,
            args: operation.args,
          }]
          blocks = calls.map(call => ({
            type: 'tool-call', id: call.callId, name: call.tool, arguments: JSON.stringify(call.args),
          }))
        }
      }
      for (const [index, block] of blocks.entries()) {
        yield { type: 'block-start', index, blockType: block.type }
        yield { type: 'block-end', index, block }
      }
      yield { type: 'usage', usage: { inputTokens: 1, outputTokens: 1 } }
      yield { type: 'finish', reason: { kind: blocks[0].type === 'tool-call' ? 'tool-calls' : 'stop' } }
    }
  }
  ctx.effect(() => ctx.llm.registerAdapter([provider], new AgentComposeParentAdapter()))
}
