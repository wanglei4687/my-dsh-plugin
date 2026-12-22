import { randomUUID } from 'node:crypto'
import { existsSync } from 'node:fs'
import { mkdir, writeFile } from 'node:fs/promises'
import { createServer } from 'node:http'
import { join } from 'node:path'
import { createInterface } from 'node:readline'
import { spawn } from 'node:child_process'
import { pathToFileURL } from 'node:url'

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

async function close(server, responses) {
  for (const response of responses) response.destroy()
  await new Promise((resolve, reject) => {
    server.close(error => error ? reject(error) : resolve())
    server.closeAllConnections()
  })
}

function responseObject(text, model) {
  const message = {
    id: 'msg_agent00', type: 'message', status: 'completed', role: 'assistant',
    content: [{ type: 'output_text', annotations: [], logprobs: [], text }],
  }
  return {
    id: 'resp_agent00', object: 'response', created_at: 1, status: 'completed', background: false,
    error: null, incomplete_details: null, instructions: null, max_output_tokens: null,
    max_tool_calls: null, model, output: [message], parallel_tool_calls: true,
    previous_response_id: null, prompt_cache_key: null, prompt_cache_retention: null,
    reasoning: { effort: null, summary: null }, safety_identifier: null, service_tier: 'default',
    store: false, temperature: null, text: { format: { type: 'text' }, verbosity: 'medium' },
    tool_choice: 'auto', tools: [], top_logprobs: 0, top_p: null, truncation: 'disabled',
    usage: {
      input_tokens: 10, input_tokens_details: { cached_tokens: 0 }, output_tokens: 1,
      output_tokens_details: { reasoning_tokens: 0 }, total_tokens: 11,
    },
    user: null, metadata: {},
  }
}

function completeResponsesEvents(text, model) {
  const completed = responseObject(text, model)
  const message = completed.output[0]
  const part = message.content[0]
  return [
    { type: 'response.created', response: { ...completed, status: 'in_progress', output: [] } },
    { type: 'response.output_item.added', output_index: 0, item: { ...message, status: 'in_progress', content: [] } },
    { type: 'response.content_part.added', item_id: message.id, output_index: 0, content_index: 0, part: { ...part, text: '' } },
    { type: 'response.output_text.delta', item_id: message.id, output_index: 0, content_index: 0, delta: text, logprobs: [] },
    { type: 'response.output_text.done', item_id: message.id, output_index: 0, content_index: 0, text, logprobs: [] },
    { type: 'response.content_part.done', item_id: message.id, output_index: 0, content_index: 0, part },
    { type: 'response.output_item.done', output_index: 0, item: message },
    { type: 'response.completed', response: completed },
  ]
}

function functionCallEvents(name, args, model) {
  const item = {
    id: 'fc_agent00', type: 'function_call', status: 'completed', name,
    arguments: JSON.stringify(args), call_id: 'call_agent00',
  }
  const completed = { ...responseObject('', model), output: [item] }
  return [
    { type: 'response.created', response: { ...completed, status: 'in_progress', output: [] } },
    { type: 'response.output_item.added', output_index: 0, item: { ...item, status: 'in_progress', arguments: '' } },
    { type: 'response.function_call_arguments.delta', item_id: item.id, output_index: 0, delta: item.arguments },
    { type: 'response.function_call_arguments.done', item_id: item.id, output_index: 0, arguments: item.arguments },
    { type: 'response.output_item.done', output_index: 0, item },
    { type: 'response.completed', response: completed },
  ]
}

function inputTexts(body) {
  if (!Array.isArray(body.input)) return []
  return body.input.flatMap(item => Array.isArray(item?.content)
    ? item.content.flatMap(part => typeof part?.text === 'string' ? [part.text] : [])
    : [])
}

function taskOf(texts) {
  const matches = texts.join('\n').match(/CODEX_(?:DEFAULT|STATIC|FIRST|SECOND|PERMISSION|HOLD|DEADLINE|SERVICE_ERROR)/g)
  return matches?.at(-1) ?? 'CODEX_UNKNOWN'
}

