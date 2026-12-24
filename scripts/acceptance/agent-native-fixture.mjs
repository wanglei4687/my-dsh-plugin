import { createHash } from 'node:crypto'
import { existsSync } from 'node:fs'
import { mkdir, writeFile } from 'node:fs/promises'
import { createServer } from 'node:http'
import { join } from 'node:path'

function readBody(request) {
  return new Promise((resolve, reject) => {
    let body = ''
    request.setEncoding('utf8')
    request.on('data', chunk => { body += chunk })
    request.on('end', () => resolve(body))
    request.on('error', reject)
  })
}

async function listen(server) {
  await new Promise((resolve, reject) => {
    server.once('error', reject)
    server.listen(0, '127.0.0.1', () => {
      server.off('error', reject)
      resolve()
    })
  })
  const address = server.address()
  if (address === null || typeof address === 'string') throw new Error('loopback fixture has no TCP port')
  return `http://127.0.0.1:${address.port}/v1`
}

function chatChunk(model, delta, finishReason = null) {
  return {
    id: 'chatcmpl-agent-native', object: 'chat.completion.chunk', created: 1, model,
    choices: [{ index: 0, delta, finish_reason: finishReason }],
  }
}

function chatText(body) {
  if (!Array.isArray(body.messages)) return ''
  return body.messages.flatMap(message => {
    if (typeof message?.content === 'string') return [message.content]
    if (Array.isArray(message?.content)) {
      return message.content.flatMap(part => typeof part?.text === 'string' ? [part.text] : [])
    }
    return []
  }).join('\n')
}

export async function startNativeChatFixture(readyDirectory, workspacesByKey = {}, handoffExpectations = {}) {
  await mkdir(readyDirectory, { recursive: true })
  const requests = []
  const responses = new Set()
  const keyCounts = new Map()
  const server = createServer((request, response) => {
    responses.add(response)
    response.on('close', () => responses.delete(response))
    void readBody(request).then(async body => {
      const parsed = JSON.parse(body)
      const authorization = request.headers.authorization ?? ''
      const key = authorization.replace(/^Bearer /, '')
      const text = chatText(parsed)
      const task = text.match(/KIMI_[A-Z0-9_]+/)?.[0] ?? 'KIMI_UNKNOWN'
      const hasToolResult = parsed.messages?.some(message => message?.role === 'tool') === true
      const userText = chatText({ messages: parsed.messages?.filter(message => message?.role === 'user') })
      const userTaskText = userText.replace(/<system-reminder>[\s\S]*?<\/system-reminder>/g, '').trim()
      const userTexts = (parsed.messages ?? []).filter(message => message?.role === 'user').flatMap(message => {
        if (typeof message?.content === 'string') return [message.content]
        if (Array.isArray(message?.content)) {
          return message.content.flatMap(part => typeof part?.text === 'string' ? [part.text] : [])
        }
        return []
      })
      const toolResults = parsed.messages?.filter(message => message?.role === 'tool').map(message =>
        typeof message.content === 'string' ? message.content : JSON.stringify(message.content)) ?? []
      requests.push({
        method: request.method, path: request.url, key, model: parsed.model,
        text, userText, userTaskText, userTexts, task, hasToolResult, toolResults, messages: parsed.messages,
      })
      const keyCount = (keyCounts.get(key) ?? 0) + 1
      keyCounts.set(key, keyCount)
      await writeFile(join(readyDirectory, `${key}-${keyCount}.json`), JSON.stringify(requests.at(-1)))
      response.writeHead(200, {
        'content-type': 'text/event-stream', 'cache-control': 'no-cache', connection: 'keep-alive',
      })
      const write = chunk => response.write(`data: ${JSON.stringify(chunk)}\n\n`)
      if (task.startsWith('KIMI_CONCURRENT_')) {
        const gate = join(readyDirectory, `${task}.release`)
        const poll = () => {
          if (response.destroyed) return
          if (!existsSync(gate)) {
            setTimeout(poll, 20)
            return
          }
          write(chatChunk(parsed.model, { role: 'assistant', content: `${workspacesByKey[key] ?? 'unknown'}:${task}` }))
          write(chatChunk(parsed.model, {}, 'stop'))
          response.end('data: [DONE]\n\n')
        }
        poll()
        return
      }
      if (task === 'KIMI_PERMISSION' && !hasToolResult) {
        write(chatChunk(parsed.model, {
          role: 'assistant', content: null,
          tool_calls: [{
            index: 0, id: 'call_agent_native', type: 'function',
            function: {
              name: 'Bash',
              arguments: JSON.stringify({ command: 'touch kimi-permission-side-effect', description: 'AGENT-NATIVE denial fixture' }),
            },
          }],
        }))
        write(chatChunk(parsed.model, {}, 'tool_calls'))
        response.end('data: [DONE]\n\n')
        return
      }
      if (Object.hasOwn(handoffExpectations, task)) {
        const expected = handoffExpectations[task]
        const matches = userTexts.filter(text => text === expected).length
        const proof = matches === 1
          ? createHash('sha256').update(expected).digest('hex').slice(0, 16)
          : `MISMATCH-${matches}`
        write(chatChunk(parsed.model, { role: 'assistant', content: `KIMI_HANDOFF_PROOF:${proof}` }))
        write(chatChunk(parsed.model, {}, 'stop'))
        response.end('data: [DONE]\n\n')
        return
      }
      const answer = task === 'KIMI_PERMISSION' ? 'KIMI_PERMISSION_DENIED_RESULT' : `KIMI_ANSWER:${task}`
      write(chatChunk(parsed.model, { role: 'assistant', content: answer }))
      write(chatChunk(parsed.model, {}, 'stop'))
      response.end('data: [DONE]\n\n')
    }).catch(error => response.destroy(error))
  })
  return {
    baseUrl: await listen(server), requests,
    async close() {
      for (const response of responses) response.destroy()
      await new Promise((resolve, reject) => {
        server.close(error => error ? reject(error) : resolve())
        server.closeAllConnections()
      })
    },
  }
}
