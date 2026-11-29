import { openStore } from './storage-sqlite.js'
import { homedir } from 'node:os'
import { isAbsolute, join } from 'node:path'
import { existsSync } from 'node:fs'
import { DatabaseSync } from 'node:sqlite'
import { load as loadVec } from 'sqlite-vec'
import { execFile } from 'node:child_process'
import { promisify } from 'node:util'
import { realpathSync } from 'node:fs'
import { createHash } from 'node:crypto'

const execFileAsync = promisify(execFile)

export const name = 'memory'
export const inject = ['tools', 'systemPrompt']

const RESULT_BUDGET = 4096

const MEMORY_PROMPT = [
  '## Long-term memory',
  'You have long-term memory tools: memory_save, memory_search, memory_update, memory_delete, memory_archive, memory_restore.',
  '- Save durable facts: user preferences, personal info, project conventions,',
  '  decisions worth keeping across sessions, and anything the user asks you to remember.',
  '- Keep each memory atomic and self-contained — it must make sense without',
  '  the original conversation.',
  '- Search when the user references past conversations, their preferences,',
  '  or anything you may have stored before.',
  '- Save personal defaults globally and repository conventions in project scope.',
  '  Include the reason and source of a decision when the user provides them.',
  '- For dependency, testing, or release tasks, consult the current repository first.',
  '  If it leaves the convention unclear, search project and global memory before acting.',
  '  Apply a relevant project convention ahead of a global default.',
  '- For corrections, find the existing entry and update its ID. Save a project-specific',
  '  exception separately so the personal default still applies elsewhere.',
].join('\n')

// ---------- config ----------

function validateConfig(raw) {
  if (!raw || typeof raw !== 'object') throw new Error('memory: config must be an object')
  const path = raw.databasePath ?? '~/Library/Application Support/dsh-memory/memory.sqlite3'
  if (typeof path !== 'string' || !path.trim()) throw new Error('memory: databasePath must be a path')
  const databasePath = path.startsWith('~/') ? join(homedir(), path.slice(2)) : path
  if (!isAbsolute(databasePath)) throw new Error('memory: databasePath must be absolute or start with ~/')

  const e = raw.embedding && typeof raw.embedding === 'object' ? raw.embedding : {}
  const provider = e.provider === 'openai-compatible' ? 'openai-compatible' : 'ollama'

  let baseUrl = typeof e.baseUrl === 'string' ? e.baseUrl.trim() : ''
  baseUrl = baseUrl.replace(/\/+$/, '')
  if (!baseUrl) throw new Error('memory: embedding.baseUrl is required')
  if (provider === 'ollama' && !baseUrl.endsWith('/v1')) {
    throw new Error('memory: ollama embedding.baseUrl must end with /v1 (e.g. http://127.0.0.1:11434/v1)')
  }

  const model = typeof e.model === 'string' ? e.model.trim() : ''
  if (!model) throw new Error('memory: embedding.model is required')

  const dimensions = Number.isInteger(e.dimensions) && e.dimensions > 0 ? e.dimensions : undefined
  if (!dimensions) throw new Error('memory: embedding.dimensions is required and must be a positive integer')

  const apiKey = typeof e.apiKey === 'string' && e.apiKey.trim() !== '' ? e.apiKey.trim() : undefined
  const revision = typeof e.revision === 'string' && e.revision.trim() !== '' ? e.revision.trim() : undefined

  return { databasePath, embedding: { provider, baseUrl, model, dimensions, apiKey, revision } }
}

// ---------- small helpers ----------

function cplen(s) {
  let n = 0
  for (const _ of s) n++
  return n
}

function expiration(days) {
  if (days === undefined) return null
  if (!Number.isSafeInteger(days) || days < 1 || days > 36500) throw new Error('ttlDays must be an integer from 1 to 36500')
  return new Date(Date.now() + days * 86400000).toISOString()
}

const ttlSchema = { type: 'integer', minimum: 1, maximum: 36500, description: 'Days until archive. Omit for permanent memory.' }

function normalizeContent(content) {
  if (typeof content !== 'string') throw new Error('content must be a string')
  const s = content.normalize('NFC').trim()
  const n = cplen(s)
  if (n < 1 || n > 512) throw new Error(`content must be 1–512 characters, got ${n}`)
  return s
}

function normalizeTags(tags) {
  if (tags === undefined || tags === null) return []
  if (!Array.isArray(tags)) throw new Error('tags must be an array of strings')
  if (tags.length > 8) throw new Error('at most 8 tags')
  const out = []
  for (const t of tags) {
    if (typeof t !== 'string') throw new Error('tags must be an array of strings')
    const s = t.trim()
    const n = cplen(s)
    if (n < 1 || n > 32) throw new Error('each tag must be 1–32 characters')
    out.push(s)
  }
  return out
}

function normalizeScope(scope) {
  if (scope !== 'global' && scope !== 'project') throw new Error('scope must be "global" or "project"')
  return scope
}

function normalizeId(id) {
  if (typeof id !== 'string' && typeof id !== 'number') throw new Error('id must be a positive decimal integer')
  const s = String(id).trim()
  if (!/^[1-9][0-9]*$/.test(s)) throw new Error('id must be a positive decimal integer')
  let n
  try { n = BigInt(s) } catch { throw new Error('id must be a positive decimal integer') }
  if (n < 1n || n > 9223372036854775807n) throw new Error('id out of range')
  return s
}

function normalizeSearch(args = {}) {
  const query = typeof args.query === 'string' ? args.query.normalize('NFC').trim() : ''
  const qn = cplen(query)
  if (qn < 1 || qn > 512) throw new Error(`query must be 1–512 characters, got ${qn}`)

  const limit = args.limit === undefined ? 5 : args.limit
  if (!Number.isInteger(limit) || limit < 1 || limit > 20) throw new Error('limit must be an integer 1–20')

  const minScore = args.minScore === undefined ? 0.3 : args.minScore
  if (typeof minScore !== 'number' || !Number.isFinite(minScore) || minScore < -1 || minScore > 1) {
    throw new Error('minScore must be a finite number in [-1, 1]')
  }

  const scope = args.scope
  if (scope !== undefined && scope !== 'global' && scope !== 'project') {
    throw new Error('scope must be "global" or "project"')
  }

  return { query, limit, minScore, scope }
}

function tagsUrl(baseUrl) {
  return baseUrl.replace(/\/v1$/, '/api/tags')
}

// ---------- embedding ----------