export async function startResponsesFixture(readyDirectory) {
  await mkdir(readyDirectory, { recursive: true })
  const requests = []
  const responses = new Set()
  const counts = new Map()
  const server = createServer((request, response) => {
    responses.add(response)
    response.on('close', () => responses.delete(response))
    void readBody(request).then(async body => {
      const parsed = JSON.parse(body)
      const texts = inputTexts(parsed)
      const task = taskOf(texts)
      const count = (counts.get(task) ?? 0) + 1
      counts.set(task, count)
      const record = {
        method: request.method, path: request.url, authorization: request.headers.authorization,
        model: parsed.model, texts, task, count,
        inputTypes: Array.isArray(parsed.input) ? parsed.input.map(item => item?.type ?? 'unknown') : [],
        toolOutputs: Array.isArray(parsed.input) ? parsed.input.flatMap(item =>
          item?.type === 'function_call_output' ? [typeof item.output === 'string' ? item.output : JSON.stringify(item.output)] : []) : [],
      }
      requests.push(record)
      await writeFile(join(readyDirectory, `${task}.json`), JSON.stringify(record))
      if (task === 'CODEX_SERVICE_ERROR') {
        response.writeHead(503, { 'content-type': 'application/json' })
        response.end(JSON.stringify({ error: { message: 'AGENT00_PRIVATE_CANARY /private/agent00' } }))
        return
      }
      response.writeHead(200, {
        'content-type': 'text/event-stream', 'cache-control': 'no-cache',
        connection: 'keep-alive', 'x-request-id': 'req_agent00',
      })
      if (task === 'CODEX_HOLD' || task === 'CODEX_DEADLINE') return
      let events
      if (task === 'CODEX_PERMISSION' && count === 1) {
        const tools = Array.isArray(parsed.tools) ? parsed.tools : []
        const name = tools.some(tool => tool?.name === 'exec_command') ? 'exec_command' : 'shell_command'
        const args = name === 'exec_command'
          ? { cmd: 'touch approval-side-effect', sandbox_permissions: 'require_escalated', justification: 'AGENT-00 denial fixture' }
          : { command: 'touch approval-side-effect', sandbox_permissions: 'require_escalated', justification: 'AGENT-00 denial fixture' }
        events = functionCallEvents(name, args, parsed.model)
      } else {
        const answer = task === 'CODEX_FIRST' ? 'CODEX_ANSWER_FIRST'
          : task === 'CODEX_SECOND' ? 'CODEX_ANSWER_SECOND'
            : task === 'CODEX_PERMISSION' ? 'CODEX_PERMISSION_DENIED_FINAL'
              : `CODEX_ANSWER:${task}`
        events = completeResponsesEvents(answer, parsed.model)
      }
      for (const event of events) response.write(`data: ${JSON.stringify(event)}\n\n`)
      response.end('data: [DONE]\n\n')
    }).catch(error => response.destroy(error))
  })
  return {
    baseUrl: await listen(server), requests,
    close: () => close(server, responses),
  }
}

