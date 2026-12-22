import assert from 'node:assert/strict'
import { pathToFileURL } from 'node:url'

export const provider = 'agent00-fixture'
export const model = 'parent'
export const name = 'agent02a-parent-adapter'
export const inject = ['llm']

export async function apply(ctx, config) {
  const { LlmAdapter } = await import(pathToFileURL(config.llmModule))
  class Agent02AParentAdapter extends LlmAdapter {
    async resolveModel(providerId, modelId) {
      assert.equal(providerId, provider)
      assert.equal(modelId, model)
      return {
        provider: providerId, id: modelId, name: modelId, inputModalities: ['text'],
        context: { contextWindow: 65_536 },
      }
    }

    async *stream(options) {
      const request = options.messages.findLast(message => message.role === 'user' && message.content.some(
        block => block.type === 'text' && block.text.startsWith('AGENT02A '),
      ))
      assert.ok(request, 'missing AGENT-02A operation')
      const operation = JSON.parse(request.content.find(block => block.type === 'text').text.slice(9))
      assert.equal(typeof operation.controlCallId, 'string')
      const toolCallId = `agent02a-call-${operation.controlCallId}`
      const completed = options.messages.some(message => message.role === 'tool'
        && message.toolCallId === toolCallId)
      const block = completed
        ? { type: 'text', text: `AGENT02A ${operation.caseId} completed` }
        : { type: 'tool-call', id: toolCallId, name: 'agent02a_control', arguments: JSON.stringify(operation) }
      yield { type: 'block-start', index: 0, blockType: block.type }
      yield { type: 'block-end', index: 0, block }
      yield { type: 'usage', usage: { inputTokens: 1, outputTokens: 1 } }
      yield { type: 'finish', reason: { kind: block.type === 'tool-call' ? 'tool-calls' : 'stop' } }
    }
  }
  ctx.effect(() => ctx.llm.registerAdapter([provider], new Agent02AParentAdapter()))
}