async function embedText(e, text) {
  const headers = { 'content-type': 'application/json' }
  if (e.apiKey) headers.authorization = `Bearer ${e.apiKey}`
  let res
  try {
    res = await fetch(`${e.baseUrl}/embeddings`, {
      method: 'POST',
      headers,
      body: JSON.stringify({ model: e.model, input: text }),
      signal: AbortSignal.timeout(30_000),
    })
  } catch (err) {
    throw new Error(`Embedding request failed: ${err.name === 'TimeoutError' ? 'timed out after 30s' : err.message}`)
  }
  if (!res.ok) throw new Error(`Embedding request failed (HTTP ${res.status})`)
  const body = await res.json()
  const v = body?.data?.[0]?.embedding
  if (!Array.isArray(v)) throw new Error('Embedding response missing data[0].embedding')
  if (v.length !== e.dimensions) throw new Error(`Expected ${e.dimensions} dimensions, got ${v.length}`)
  if (!v.every(Number.isFinite)) throw new Error('Embedding contains non-finite components')
  if (!v.some(x => x !== 0)) throw new Error('Embedding is the zero vector')
  return v
}

async function fetchOllamaRevision(e) {
  const url = tagsUrl(e.baseUrl)
  let res
  try {
    res = await fetch(url, { signal: AbortSignal.timeout(10_000) })
  } catch (err) {
    throw new Error(`Ollama tags request failed: ${err.name === 'TimeoutError' ? 'timeout' : err.message}`)
  }
  if (!res.ok) throw new Error(`Ollama tags request failed (HTTP ${res.status})`)
  const body = await res.json()
  const models = Array.isArray(body?.models) ? body.models : []
  const m = models.find(x => x.name === e.model || x.model === e.model)
  if (!m || typeof m.digest !== 'string') throw new Error(`Ollama model "${e.model}" not found at ${url}`)
  return m.digest
}

// ---------- project key ----------

function normalizeReal(p) {
  try { return realpathSync(p) } catch { return p }
}

// Returns { key, path } — key is the stable project_key hash, path is the
// human-readable repository root (or the cwd itself outside git).
async function resolveProjectInfo(exec) {
  const cwd = exec?.agent?.session?.header?.cwd
  if (typeof cwd !== 'string' || cwd.trim() === '') return null
  try {
    const { stdout } = await execFileAsync(
      'git',
      ['rev-parse', '--path-format=absolute', '--git-common-dir', '--show-toplevel'],
      { cwd, timeout: 5000 },
    )
    const lines = stdout.split('\n').map(s => s.trim()).filter(Boolean)
    const commonDir = lines[0]
    if (!commonDir) throw new Error('git: no common dir')
    return {
      key: createHash('sha256').update(`git:${normalizeReal(commonDir)}`).digest('hex'),
      path: lines[1] ? normalizeReal(lines[1]) : normalizeReal(cwd),
    }
  } catch {
    const dir = normalizeReal(cwd)
    return { key: createHash('sha256').update(`dir:${dir}`).digest('hex'), path: dir }
  }
}

function buildSearchResult(rows, budget = RESULT_BUDGET) {
  const memories = []
  let truncated = false
  for (const item of rows) {
    const candidate = memories.concat([item])
    if (cplen(JSON.stringify(candidate)) > budget) {
      truncated = true
      break
    }
    memories.push(item)
  }
  return { memories, truncated }
}

function renderSearch(_args, value) {
  const memories = Array.isArray(value?.memories) ? value.memories : []
  if (memories.length === 0) return [{ type: 'text', text: 'No memories found' }]
  const lines = memories.map(m => {
    const score = Number.isFinite(m.score) ? Number(m.score).toFixed(4) : 'n/a'
    const tags = Array.isArray(m.tags) ? m.tags.join(', ') : ''
    return `[${m.scope}] ${m.content} — id ${m.id}, cosine ${score}${m.rrfScore == null ? '' : ', RRF ' + m.rrfScore.toFixed(4)}${tags ? `, tags [${tags}]` : ''}`
  })
  const text = lines.join('\n') + (value.truncated ? '\n… (truncated)' : '')
  return [{ type: 'text', text }]
}

// ---------- status observation helpers ----------

function embeddingReasonCode(err) {
  const msg = String(err?.message ?? err ?? '')
  if (/timed out|timeout/i.test(msg)) return 'timeout'
  if (/HTTP 5\d\d/.test(msg)) return 'upstream_error'
  if (/HTTP 4\d\d/.test(msg)) return 'request_rejected'
  if (/dimension/i.test(msg)) return 'dimension_mismatch'
  return 'request_failed'
}

function failureReasonCode(err) {
  const msg = String(err?.message ?? err ?? '')
  if (/failed to embed memory/i.test(msg)) return 'embedding_failed'
  if (/not found/i.test(msg)) return 'not_found'
  if (/same content already exists/i.test(msg)) return 'conflict'
  if (/cannot determine the current project/i.test(msg)) return 'project_unresolved'
  if (/must be|at most|each tag|required|positive|integer|out of range|between/i.test(msg)) return 'invalid_args'
  return 'unknown'
}

// ---------- plugin entry ----------

