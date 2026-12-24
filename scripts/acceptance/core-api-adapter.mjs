import assert from 'node:assert/strict'
import { writeFileSync } from 'node:fs'
import { pathToFileURL } from 'node:url'

export const provider = 'acc-core-fixture'
export const parentModel = 'parent'
export const childModel = 'child'
export const rejectedModel = 'not-allowed'
export const name = 'acc-core-fixture-adapter'
export const inject = ['llm', 'sessionProjections']

export async function apply(ctx, config) {
  const { LlmAdapter, LlmError } = await import(pathToFileURL(config.llmModule))
  class FixtureAdapter extends LlmAdapter {
    async resolveModel(providerId, model) {
      assert.equal(providerId, provider)
      assert.ok([parentModel, childModel, rejectedModel].includes(model))
      return { provider: providerId, id: model, name: model, inputModalities: ['text'],
        context: { contextWindow: 65_536 } }
    }

    async *stream(options) {
      const results = options.messages.filter(message => message.role === 'tool')
      const selection = results.find(block => block.toolCallId === 'acc-select')
      const nativeCall = results.find(block => block.toolCallId === 'acc-start')
      const sawPrompt = text => options.messages.some(message => message.role === 'user' &&
        message.content.some(block => block.type === 'text' && block.text === text))
      if (sawPrompt('ACC error fixture')) throw new LlmError('Synthetic rate limit', 'RATE_LIMIT', { status: 429 })
      const rejected = sawPrompt('ACC deny fixture')
      const model = rejected ? rejectedModel : childModel
      let block
      if (options.model === childModel) {
        block = { type: 'text', text: 'ACC child completed' }
      } else if (!selection) {
        block = toolCall('acc-select', 'select_subagent_model', {
          task: 'verify', summary: 'Run a read-only synthetic fixture',
          tokens: 4096, tools: false, images: false, localOnly: true,
          strictModel: { provider, model },
        })
      } else if (!nativeCall) {
        const choice = JSON.parse(selection.content.find(part => part.type === 'text').text)
        if (rejected) {
          assert.equal(choice.route, null)
          block = { type: 'text', text: 'ACC route denied' }
        } else {
          assert.deepEqual(choice.route, { provider, model })
          assert.match(choice.descriptionPrefix, /^\[route-[0-9a-f-]+\]$/)
          block = toolCall('acc-start', 'subagent', {
            name: 'fixture-child', description: choice.descriptionPrefix + ' Check fixture child',
            prompt: 'Return the fixture marker', ...choice.route,
          })
        }
      } else {
        block = { type: 'text', text: 'ACC parent completed' }
      }
      yield { type: 'block-start', index: 0, blockType: block.type }
      yield { type: 'block-end', index: 0, block }
      yield { type: 'usage', usage: { inputTokens: 12, outputTokens: 6 } }
      yield { type: 'finish', reason: { kind: block.type === 'tool-call' ? 'tool-calls' : 'stop' } }
    }
  }
  if (typeof config.nativeUsagePath === 'string') {
    const usageBySession = {}
    ctx.effect(() => ctx.on('session/event', (session, event) => {
      if (event.type !== 'turn/end') return
      const usage = ctx.sessionProjections.getProjections(session, ['tokenUsage']).values.tokenUsage
      if (usage) usageBySession[session.id] = { ...usage }
      writeFileSync(config.nativeUsagePath, JSON.stringify(usageBySession))
    }, { global: true }), 'acc-core-fixture: native token usage oracle')
  }
  ctx.effect(() => ctx.llm.registerAdapter([provider], new FixtureAdapter()))
}

function toolCall(id, name, args) {
  return { type: 'tool-call', id, name, arguments: JSON.stringify(args) }
}