function chatChunk(model, delta, finishReason = null) {
  return {
    id: 'chatcmpl-agent00', object: 'chat.completion.chunk', created: 1, model,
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

export async function startChatFixture(readyDirectory, workspacesByKey = {}) {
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
      const toolResults = parsed.messages?.filter(message => message?.role === 'tool').map(message =>
        typeof message.content === 'string' ? message.content : JSON.stringify(message.content)) ?? []
      const record = {
        method: request.method, path: request.url, key, model: parsed.model,
        text, userText, userTaskText, task, hasToolResult, toolResults, messages: parsed.messages,
      }
      requests.push(record)
      const keyCount = (keyCounts.get(key) ?? 0) + 1
      keyCounts.set(key, keyCount)
      await writeFile(join(readyDirectory, `${key}-${keyCount}.json`), JSON.stringify(record))
      response.writeHead(200, {
        'content-type': 'text/event-stream', 'cache-control': 'no-cache', connection: 'keep-alive',
      })
      const write = chunk => response.write(`data: ${JSON.stringify(chunk)}\n\n`)
      if (task === 'KIMI_HOLD' || task === 'KIMI_DEADLINE' || task.startsWith('KIMI_CONCURRENT_')) {
        write(chatChunk(parsed.model, { role: 'assistant', content: `partial:${task}` }))
        const gate = join(readyDirectory, `${task}.release`)
        const poll = () => {
          if (response.destroyed || existsSync(gate)) {
            if (!response.destroyed) {
              if (task.startsWith('KIMI_CONCURRENT_')) {
                write(chatChunk(parsed.model, { content: `${workspacesByKey[key] ?? 'unknown'}:${task}` }))
              }
              write(chatChunk(parsed.model, {}, 'stop'))
              response.end('data: [DONE]\n\n')
            }
            return
          }
          setTimeout(poll, 20)
        }
        poll()
        return
      }
      if (task === 'KIMI_PERMISSION' && !hasToolResult) {
        write(chatChunk(parsed.model, {
          role: 'assistant', content: null,
          tool_calls: [{
            index: 0, id: 'call_agent00', type: 'function',
            function: {
              name: 'Bash',
              arguments: JSON.stringify({ command: 'touch kimi-permission-side-effect', description: 'AGENT-00 denial fixture' }),
            },
          }],
        }))
        write(chatChunk(parsed.model, {}, 'tool_calls'))
        response.end('data: [DONE]\n\n')
        return
      }
      const answer = task === 'KIMI_PERMISSION' ? 'KIMI_PERMISSION_DENIED_RESULT'
        : task.startsWith('KIMI_CONCURRENT_') ? `${workspacesByKey[key] ?? 'unknown'}:${task}`
          : `KIMI_ANSWER:${task}`
      write(chatChunk(parsed.model, { role: 'assistant', content: answer }))
      write(chatChunk(parsed.model, {}, 'stop'))
      response.end('data: [DONE]\n\n')
    }).catch(error => response.destroy(error))
  })
  return {
    baseUrl: await listen(server), requests,
    close: () => close(server, responses),
  }
}

function mockWrite(message) {
  process.stdout.write(JSON.stringify(message) + '\n')
}