export function apply(ctx, rawConfig) {
  const cfg = validateConfig(rawConfig)
  let store
  let closed = false
  // ---- runtime observations (per-process, cleared on unload) ----
  const observation = {
    revision: null,
    embedding: { at: null, ok: null, source: null, reasonCode: null },
  }
  const observe = {
    embedding(result) {
      observation.embedding = { at: new Date().toISOString(), ...result }
    },
  }

  // Per-session event log: sessionId -> events[] (newest first, capped).
  const SESSION_EVENT_LIMIT = 50
  const sessionLog = new Map()
  // Cross-session feed for the standalone web page (newest first, capped).
  const RECENT_LIMIT = 200
  const recentEvents = []
  function recordEvent(sessionId, tool, outcome, extra = {}) {
    if (sessionId == null) return
    const key = String(sessionId)
    const at = new Date().toISOString()
    const ev = { at, tool, outcome, ...extra }
    let events = sessionLog.get(key)
    if (!events) {
      events = []
      sessionLog.set(key, events)
    }
    events.unshift(ev)
    if (events.length > SESSION_EVENT_LIMIT) events.length = SESSION_EVENT_LIMIT
    recentEvents.unshift({ at, sessionId: key, tool, outcome, ...extra })
    if (recentEvents.length > RECENT_LIMIT) recentEvents.length = RECENT_LIMIT
  }
  function recordSuccess(sessionId, tool, result) {
    if (tool === 'memory_save' || tool === 'memory_update') {
      recordEvent(sessionId, tool, 'ok', { memoryId: result?.id })
    } else if (tool === 'memory_search') {
      recordEvent(sessionId, tool, 'ok', { hitCount: result?.memories?.length ?? 0 })
    } else {
      recordEvent(sessionId, tool, 'ok')
    }
  }
  function recordFailure(sessionId, tool, err) {
    recordEvent(sessionId, tool, 'failed', { reasonCode: failureReasonCode(err) })
  }
  function instrumentTool(tool) {
    const original = tool.execute
    tool.execute = async function (args, exec) {
      const sessionId = exec?.agent?.session?.id != null ? String(exec.agent.session.id) : null
      try {
        const result = await original(args, exec)
        recordSuccess(sessionId, tool.name, result)
        return result
      } catch (err) {
        recordFailure(sessionId, tool.name, err)
        throw err
      }
    }
    return tool
  }

  function ensureReady() {
    if (closed) throw new Error('Memory plugin unloaded')
    if (!store) store = openStore(cfg.databasePath)
    return store
  }

  async function embed(text) {
    try {
      const e = cfg.embedding
      const revision = observation.revision ?? (e.provider === 'ollama' ? await fetchOllamaRevision(e) : e.revision)
      if (!revision) throw new Error('memory: embedding.revision is required')
      const values = await embedText(e, text)
      const storage = ensureReady()
      if (!observation.revision) storage.bindModel(e.model, revision, e.dimensions)
      observation.revision = revision
      const vec = Buffer.from(Float32Array.from(values).buffer)
      observe.embedding({ ok: true, source: 'tool' })
      return vec
    } catch (err) {
      observe.embedding({ ok: false, source: 'tool', reasonCode: embeddingReasonCode(err) })
      ctx.logger?.warn?.(`memory: embedding failed: ${err.message}`)
      throw new Error('failed to embed memory: ' + err.message)
    }
  }

  const tools = [
    {
      name: 'memory_save',
      description:
        'Store a durable, self-contained fact in long-term memory. Returns a decimal-string ID. ' +
        'Saving the same content in the same scope returns the same ID and keeps the original tags and source.',
      parameters: {
        type: 'object',
        properties: {
          content: {
            type: 'string',
            description: 'The fact to remember, written to make sense on its own (1–512 characters after trimming).',
          },
          scope: {
            type: 'string',
            enum: ['global', 'project'],
            description: '"global" for personal defaults and preferences; "project" for the current repository\'s conventions.',
          },
          ttlDays: ttlSchema,
          tags: {
            type: 'array',
            items: { type: 'string' },
            description: 'Optional labels; at most 8, each 1–32 characters after trimming.',
          },
        },
        required: ['content', 'scope'],
      },
      output: {
        schema: {
          type: 'object',
          properties: { id: { type: 'string', description: 'Decimal-string ID of the saved memory.' } },
          required: ['id'],
          additionalProperties: false,
        },
        render(_args, value) {
          return [{ type: 'text', text: `Memory saved (id ${value.id})` }]
        },
      },
      async execute(args, exec) {
        const content = normalizeContent(args?.content)
        const scope = normalizeScope(args?.scope)
        const tags = normalizeTags(args?.tags)
        const expiresAt = expiration(args.ttlDays)
        const project = scope === 'project' ? await resolveProjectInfo(exec) : null
        if (scope === 'project' && !project) throw new Error('cannot determine the current project')
        const session = exec?.agent?.session?.id
        const embedding = await embed(content)
        return ensureReady().save(content, tags, embedding, project, session == null ? null : String(session), expiresAt)
      },
    },
    {
      name: 'memory_search',
      description:
        'Search long-term memory using hybrid, semantic, or offline keyword retrieval. Returns matching memories with their scope, content, tags, ' +
        'similarity score, and creation time, plus a truncated flag when the result budget cut items.',
      parameters: {
        type: 'object',
        properties: {
          mode: { type: 'string', enum: ['hybrid', 'semantic', 'keyword'], description: 'Defaults to hybrid, or semantic when minScore is supplied.' },
          archived: { type: 'boolean', description: 'Search only archived or expired memories.' },
          query: {
            type: 'string',
            description: 'What to find, phrased as a natural-language query (1–512 characters after trimming).',
          },
          scope: {
            type: 'string',
            enum: ['global', 'project'],
            description: 'Limit to "global" or "project"; omit to search the current project plus global (or only global when no project is detected).',
          },
          limit: { type: 'integer', minimum: 1, maximum: 20, default: 5, description: 'Maximum results, 1–20.' },
          minScore: { type: 'number', minimum: -1, maximum: 1, description: 'Minimum cosine similarity for the vector channel (default 0.3). Keyword hits are independent.' },
        },
        required: ['query'],
      },
      output: {
        schema: {
          type: 'object',
          properties: {
            memories: {
              type: 'array',
              items: {
                type: 'object',
                properties: {
                  id: { type: 'string' },
                  scope: { type: 'string' },
                  content: { type: 'string' },
                  tags: { type: 'array', items: { type: 'string' } },
                  score: { oneOf: [{ type: 'number' }, { type: 'null' }], description: 'Cosine similarity, null for keyword mode.' },
                  matchedBy: { type: 'array', items: { type: 'string' } },
                  rrfScore: { type: 'number' },
                  createdAt: { type: 'string' },
                },
                required: ['id', 'scope', 'content', 'tags', 'score', 'createdAt'],
                additionalProperties: false,
              },
            },
            truncated: { type: 'boolean' },
          },
          required: ['memories', 'truncated'],
          additionalProperties: false,
        },
        render: renderSearch,
      },
      async execute(args, exec) {
        const { query, limit, minScore, scope } = normalizeSearch(args)
        let projectKey = null
        if (scope === undefined || scope === 'project') {
          const proj = await resolveProjectInfo(exec)
          projectKey = proj === null ? null : proj.key
          if (scope === 'project' && projectKey === null) throw new Error('cannot determine the current project')
        }
        const mode = args.mode ?? (args.minScore === undefined ? 'hybrid' : 'semantic')
        if (!['semantic', 'hybrid', 'keyword'].includes(mode)) throw new Error('invalid search mode')
        if (args.archived !== undefined && typeof args.archived !== 'boolean') throw new Error('archived must be boolean')
        const vector = mode === 'keyword' ? null : await embed(query)
        return buildSearchResult(ensureReady().search({
          query, scope, key: projectKey, mode, limit, minScore, vector, archived: args.archived ?? false,
        }))
      },
    },
    {
      name: 'memory_delete',
      description:
        'Delete a visible memory by its ID (a global memory or one belonging to the current project). ' +
        'Returns { deleted: true }; fails with "memory #id not found" when the ID is absent or belongs to another project.',
      parameters: {
        type: 'object',
        properties: {
          id: { type: 'string', description: 'The memory ID (decimal string) from memory_search or memory_save.' },
        },
        required: ['id'],
      },
      output: {
        schema: {
          type: 'object',
          properties: { deleted: { type: 'boolean' } },
          required: ['deleted'],
          additionalProperties: false,
        },
        render(_args, _value) {
          return [{ type: 'text', text: 'Memory deleted' }]
        },
      },
      async execute(args, exec) {
        const id = normalizeId(args?.id)
        const projectKey = (await resolveProjectInfo(exec))?.key ?? null
        return ensureReady().remove(id, projectKey)
      },
    },
    {
      name: 'memory_update',
      description:
        'Correct an existing memory\'s content by its ID, keeping its scope, tags, source, and creation time. ' +
        'Returns the same ID. Fails with "same content already exists in this scope" on a same-scope content conflict, ' +
        'or "memory not found" when the ID is not visible.',
      parameters: {
        type: 'object',
        properties: {
          id: { type: 'string', description: 'The memory ID (decimal string) from memory_search or memory_save.' },
          content: { type: 'string', description: 'New self-contained content (1–512 characters after trimming).' },
        },
        required: ['id', 'content'],
      },
      output: {
        schema: {
          type: 'object',
          properties: { id: { type: 'string', description: 'Decimal-string ID of the updated memory.' } },
          required: ['id'],
          additionalProperties: false,
        },
        render(_args, value) {
          return [{ type: 'text', text: `Memory updated (id ${value.id})` }]
        },
      },
      async execute(args, exec) {
        const id = normalizeId(args?.id)
        const content = normalizeContent(args?.content)
        const projectKey = (await resolveProjectInfo(exec))?.key ?? null
        const vec = await embed(content)
        return ensureReady().update(id, projectKey, content, vec)
      },
    },
    ...['archive', 'restore'].map(action => ({
      name: 'memory_' + action,
      description: action === 'archive' ? 'Archive a visible memory by ID.' : 'Restore a visible archived or expired memory by ID. Omit ttlDays to keep it permanently.',
      parameters: { type: 'object', properties: { id: { type: 'string' }, ...(action === 'restore' ? { ttlDays: ttlSchema } : {}) }, required: ['id'] },
      output: { schema: { type: 'object', properties: { id: { type: 'string' } }, required: ['id'] },
        render(_args, value) { return [{ type: 'text', text: (action === 'archive' ? 'Archived' : 'Restored') + ' memory #' + value.id }] } },
      async execute(args, exec) {
        const id = normalizeId(args?.id)
        const key = (await resolveProjectInfo(exec))?.key ?? null
        return action === 'archive' ? ensureReady().archive(id, key) : ensureReady().restore(id, key, expiration(args.ttlDays))
      },
    })),
  ]

  for (const tool of tools) instrumentTool(tool)

  // ---- read-only snapshot / activity collection (bypasses ensureReady) ----

  function openReadonly() {
    const db = new DatabaseSync(cfg.databasePath, { readOnly: true, allowExtension: true })
    try {
      loadVec(db)
      db.enableLoadExtension(false)
      db.exec('BEGIN')
      return db
    } catch (error) {
      db.close()
      throw error
    }
  }

  function gatherFindings(db) {
    const names = new Set(db.prepare("SELECT name FROM sqlite_schema WHERE type='table'").all().map(row => row.name))
    const tables = { memories: names.has('dsh_memories'), model: names.has('dsh_memory_model'), fts: names.has('memory_fts') }
    const metaRow = tables.model ? db.prepare('SELECT model,revision,dimensions FROM dsh_memory_model').get() : null
    const schemaVersion = db.prepare('PRAGMA user_version').get().user_version
    return { tables, schemaVersion, metaRow, sqliteVec: db.prepare('SELECT vec_version() AS version').get().version }
  }

  function buildModel(findings) {
    return {
      provider: cfg.embedding.provider,
      configuredModel: cfg.embedding.model,
      configuredDimensions: cfg.embedding.dimensions,
      storedModel: findings?.metaRow?.model ?? null,
      storedDimensions: findings?.metaRow?.dimensions ?? null,
      storedRevision: findings?.metaRow?.revision ?? null,
      observedRevision: observation.revision ?? null,
    }
  }

  function buildModelCheck(findings, sampledAt) {
    if (!findings.tables.model || !findings.metaRow) {
      return { status: 'unverified', observedAt: sampledAt, reasonCode: 'metadata_missing' }
    }
    const m = findings.metaRow
    const expectedRevision = cfg.embedding.provider === 'ollama'
      ? observation.revision
      : cfg.embedding.revision
    const fields = []
    if (m.model !== cfg.embedding.model) fields.push('model')
    if (Number(m.dimensions) !== cfg.embedding.dimensions) fields.push('dimensions')
    const revisionUnverified = expectedRevision == null
    if (!revisionUnverified && m.revision !== expectedRevision) fields.push('revision')
    if (fields.length > 0) {
      return { status: 'fail', observedAt: sampledAt, reasonCode: 'config_mismatch', fields }
    }
    if (revisionUnverified) {
      return { status: 'unverified', observedAt: sampledAt, reasonCode: 'revision_unverified' }
    }
    return { status: 'ok', observedAt: sampledAt }
  }

  function buildEmbeddingCheck() {
    const e = observation.embedding
    if (e.at == null) return { status: 'unverified', reasonCode: 'no_calls' }
    if (e.ok) return { status: 'ok', observedAt: e.at, source: e.source }
    return { status: 'fail', observedAt: e.at, source: e.source, reasonCode: e.reasonCode ?? 'request_failed' }
  }

  function computeSummary(findings, modelCheck) {
    if (!findings.tables.memories && !findings.tables.model) return 'awaiting_init'
    if (findings.schemaVersion !== 1 || !findings.tables.memories || !findings.tables.model || !findings.tables.fts) return 'schema_mismatch'
    if (modelCheck.status === 'fail') return 'schema_mismatch'
    if (observation.embedding.at != null && observation.embedding.ok === false) return 'embedding_failed'
    if (modelCheck.status === 'unverified') return 'unverified'
    return 'readable'
  }

  async function collectSnapshot() {
    const sampledAt = new Date().toISOString()
    let client
    try {
      client = openReadonly()
    } catch {
      return {
        sampledAt,
        summary: existsSync(cfg.databasePath) ? 'cannot_connect' : 'awaiting_init',
        inventory: null,
        checks: [
          { status: 'fail', reasonCode: 'connect_failed' },
          { status: 'unverified', reasonCode: 'no_connection' },
          { status: 'unverified', reasonCode: 'no_connection' },
          buildEmbeddingCheck(),
        ],
        model: buildModel(null),
      }
    }
    try {
      const findings = gatherFindings(client)
      let inventory = null
      if (findings.tables.memories) {
        try {
          inventory = client.prepare(`
            SELECT count(*) AS total, count(*) FILTER(WHERE project_key IS NULL) AS global,
              count(*) FILTER(WHERE project_key IS NOT NULL) AS project,
              count(*) FILTER(WHERE archived_at IS NOT NULL OR expires_at <= ?) AS archived,
              max(updated_at) AS lastUpdatedAt FROM dsh_memories`).get(sampledAt)
          inventory.active = inventory.total - inventory.archived
        } catch {
          inventory = null
        }
      }
      const modelCheck = buildModelCheck(findings, sampledAt)
      const checks = [
        { status: 'ok', observedAt: sampledAt },
        findings.sqliteVec
          ? { status: 'ok', observedAt: sampledAt, version: findings.sqliteVec }
          : { status: 'fail', observedAt: sampledAt, reasonCode: 'sqlite_vec_missing' },
        modelCheck,
        buildEmbeddingCheck(),
      ]
      return {
        sampledAt,
        summary: computeSummary(findings, modelCheck),
        inventory,
        checks,
        model: buildModel(findings),
      }
    } catch {
      return {
        sampledAt,
        summary: 'cannot_connect',
        inventory: null,
        checks: [
          { status: 'fail', reasonCode: 'read_failed' },
          { status: 'unverified', reasonCode: 'no_connection' },
          { status: 'unverified', reasonCode: 'no_connection' },
          buildEmbeddingCheck(),
        ],
        model: buildModel(null),
      }
    } finally {
      if (client) {
        client.close()
      }
    }
  }

  async function collectSessionActivity(sessionId) {
    const sampledAt = new Date().toISOString()
    const events = (sessionLog.get(sessionId) ?? []).slice()
    const callCount = events.length
    const lastActivityAt = events[0]?.at ?? null

    let client
    try {
      client = openReadonly()
    } catch {
      return { sampledAt, readiness: 'cannot_connect', savedCount: null, callCount, lastActivityAt, events }
    }
    try {
      const findings = gatherFindings(client)
      let savedCount = null
      if (findings.tables.memories) {
        try {
          savedCount = client.prepare('SELECT count(*) AS n FROM dsh_memories WHERE session_id=?').get(sessionId).n
        } catch {
          savedCount = null
        }
      }
      const modelCheck = buildModelCheck(findings, sampledAt)
      const readiness = computeSummary(findings, modelCheck)
      return { sampledAt, readiness, savedCount, callCount, lastActivityAt, events }
    } catch {
      return { sampledAt, readiness: 'cannot_connect', savedCount: null, callCount, lastActivityAt, events }
    } finally {
      if (client) {
        client.close()
      }
    }
  }

  let snapshotInFlight = null
  function snapshotShared() {
    if (!snapshotInFlight) {
      snapshotInFlight = collectSnapshot().finally(() => { snapshotInFlight = null })
    }
    return snapshotInFlight
  }

  // ---- full web page data (sensitive data included, for personal use) ----

  async function resolveSessionMetadata(ids) {
    const titles = Object.create(null)
    const paths = new Map()
    let sq
    try { sq = ctx.get('sessionQuery') } catch { /* optional service */ }
    if (typeof sq?.readTitleSnapshots === 'function') {
      for (let i = 0; i < ids.length; i += 100) {
        try {
          const results = await sq.readTitleSnapshots(ids.slice(i, i + 100))
          for (const r of results ?? []) {
            if (r?.status !== 'fulfilled') continue
            const title = r.value?.title?.title
            const cwd = r.value?.session?.cwd
            if (title) titles[r.sessionId] = title
            if (typeof cwd === 'string' && cwd.trim()) paths.set(r.sessionId, cwd)
          }
        } catch { /* Missing metadata leaves these sessions unnamed. */ }
      }
    }
    return { titles, paths }
  }

  async function collectWebData(limit) {
    const snapshot = await snapshotShared()
    const data = { ...snapshot, memories: [], bySession: [], byProject: [], events: recentEvents.slice() }
    let projectRows = []
    let client = null
    try {
      client = openReadonly()
    } catch { /* fall through with empty lists */ }
    if (client) {
      try {
        data.memories = client.prepare(`SELECT CAST(id AS TEXT) AS id, project_key AS projectKey, content, tags,
          session_id AS sessionId, created_at AS createdAt, updated_at AS updatedAt, expires_at AS expiresAt,
          archived_at AS archivedAt FROM dsh_memories ORDER BY updated_at DESC, dsh_memories.id DESC LIMIT ?`)
          .all(limit).map(row => ({ ...row, tags: JSON.parse(row.tags) }))
        data.bySession = client.prepare(`SELECT session_id AS sessionId, count(*) AS count, max(updated_at) AS lastUpdatedAt
          FROM dsh_memories WHERE session_id IS NOT NULL GROUP BY session_id ORDER BY lastUpdatedAt DESC, session_id`).all()
        projectRows = client.prepare(`SELECT m.project_key AS projectKey, count(*) AS count, max(updated_at) AS lastUpdatedAt, p.path,
          CASE WHEN m.project_key IS NULL THEN m.session_id END AS sourceSession
          FROM dsh_memories m LEFT JOIN dsh_memory_projects p ON p.project_key=m.project_key
          GROUP BY m.project_key,p.path,sourceSession ORDER BY lastUpdatedAt DESC, projectKey ASC NULLS LAST`).all()
      } catch (err) {
        ctx.logger?.warn?.(`memory: web page query failed: ${err?.message ?? err}`)
      } finally {
        client.close()
      }
    }
    const ids = new Set([...data.bySession, ...data.events].map(row => row.sessionId).filter(Boolean))
    const { titles, paths } = await resolveSessionMetadata([...ids])
    data.sessionTitles = titles
    const groups = new Map()
    for (const row of projectRows) {
      const path = row.path ?? paths.get(row.sourceSession) ?? null
      const groupId = JSON.stringify([row.projectKey, path])
      const group = groups.get(groupId)
      if (group) {
        group.count += row.count
      } else {
        // Rows arrive newest first, so the first timestamp is the group maximum.
        groups.set(groupId, { projectKey: row.projectKey, path, count: row.count, lastUpdatedAt: row.lastUpdatedAt })
      }
    }
    data.byProject = [...groups.values()]
    return data
  }

  function renderWebPage(data) {
    const esc = s => String(s ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]))
    const d = data ?? {}
    const json = JSON.stringify(d).replace(/</g, '\\u003c')
    return `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>Memory Status</title>
<style>
:root{color-scheme:light dark;--ok:#30a46c;--bad:#e5484d;--warn:#f5a623;--muted:#8b949e}
*{box-sizing:border-box}
body{margin:0;font:14px/1.5 -apple-system,BlinkMacSystemFont,"Segoe UI",Roboto,Helvetica,Arial,sans-serif;background:#fff;color:#1f2328}
@media (prefers-color-scheme:dark){body{background:#0d1117;color:#e6edf3}}
header{position:sticky;top:0;z-index:10;display:flex;align-items:center;gap:12px;padding:10px 16px;border-bottom:1px solid rgba(128,128,128,.25);backdrop-filter:blur(6px)}
h1{font-size:16px;margin:0;font-weight:600}
main{max-width:1100px;margin:0 auto;padding:16px}
section{margin:18px 0}
h2{font-size:13px;text-transform:uppercase;letter-spacing:.05em;color:var(--muted);margin:0 0 8px}
.row{display:flex;justify-content:space-between;gap:16px;padding:6px 0;border-bottom:1px solid rgba(128,128,128,.15);font-size:13px}
.row:last-child{border-bottom:none}
.k{color:var(--muted)}
.mono{font-family:ui-monospace,SFMono-Regular,Menlo,monospace;font-size:12px}
table{width:100%;border-collapse:collapse;font-size:13px}
th,td{text-align:left;padding:6px 8px;border-bottom:1px solid rgba(128,128,128,.15);vertical-align:top}
th{color:var(--muted);font-weight:600;font-size:12px;white-space:nowrap}
td .content{white-space:pre-wrap;word-break:break-word}
.tag{display:inline-block;background:rgba(128,128,128,.15);border-radius:4px;padding:0 6px;margin:1px 3px 1px 0;font-size:11px}
button{font:inherit;font-size:12px;padding:5px 12px;border-radius:6px;border:1px solid rgba(128,128,128,.4);background:transparent;color:inherit;cursor:pointer}
button:hover{border-color:currentColor}
input{font:inherit;font-size:13px;padding:6px 10px;border-radius:6px;border:1px solid rgba(128,128,128,.4);background:transparent;color:inherit;width:100%;max-width:360px}
.banner{display:flex;align-items:center;gap:8px;padding:10px 12px;border-radius:8px;font-weight:600;border:1px solid}
.banner.ok{color:var(--ok);border-color:var(--ok)}
.banner.bad{color:var(--bad);border-color:var(--bad)}
.banner.warn{color:var(--warn);border-color:var(--warn)}
.grid{display:grid;grid-template-columns:repeat(auto-fill,minmax(150px,1fr));gap:12px}
.card{padding:12px;border:1px solid rgba(128,128,128,.2);border-radius:8px}
.card .n{font-size:22px;font-weight:700}
.card .l{font-size:12px;color:var(--muted)}
.check{display:flex;align-items:center;gap:10px;padding:7px 0;border-bottom:1px solid rgba(128,128,128,.15);font-size:13px}
.check:last-child{border-bottom:none}
.check .g{width:16px;text-align:center;font-weight:700}
.g.ok{color:var(--ok)}.g.bad{color:var(--bad)}.g.warn{color:var(--warn)}
.hidden{display:none}
pre{background:rgba(128,128,128,.08);padding:12px;border-radius:8px;overflow:auto;font-size:12px;white-space:pre-wrap;word-break:break-all}
a{color:inherit}
.muted{color:var(--muted)}
.flex{display:flex;align-items:center;gap:8px}
.spacer{flex:1}
.ellip{max-width:280px;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
.sub{display:block;font-size:11px;color:var(--muted)}
</style>
</head>
<body>
<header>
  <h1>🧠 Memory Status</h1>
  <span class="muted" id="subtitle"></span>
  <span class="spacer"></span>
  <button id="rawBtn">Raw JSON</button>
  <button id="refreshBtn">Refresh</button>
</header>
<main id="app"></main>
<script>window.__MEMORY_DATA__=${json};</script>
<script>
(function(){
  var D = window.__MEMORY_DATA__ || {};
  var el = function(tag, cls, text){ var e=document.createElement(tag); if(cls)e.className=cls; if(text!=null)e.textContent=text; return e; };
  var esc = function(s){ return String(s==null?'':s).replace(/[&<>"']/g, function(c){ return {'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]; }); };
  var fmt = function(iso){ if(!iso) return '—'; var d=new Date(iso); return isNaN(d.getTime())?'—':d.toLocaleString(); };
  var app = document.getElementById('app');
  var rawOpen = false;
  var titles = D.sessionTitles || {};
  var projPaths = {};
  (D.byProject||[]).forEach(function(p){ if(p.projectKey && p.path) projPaths[p.projectKey] = p.path; });
  var base = function(p){
    var s = String(p||'');
    while(s.length && (s.charCodeAt(s.length-1)===47 || s.charCodeAt(s.length-1)===92)) s = s.slice(0,-1);
    var i = Math.max(s.lastIndexOf('/'), s.lastIndexOf(String.fromCharCode(92)));
    return i>=0 ? s.slice(i+1) : s;
  };
  var namedCell = function(name, title, mono){
    var s = el('span', (mono?'mono ':'')+'ellip', name);
    s.title = title || '';
    return s;
  };
  var sessionCell = function(id){
    var td = el('td');
    if(id==null){ td.appendChild(el('span','muted','—')); return td; }
    var t = titles[id];
    td.appendChild(namedCell(t || id, t ? (id + ' — ' + t) : id, !t));
    return td;
  };
  var projectCell = function(key){
    var td = el('td');
    if(key==null){ td.appendChild(el('span','muted','(global)')); return td; }
    var p = projPaths[key];
    if(p) td.appendChild(namedCell(base(p), p, false));
    else td.appendChild(namedCell(String(key).slice(0,12)+'…', key, true));
    return td;
  };

  var glyph = function(st){ return st==='ok'?'✓':st==='fail'?'✗':'?'; };
  var gcls = function(st){ return st==='ok'?'ok':st==='fail'?'bad':'warn'; };

  var CHECKS = ['SQLite','sqlite-vec','Model configuration','Embedding generation'];
  var REASONS = {connect_failed:'Connection failed',read_failed:'Read failed',no_connection:'Unavailable without a connection',sqlite_vec_missing:'sqlite-vec extension not installed',metadata_missing:'Model metadata missing',config_mismatch:'Configured and stored values differ',revision_unverified:'Revision unavailable for comparison',no_calls:'No calls recorded',timeout:'Timed out',upstream_error:'Upstream error',request_rejected:'Request rejected',dimension_mismatch:'Dimension mismatch',request_failed:'Request failed'};
  var SUMMARY = {cannot_connect:'Cannot connect to the memory database',awaiting_init:'Awaiting initialization',schema_mismatch:'Check storage schema / model configuration',embedding_failed:'Last embedding call failed',unverified:'Some checks are unverified',readable:'Memory database is readable'};

  function checkDetail(c, idx){
    if(c.status==='ok'){ return idx===0?'Connected':idx===1?('Installed · '+(c.version||'')):idx===2?'Matches stored metadata':'Last call succeeded'; }
    if(c.status==='fail'){ var b = REASONS[c.reasonCode]||c.reasonCode||'Failed'; if(c.fields&&c.fields.length) b += ' · ' + c.fields.join(', '); return b; }
    return REASONS[c.reasonCode]||c.reasonCode||'Unverified';
  }

  function render(){
    app.textContent = '';
    var code = D.summary||'';
    var sg = gcls(code==='readable'?'ok':(code==='cannot_connect'||code==='schema_mismatch'||code==='embedding_failed'?'fail':'warn'));

    // banner
    var banner = el('div','banner '+sg);
    banner.appendChild(el('span','g '+sg, glyph(code==='readable'?'ok':(code==='cannot_connect'||code==='schema_mismatch'||code==='embedding_failed'?'fail':'warn'))));
    banner.appendChild(el('span',null,(SUMMARY[code]||code)));
    app.appendChild(banner);

    // counts
    var inv = D.inventory;
    if(inv){
      var sec = el('section'); sec.appendChild(el('h2',null,'Inventory'));
      var grid = el('div','grid');
      [['Total', inv.total],['Global', inv.global],['Project', inv.project],['Active',inv.active],['Archived',inv.archived]].forEach(function(p){
        var c = el('div','card');
        c.appendChild(el('div','n', p[1]==null?'—':String(p[1])));
        c.appendChild(el('div','l', p[0]));
        grid.appendChild(c);
      });
      sec.appendChild(grid);
      var row = el('div','row');
      row.appendChild(el('span','k','Last content update'));
      row.appendChild(el('span',null, inv.lastUpdatedAt ? fmt(inv.lastUpdatedAt) : 'No records.'));
      sec.appendChild(row);
      app.appendChild(sec);
    }

    // checks
    var csec = el('section'); csec.appendChild(el('h2',null,'Runtime checks'));
    (D.checks||[]).forEach(function(c, i){
      var ch = el('div','check');
      ch.appendChild(el('span','g '+gcls(c.status), glyph(c.status)));
      ch.appendChild(el('span',null, CHECKS[i]||('check '+(i+1))));
      var sp = el('span','spacer'); ch.appendChild(sp);
      ch.appendChild(el('span','muted', checkDetail(c, i)));
      csec.appendChild(ch);
    });
    app.appendChild(csec);

    // model
    var m = D.model;
    if(m){
      var msec = el('section'); msec.appendChild(el('h2',null,'Model details'));
      [['Provider', m.provider==='ollama'?'Ollama':'OpenAI-compatible'],['Model', m.configuredModel],['Configured dimensions', m.configuredDimensions],['Stored dimensions', m.storedDimensions],['Stored revision', m.storedRevision],['Observed revision', m.observedRevision]].forEach(function(p){
        var row = el('div','row');
        row.appendChild(el('span','k', p[0]));
        row.appendChild(el('span','mono', p[1]==null?'—':String(p[1])));
        msec.appendChild(row);
      });
      app.appendChild(msec);
    }

    // raw json
    if(rawOpen){
      var rsec = el('section');
      rsec.appendChild(el('h2',null,'Raw JSON'));
      var pre = el('pre'); pre.textContent = JSON.stringify(D, null, 2);
      rsec.appendChild(pre);
      app.appendChild(rsec);
      return;
    }

    // memories
    var msec2 = el('section'); msec2.appendChild(el('h2',null,'Memories ('+(D.memories||[]).length+')'));
    var input = el('input'); input.placeholder = 'Filter content, tags, session, project…';
    msec2.appendChild(input);
    var table = el('table');
    var thead = el('thead'); var hr = el('tr');
    ['ID','Project','Content','Tags','Session','Created','Updated'].forEach(function(h){ hr.appendChild(el('th',null,h)); });
    thead.appendChild(hr); table.appendChild(thead);
    var tbody = el('tbody'); table.appendChild(tbody); msec2.appendChild(table);

    var renderMem = function(q){
      tbody.textContent = '';
      var ql = (q||'').toLowerCase();
      var rows = (D.memories||[]).filter(function(m){
        if(!ql) return true;
        return (String(m.content||'')+' '+(m.tags||[]).join(' ')+' '+(m.projectKey||'')+' '+(m.sessionId||'')+' '+(titles[m.sessionId]||'')+' '+(projPaths[m.projectKey]||'')).toLowerCase().indexOf(ql) !== -1;
      });
      if(rows.length===0){ var tr0=el('tr'); var td0=el('td',null,'No matches.'); td0.colSpan=7; tr0.appendChild(td0); tbody.appendChild(tr0); return; }
      rows.forEach(function(m){
        var tr = el('tr');
        tr.appendChild(el('td','mono', m.id));
        tr.appendChild(projectCell(m.projectKey));
        var tdc = el('td'); var cdiv = el('div','content', m.content); tdc.appendChild(cdiv); if(m.archivedAt || (m.expiresAt && m.expiresAt <= new Date().toISOString())) tdc.appendChild(el('small','muted','Archived')); else if(m.expiresAt) tdc.appendChild(el('small','muted','Expires ' + m.expiresAt)); tr.appendChild(tdc);
        var tdt = el('td'); (m.tags||[]).forEach(function(tg){ tdt.appendChild(el('span','tag', tg)); }); tr.appendChild(tdt);
        tr.appendChild(sessionCell(m.sessionId));
        tr.appendChild(el('td',null, fmt(m.createdAt)));
        tr.appendChild(el('td',null, fmt(m.updatedAt)));
        tbody.appendChild(tr);
      });
    };
    input.addEventListener('input', function(){ renderMem(input.value); });
    renderMem('');

    // by session
    var ssec = el('section'); ssec.appendChild(el('h2',null,'By session ('+(D.bySession||[]).length+')'));
    if((D.bySession||[]).length){
      var st = el('table'); var sHead = el('thead'); var sRow = el('tr');
      ['Name','Session ID','Memories','Last activity'].forEach(function(h){ sRow.appendChild(el('th',null,h)); });
      sHead.appendChild(sRow); st.appendChild(sHead);
      var sBody = el('tbody'); st.appendChild(sBody);
      (D.bySession||[]).forEach(function(s){
        var tr = el('tr');
        var t = titles[s.sessionId];
        var nameTd = el('td');
        nameTd.appendChild(namedCell(t || '(untitled)', t || '', false));
        if(!t) nameTd.firstChild.className = 'muted ellip';
        tr.appendChild(nameTd);
        var idTd = el('td');
        idTd.appendChild(namedCell(s.sessionId, s.sessionId, true));
        tr.appendChild(idTd);
        tr.appendChild(el('td',null, String(s.count)));
        tr.appendChild(el('td',null, fmt(s.lastUpdatedAt)));
        sBody.appendChild(tr);
      });
      ssec.appendChild(st);
    } else { ssec.appendChild(el('div','muted','No session activity.')); }
    app.appendChild(ssec);

    // by project
    var psec = el('section'); psec.appendChild(el('h2',null,'By project ('+(D.byProject||[]).length+')'));
    if((D.byProject||[]).length){
      var pt = el('table'); var pHead = el('thead'); var pRow = el('tr');
      ['Name','Project key','Memories','Last activity'].forEach(function(h){ pRow.appendChild(el('th',null,h)); });
      pHead.appendChild(pRow); pt.appendChild(pHead);
      var pBody = el('tbody'); pt.appendChild(pBody);
      (D.byProject||[]).forEach(function(p){
        var tr = el('tr');
        var nameTd = el('td');
        if(p.path){ nameTd.appendChild(namedCell(base(p.path) || p.path, p.path, false)); }
        else if(p.projectKey==null){ nameTd.appendChild(el('span','muted','(global)')); }
        else { var un = el('span','muted ellip','(unknown)'); nameTd.appendChild(un); }
        tr.appendChild(nameTd);
        var keyTd = el('td');
        if(p.projectKey==null){ keyTd.appendChild(namedCell('—', 'Global memory', false)); }
        else { keyTd.appendChild(namedCell(String(p.projectKey).slice(0,12)+'…', p.projectKey, true)); }
        tr.appendChild(keyTd);
        tr.appendChild(el('td',null, String(p.count)));
        tr.appendChild(el('td',null, fmt(p.lastUpdatedAt)));
        pBody.appendChild(tr);
      });
      psec.appendChild(pt);
    } else { psec.appendChild(el('div','muted','No project memories.')); }
    app.appendChild(psec);

    // events
    var esec = el('section'); esec.appendChild(el('h2',null,'Recent events ('+(D.events||[]).length+')'));
    if((D.events||[]).length){
      var et = el('table'); var eHead = el('thead'); var eRow = el('tr');
      ['Time','Session','Tool','Outcome'].forEach(function(h){ eRow.appendChild(el('th',null,h)); });
      eHead.appendChild(eRow); et.appendChild(eHead);
      var eBody = el('tbody'); et.appendChild(eBody);
      (D.events||[]).forEach(function(e){
        var tr = el('tr');
        tr.appendChild(el('td',null, fmt(e.at)));
        tr.appendChild(sessionCell(e.sessionId));
        tr.appendChild(el('td','mono', e.tool));
        var td = el('td');
        if(e.outcome==='failed'){ td.appendChild(el('span','g bad','✗ ')); td.appendChild(el('span',null, (REASONS[e.reasonCode]||e.reasonCode||'Error'))); }
        else { td.appendChild(el('span','g ok','✓ ')); td.appendChild(el('span',null, e.tool==='memory_search'?(e.hitCount+' hits'):(e.memoryId?'ID '+e.memoryId:'OK'))); }
        tr.appendChild(td);
        eBody.appendChild(tr);
      });
      esec.appendChild(et);
    } else { esec.appendChild(el('div','muted','No events.')); }
    app.appendChild(esec);
  }

  document.getElementById('subtitle').textContent = 'Sampled at ' + fmt(D.sampledAt);
  document.getElementById('refreshBtn').addEventListener('click', function(){ location.reload(); });
  document.getElementById('rawBtn').addEventListener('click', function(){ rawOpen = !rawOpen; document.getElementById('rawBtn').textContent = rawOpen ? 'Back' : 'Raw JSON'; render(); });
  render();
})();
</script>
</body>
</html>`
  }

  ctx.effect(() => {
    ensureReady()
    return () => {
      closed = true
      store.db.close()
    }
  }, 'memory: open SQLite')

  ctx.effect(() => {
    const disposers = tools.map(t => ctx.tools.register(t))
    return () => disposers.forEach(d => typeof d === 'function' && d())
  }, 'memory: register tools')

  ctx.effect(
    () => ctx.systemPrompt.section({ name: 'memory', order: 900, interpolate: false, text: MEMORY_PROMPT }),
    'memory: system prompt',
  )

  // Read-only status endpoints on the Host's own web server (no extra port).
  // The GUI loads from the dsh-app:// protocol, which transparently proxies a
  // relative fetch like `/memory-status/snapshot` to this server with the
  // owner cookie injected, so the default `auth: 'required'` is satisfied.
  ctx.inject(['webServer'], sub => {
    const ws = sub?.webServer
    if (!ws || typeof ws.register !== 'function') return
    let pageOrigin = ''
    const getOrigin = () => {
      if (!pageOrigin) {
        try { pageOrigin = ws.getOrigin() } catch { pageOrigin = '' }
      }
      return pageOrigin
    }
    const json = (res, status, payload) => {
      const body = JSON.stringify(payload)
      res.writeHead(status, { 'content-type': 'application/json', 'cache-control': 'no-store' })
      res.end(body)
    }
    const registerRoutes = () => {
      const offs = []
      offs.push(ws.register({
        kind: 'exact',
        path: '/memory-status/snapshot',
        handler: async (_req, res) => {
          try {
            const snap = await snapshotShared()
            json(res, 200, { ...snap, webOrigin: getOrigin() })
          } catch (err) {
            json(res, 500, { error: String(err?.message ?? err) })
          }
        },
      }))
      offs.push(ws.register({
        kind: 'exact',
        path: '/memory-status/session',
        handler: async (req, res) => {
          try {
            const url = new URL(req.url, 'http://localhost')
            const sessionId = url.searchParams.get('sessionId')
            if (typeof sessionId !== 'string' || sessionId.trim() === '') {
              json(res, 400, { error: 'sessionId is required' })
              return
            }
            const act = await collectSessionActivity(sessionId.trim())
            json(res, 200, { ...act, webOrigin: getOrigin() })
          } catch (err) {
            json(res, 500, { error: String(err?.message ?? err) })
          }
        },
      }))
      offs.push(ws.register({
        kind: 'exact',
        path: '/memory-status/web',
        auth: 'anonymous',
        resource: async req => {
          try {
            const url = new URL(req.url)
            const raw = Number(url.searchParams.get('limit'))
            const limit = Number.isInteger(raw) && raw >= 1 && raw <= 10000 ? raw : 2000
            const data = await collectWebData(limit)
            return new Response(renderWebPage(data), {
              status: 200,
              headers: { 'content-type': 'text/html; charset=utf-8', 'cache-control': 'no-store' },
            })
          } catch (err) {
            return new Response(renderWebPage({ error: String(err?.message ?? err), summary: 'cannot_connect' }), {
              status: 200,
              headers: { 'content-type': 'text/html; charset=utf-8', 'cache-control': 'no-store' },
            })
          }
        },
      }))
      return () => offs.forEach(off => typeof off === 'function' && off())
    }
    if (typeof sub.effect === 'function') sub.effect(registerRoutes, 'memory: status routes')
    else registerRoutes()
  })
}
