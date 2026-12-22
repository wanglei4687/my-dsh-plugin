import assert from 'node:assert/strict'
import { pathToFileURL } from 'node:url'

export const provider = 'agent00-fixture'
export const model = 'parent'
export const name = 'agent00-parent-adapter'
export const inject = ['llm']

export async function apply(ctx, config) {
  const { LlmAdapter } = await import(pathToFileURL(config.llmModule))
  class Agent00Adapter extends LlmAdapter {
    async resolveModel(providerId, modelId) {
      assert.equal(providerId, provider)
      assert.equal(modelId, model)
      return {
        provider: providerId, id: modelId, name: modelId, inputModalities: ['text'],
        context: { contextWindow: 65_536 },
      }
    }

    async *stream(options) {
      const request = options.messages.find(message => message.role === 'user' && message.content.some(
        block => block.type === 'text' && block.text.startsWith('AGENT00 '),
      ))
      assert.ok(request, 'missing AGENT-00 operation')
      const completed = options.messages.some(message => message.role === 'tool'
        && message.toolCallId === 'agent00-call')
      const operation = JSON.parse(request.content.find(block => block.type === 'text').text.slice(8))
      const block = completed
        ? { type: 'text', text: `AGENT00 ${operation.caseId} completed` }
        : { type: 'tool-call', id: 'agent00-call', name: 'agent00_control', arguments: JSON.stringify(operation) }
      yield { type: 'block-start', index: 0, blockType: block.type }
      yield { type: 'block-end', index: 0, block }
      yield { type: 'usage', usage: { inputTokens: 1, outputTokens: 1 } }
      yield { type: 'finish', reason: { kind: block.type === 'tool-call' ? 'tool-calls' : 'stop' } }
    }
  }
  ctx.effect(() => ctx.llm.registerAdapter([provider], new Agent00Adapter()))
}