function runMockAgent() {
  if (process.env.AGENT00_IGNORE_SIGTERM === '1') process.on('SIGTERM', () => {})
  const sessions = new Map()
  const pending = new Map()
  const requests = new Map()
  let nextId = 0
  let promptCancelled = false
  const answer = () => {
    if (process.env.MOCK_ECHO_CWD === '1') return `${process.cwd()}\n${[...sessions.values()][0] ?? ''}`
    if (process.env.MOCK_REPORT_ENV === '1') return JSON.stringify({
      ambient: process.env.AGENT00_AMBIENT_TOKEN ?? null,
      explicit: process.env.MOCK_EXPLICIT_KEY ?? null,
    })
    return process.env.MOCK_TEXT ?? 'mock child answer'
  }
  const finishPrompt = (id, stopReason) => {
    if (!pending.has(id)) return
    pending.delete(id)
    mockWrite({ jsonrpc: '2.0', id, result: { stopReason } })
  }
  const onPermission = message => {
    const request = requests.get(message.id)
    if (!request) return
    requests.delete(message.id)
    if (message.error || message.result?.outcome?.outcome !== 'selected') {
      promptCancelled = true
      if (process.env.MOCK_PERMISSION_IGNORE_DECISION !== '1') {
        finishPrompt(request, 'cancelled')
        return
      }
    }
    void emitPrompt(request)
  }
  const emitPrompt = async id => {
    if (process.env.MOCK_THOUGHT === '1') {
      mockWrite({ jsonrpc: '2.0', method: 'session/update', params: {
        sessionId: 'mock-session', update: {
          sessionUpdate: 'agent_thought_chunk', content: { type: 'text', text: 'MOCK_PRIVATE_THOUGHT' },
        },
      } })
    }
    mockWrite({ jsonrpc: '2.0', method: 'session/update', params: {
      sessionId: 'mock-session', update: {
        sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: answer() },
      },
    } })
    if (process.env.MOCK_READY_FILE) await writeFile(process.env.MOCK_READY_FILE, 'ready')
    if (process.env.MOCK_CRASH_AFTER_CHUNK === '1') process.exit(17)
    if (process.env.MOCK_HANG === '1') return
    finishPrompt(id, process.env.MOCK_STOP ?? 'end_turn')
  }
  const lines = createInterface({ input: process.stdin })
  lines.on('line', line => {
    if (!line.trim()) return
    const message = JSON.parse(line)
    if (message.id !== undefined && message.method === undefined) {
      onPermission(message)
      return
    }
    if (message.method === 'session/cancel') {
      if (process.env.MOCK_CRASH_ON_CANCEL === '1') process.exit(1)
      if (process.env.MOCK_IGNORE_CANCEL !== '1') {
        promptCancelled = true
        for (const id of [...pending.keys()]) finishPrompt(id, 'cancelled')
      }
      return
    }
    if (message.id === undefined) return
    const { id, method, params } = message
    if (method === 'initialize') {
      if (process.env.MOCK_CRASH_ON_INITIALIZE === '1') process.exit(11)
      if (process.env.MOCK_INITIALIZE_READY) {
        void writeFile(process.env.MOCK_INITIALIZE_READY, 'ready').then(() => {
          if (!process.env.MOCK_INITIALIZE_GO) mockWrite({ jsonrpc: '2.0', id, result: initializeResult(params) })
        })
        if (process.env.MOCK_INITIALIZE_GO) {
          const poll = () => {
            if (promptCancelled) return
            if (existsSync(process.env.MOCK_INITIALIZE_GO)) {
              mockWrite({ jsonrpc: '2.0', id, result: initializeResult(params) })
            } else setTimeout(poll, 20)
          }
          poll()
        }
        return
      }
      mockWrite({ jsonrpc: '2.0', id, result: initializeResult(params) })
      return
    }
    if (method === 'session/new') {
      sessions.set(params.sessionId ?? 'mock-session', params.cwd)
      if (process.env.MOCK_NEWSESSION_READY) {
        void writeFile(process.env.MOCK_NEWSESSION_READY, 'ready')
        const poll = () => {
          if (promptCancelled) return
          if (existsSync(process.env.MOCK_NEWSESSION_GO)) {
            mockWrite({ jsonrpc: '2.0', id, result: { sessionId: 'mock-session' } })
          } else setTimeout(poll, 20)
        }
        poll()
        return
      }
      mockWrite({ jsonrpc: '2.0', id, result: process.env.MOCK_MISSING_SESSION_ID === '1' ? {} : { sessionId: 'mock-session' } })
      return
    }
    if (method === 'session/prompt') {
      pending.set(id, true)
      if (process.env.MOCK_PROMPT_FILE) {
        void writeFile(process.env.MOCK_PROMPT_FILE, JSON.stringify(params.prompt))
      }
      if (process.env.MOCK_CRASH_ON_PROMPT === '1') process.exit(1)
      const release = () => {
        if (promptCancelled || pending.get(id) !== true) return
        if (process.env.MOCK_PERMISSION === '1') {
          const permissionId = `mock-reverse-${++nextId}`
          requests.set(permissionId, id)
          mockWrite({ jsonrpc: '2.0', id: permissionId, method: 'session/request_permission', params: {
            sessionId: params.sessionId,
            toolCall: { toolCallId: 'mock-call', title: 'mock side effect', kind: 'execute' },
            options: [{ optionId: 'yes', name: 'Allow', kind: 'allow_once' }],
          } })
          return
        }
        void emitPrompt(id)
      }
      if (process.env.MOCK_PROMPT_HOLD) {
        if (process.env.MOCK_READY_FILE) void writeFile(process.env.MOCK_READY_FILE, 'ready')
        const poll = () => {
          if (promptCancelled || pending.get(id) !== true) return
          if (existsSync(process.env.MOCK_PROMPT_HOLD)) setTimeout(poll, 20)
          else release()
        }
        poll()
      } else release()
    }
  })
  if (process.env.MOCK_DESCENDANT_FILE) {
    const child = spawn(process.execPath, ['-e', 'setInterval(() => {}, 1000)'], { stdio: 'ignore' })
    void writeFile(process.env.MOCK_DESCENDANT_FILE, String(child.pid))
  }
  if (process.env.MOCK_IGNORE_EOF === '1' || process.env.MOCK_IGNORE_CANCEL === '1') {
    setInterval(() => {}, 1000)
  }
}

function initializeResult(params) {
  return {
    protocolVersion: params.protocolVersion,
    agentCapabilities: { promptCapabilities: { image: true, audio: false, embeddedContext: false } },
    authMethods: [], agentInfo: { name: 'agent00-mock', version: '1.0.0' },
  }
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? '').href) runMockAgent()
