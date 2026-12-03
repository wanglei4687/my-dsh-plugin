# DSH Memory Plugin Design and Acceptance

## Current Implementation

The plugin provides global and project scopes for cross-session memory in DSH. Memories are stored in a local SQLite file, with Ollama generating vectors. The Compose configuration in the repository starts only Ollama and pulls the model.

| Component | Behavior |
| --- | --- |
| Storage & Initialization | Creates database directory, SQLite tables, and FTS5 indexes when the plugin is enabled; loads sqlite-vec. Default file is `~/Library/Application Support/dsh-memory/memory.sqlite3`. An empty database shows connection status. |
| Vector Model | Defaults to `http://127.0.0.1:11434/v1`, model `qwen3-embedding:0.6b`, dimensions 1024. The model, revision, and dimensions are bound on first successful vector generation. |
| Retrieval | Defaults to hybrid search, merging FTS5 BM25 and vector cosine ranking via RRF. Semantic retrieval is used when explicitly specifying `minScore` and omitting `mode`. The `keyword` mode does not require calling Ollama. |
| Tools & Lifecycle | `memory_save`, `memory_search`, `memory_update`, `memory_delete` manage memories. `memory_archive` and `memory_restore` manage archiving. By default, searches active records; `archived: true` retrieves archived or TTL-expired records. |
| Status & Observations | Memory Status displays database, extension, model binding, and recent vector call status. The Memory tab in sessions shows that session's memory activity. A new database can simultaneously show SQLite Connected, Model metadata missing, and No calls recorded before the first vector generation. |

Implementation and configuration reference [plugin entry](../index.js), [storage implementation](../storage-sqlite.js), [client](../client.js), [default config](../cordis.patch.yml), and [Compose config](../docker-compose.yml).

## Conversational controls

The default configuration enables on-demand recall and requires an explicit request to mutate memory. Set `autoSave: true` to allow agent-initiated saves, corrections, deletions, archives and restores. Set `autoRecall: false` to restrict search to direct requests, or `enabled: false` to disable all conversational memory operations. The native React dashboard reads owner-only JSON. The separate authenticated locale resource contains static UI labels. The embedding endpoint receives saved content and vector queries. The active chat model receives recalled facts.

A save returns an ID and a write outcome. Use `supersedesId` on a replacement save to retain the prior decision in the archive. Use `memory_update` for an in-place correction. See the [implementation notes](memory-agent-improvement-proposal.md#implementation-delivered) for provenance, settings, retrieval fallback and the v1-to-v2 schema migration.

## Current Version Acceptance

The table below lists expected results. Historical results are recorded in [Appendix C](#legacy-acceptance).

| Scenario | Operation & Pass Criteria |
| --- | --- |
| Policy regression | Run `node --test test-memory-policy.mjs` for owner access, cross-project isolation, migration, write outcomes, lifecycle, controls and fallback. The test uses isolated storage and deterministic embeddings. |
| First Enable | Point to a new test database, enable the plugin. Opening the status page without vector calls should show SQLite connected, sqlite-vec version, and zero memories. |
| Tool Read/Write | After local Ollama model is ready, run `node test-e2e.mjs` in the project directory. The script uses temporary SQLite files covering save, search, update conflicts, delete, and other paths. Pass criteria: exit code 0. See [test script](../test-e2e.mjs). |
| Retrieval & Archiving | Save records with unique words in the test database, search with keyword, semantic, and hybrid modes respectively, and verify IDs. After archiving, records should only be recoverable via archived search; after restoration, they should reappear in active results. Repeat checks on expired records. |
| Project & Session | Save global and project memories in project A. New sessions in A should retrieve both; project B should only retrieve global memories. Verify returned IDs and tool traces. |
| Status Page & Session Tab | After saving records, verify status page counts and recent vector call results. Switch sessions to confirm activity records are distinguished by session. |

## Historical Design and Acceptance Materials

The following appendices preserve original details for tracing tool contracts, interface behavior, project identity verification scenarios, and historical acceptance records. Appendices containing PostgreSQL, pgvector, old configurations, and deployment commands belong to earlier proposals. Current running configuration and acceptance entry points are as described above.

- [Original PostgreSQL Plugin Design](#legacy-design)
- [Original Status Page Design Draft](#legacy-ui)
- [Original Acceptance Matrix and Results Log](#legacy-acceptance)

<a id="legacy-design"></a>

## Appendix A · Original PostgreSQL Plugin Design

> Goal: provide a long-term memory plugin for personal use in DSH (DeepSeek Harness).
> Agents can store information worth keeping long-term into a local PostgreSQL (Ollama generates the vectors, pgvector handles storage and retrieval),
> and retrieve it via semantic search in any later session.
>
> Design baseline version: DSH `0.2.3-alpha.2` (verified at runtime via `Runtime.getVersion`).

---

### 1. Design Goals and Trade-offs

| Goal | Trade-off |
|---|---|
| Long-term memory across sessions | Storage/retrieval goes through an external database, so it is naturally cross-session and cross-profile |
| Semantic retrieval | pgvector cosine similarity + HNSW index |
| Personal use, keep it as simple as possible | One memory table and one model-metadata table sharing a single database; 4 tools; no UI, no automatic extraction, no multi-tenancy |
| Low maintenance cost | Idempotent table creation on the first tool call; no migration framework |

**Explicitly out of scope** (all are enhancements that can be added later; see §10):

- ❌ No UI page for browsing/managing memories
- ❌ No background pipeline that "automatically extracts memories from conversations" (writes happen only when the model proactively calls the tool)
- ❌ No memory decay, consolidation, or forgetting strategies
- ❌ No multi-user/permission isolation (single user, single database)

### 2. Overall Architecture

```
┌───────────────────────────────────── DSH Host ─────────────────────────────────────┐
│                                                                                    │
│  @local/dsh-plugin-memory (Host plugin, no Client part)                            │
│                                                                                    │
│   apply(ctx, config)                                                               │
│    ├─ pg.Pool ───────────────► PostgreSQL + pgvector                               │
│    │                           └─ table dsh_memories (content + vector)            │
│    ├─ embed() ──HTTP────────► OpenAI-compatible /v1/embeddings                     │
│    │                          (OpenAI / SiliconFlow / Ollama, etc.)                │
│    ├─ ctx.tools.register(memory_save)    ─┐                                        │
│    ├─ ctx.tools.register(memory_search)   ├─ visible to all Agents                 │
│    ├─ ctx.tools.register(memory_update)   ┤                                        │
│    ├─ ctx.tools.register(memory_delete)  ─┘                                        │
│    └─ ctx.systemPrompt.section('memory') → tells the model when to save / search   │
│                                                                                    │
└────────────────────────────────────────────────────────────────────────────────────┘
```

**The only npm dependency is `pg`** (pure JS, no native compilation). Embedding goes through `fetch` (globally available in Node 22); no SDK is introduced.

On plugin activation:

1. Validate the config (see §6); throw immediately when a critical config value is missing, and the plugin shows the failure reason on the Plugins page — simple and visible.
2. Create a connection pool (at most 2 connections), register the four tools and the system prompt. Initialization happens only on the first tool call; multiple concurrent calls share the same initialization.
3. Reuse the result after successful initialization. On failure, clear the cache and return a tool error; the next call re-initializes. The pool logs idle-connection errors; on unload the plugin releases its registrations and closes the pool.

### 3. Database Design

On first initialization, create or verify the following structure within a single database transaction. The example uses 1024 dimensions as measured on the local model.

```sql
CREATE EXTENSION IF NOT EXISTS vector;

CREATE TABLE IF NOT EXISTS dsh_memory_model (
  singleton BOOLEAN PRIMARY KEY DEFAULT TRUE CHECK (singleton),
  model TEXT NOT NULL,
  revision TEXT NOT NULL,
  dimensions INTEGER NOT NULL CHECK (dimensions > 0)
);

CREATE TABLE IF NOT EXISTS dsh_memories (
  id          BIGINT GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  project_key TEXT COLLATE "C" CHECK (project_key ~ '^[0-9a-f]{64}$'),
  content     TEXT COLLATE "C" NOT NULL CHECK (char_length(content) BETWEEN 1 AND 512),
  tags        TEXT[]    NOT NULL DEFAULT '{}',   -- free-form tags, for manual browsing/filtering
  embedding   vector(1024) NOT NULL,             -- dimensions = config.embedding.dimensions
  session_id  TEXT,                              -- source session id (for tracing, nullable)
  created_at  TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at  TIMESTAMPTZ NOT NULL DEFAULT now(),
  CONSTRAINT dsh_memories_project_content_key UNIQUE NULLS NOT DISTINCT (project_key, content)  -- PostgreSQL 16, includes the global scope
);

-- HNSW index for pgvector ≥ 0.5; cosine distance
CREATE INDEX IF NOT EXISTS dsh_memories_embedding_hnsw
  ON dsh_memories USING hnsw (embedding vector_cosine_ops);
```

Design notes:

- **Fields are deliberately minimal.** `content` is the only unit of retrieval and display; `tags` leaves an opening for manual management; `session_id` is only for tracing and does not participate in retrieval.
- Profiles sharing the same database also share global memories, the same project's memories, and the model config. During initialization, first probe one embedding, then take a plugin-specific transaction-level advisory lock inside the database transaction to serialize table creation, model-metadata registration, and verification. The initial model can be registered only for a new database or an empty table whose structure has already been verified. When records exist but metadata is missing, prompt for migration.
- Verify against the model name, revision, measured dimensions, the vector column type, and the in-scope content uniqueness constraint. Any mismatch returns a diagnostic message. The dimensions in the DDL are generated only from the validated integer; the HNSW vector column in this design supports 1–2000 dimensions.
- **When changing the model or revision**, pause all plugin instances that share the database. Generate new vectors from the content by original ID, write them to a temporary column, verify row count, dimensions, and coverage, then switch the vector column, index, and model metadata in the same transaction before reactivating each instance. On failure the old vectors are kept and the process can be restarted. Content, tags, source, and ID are preserved throughout. Changing the model at the same dimensions also goes through this process.

#### 3.1 Global and Project Scope

Personal preferences go into `global` (`project_key IS NULL`); repository conventions and project decisions go into `project`. Each tool call resolves the current project from the host execution context. Prefer a repository identifier that is stable across sessions; when the host only provides a working directory, Git repositories use the normalized Git common directory path (shared across worktrees of the same repository), and other workspaces use the host-provided normalized root path. Take the SHA-256 of the identifier with its source-type prefix to produce a fixed-length key. The path scheme needs remapping after a repository is moved. During implementation, verify DSH's actual fields and their stability against the acceptance matrix. If neither the host identifier nor the directory fallback passes verification across independent repositories, new sessions, worktrees, and restarts, this version ships global memory first; explicit project search or writes return "cannot determine the current project".

When the host cannot identify a project, search returns only global memories and explicitly saving a project memory returns "cannot determine the current project". The tool caller only selects the scope; the plugin fills in the project key. If a previous version's table already exists, the upgrade keeps IDs and vectors, first resolves the ownership of old records (records originally shared across projects can continue to be classified as global), then back-fills project keys and replaces the original content uniqueness constraint in one transaction.

### 4. Embedding Service

Strip the trailing slash from `embedding.baseUrl` during config validation. Ollama's compatible endpoint path must end with a standalone `/v1` segment. When generating vectors, append `/embeddings` to the normalized URL; when fetching the model list, replace only the trailing `/v1` with `/api/tags`, preserving the reverse-proxy path prefix. The local config corresponds to `http://127.0.0.1:11434/v1/embeddings` and `http://127.0.0.1:11434/api/tags`. During initialization, read the digest from the model list by full model name and use it as the model revision. Other providers must supply `embedding.revision` in the config, identifying a specific model version. The model version is pinned during runtime; updating the local model follows the shutdown-and-migrate process in §3.

```js
async function embedText(cfg, text) {
  const headers = { 'content-type': 'application/json' }
  if (cfg.apiKey) headers.authorization = `Bearer ${cfg.apiKey}`
  const res = await fetch(`${cfg.baseUrl}/embeddings`, {
    method: 'POST',
    headers,
    body: JSON.stringify({ model: cfg.model, input: text }),
    signal: AbortSignal.timeout(30_000),
  })
  if (!res.ok) throw new Error(`Embedding request failed (HTTP ${res.status})`)
  const { data } = await res.json()
  const v = data?.[0]?.embedding
  if (!Array.isArray(v) || v.length !== cfg.dimensions ||
      !v.every(Number.isFinite) || !v.some(x => x !== 0)) {
    throw new Error(`Expected a nonzero vector with ${cfg.dimensions} finite components`)
  }
  return v
}
```

Pass the vector as bound-parameter text (e.g. `[1,2,3]`) and cast it to `vector` inside SQL.

### 5. Agent Tool Design (4 tools in the MVP)

Registration API (contract verified against a running instance):

```ts
ctx.tools.register(definition: ToolDefinition): () => void

interface ToolDefinition {
  name: string
  description: string
  parameters: Record<string, unknown>              // JSON Schema
  output: { schema: JsonSchemaNode
            render(args, value): ContentBlock[] }  // text rendered for the model to read
  execute(args, exec): Promise<unknown>
  // optional: timeoutMs / presentCall / presentResult — all omitted in the MVP; default display
}
```

#### 5.1 `memory_save`

Parameters are `content`, the required `scope: "global" | "project"`, and optional `tags`. The content is NFC-normalized with leading/trailing whitespace removed, preserving case and internal whitespace. Counted in Unicode code points, content is limited to 1–512 characters; there are at most 8 tags, each limited to 1–32 characters after trimming leading/trailing whitespace. Both the tool schema and the execute side validate the input.

On save, generate a vector for the normalized content. The same content in the same scope always returns the same decimal-string ID. The first save records tags and source; a duplicate save keeps the fields from the first record. Content that differs (e.g. project name, negation words) is saved separately. The MVP's success result is uniformly `{ id: "42" }`, meaning the memory now exists in the store.

```sql
INSERT INTO dsh_memories (content, tags, embedding, session_id, project_key)
VALUES ($1, $2, $3::vector, $4, $5)
ON CONFLICT (project_key, content) DO UPDATE SET content = EXCLUDED.content
RETURNING id::text AS id;
```

The uniqueness constraint lets concurrent saves atomically obtain the same ID. To correct a memory, call the explicit update tool in §5.4.

#### 5.2 `memory_search`

- **Parameters**: `query: string` (required), `limit?: number` (integer 1–20, default 5), `minScore?: number` (a finite number in [-1, 1], default 0.3). By default it queries the current project and global; you can specify `scope` as `global` or `project` to query one of them alone. An explicitly project-scoped query without project context returns a diagnosable error. The SQL below runs once per visible scope; `$4` is that scope's key.

```sql
SELECT id::text AS id, CASE WHEN project_key IS NULL THEN 'global' ELSE 'project' END AS scope,
       content, tags, created_at AS "createdAt", 1 - (embedding <=> $1::vector) AS score
FROM dsh_memories
WHERE project_key IS NOT DISTINCT FROM $4::text
  AND 1 - (embedding <=> $1::vector) >= $2
ORDER BY embedding <=> $1::vector
LIMIT $3;
```

The query is limited to 1–512 characters after trimming leading/trailing whitespace. Each scope fetches at most `limit` candidates, merges them by similarity (ties favor the project), takes the top `limit` from the merged list, and then applies the character budget. The two scopes combined return at most `limit` items total; the character budget can reduce the count further. Each result is labeled with its scope; for the same matter the Agent prefers the current project's convention. When candidate competition makes the answer ambiguous, re-check with the scope restricted. Each item contains the string ID, content, tags, score, and creation time. Before returning, constrain both the structured result and the rendered text, each capped at 4096 Unicode code points (counting serialized punctuation and any truncation notice). Load by complete records and report `truncated: true` when the budget is exceeded, ensuring every displayed content has a corresponding ID. On zero hits show "No memories found".

#### 5.3 `memory_delete`

- **Parameters**: `id: string` (a positive decimal integer, range 1 to 9223372036854775807, passed to PostgreSQL as a bound parameter) (required, from the return of search/save)
- **Returns**: `{ deleted: true }`; when the id does not exist, returns `isError` + `memory #id not found`.

The delete SQL constrains both the ID and the visible scope (`project_key IS NULL OR project_key = $currentProject` — named parameter shown for illustration). IDs that don't exist or belong to another project uniformly return not found.

#### 5.4 `memory_update`

When the user explicitly corrects a preference or a project convention, first search to locate the target, verify its scope, then call `memory_update(id, content)`. The ID uses the delete tool's validation; the content uses the save tool's normalization and length limit. After generating the new vector, run the following single statement:

```sql
UPDATE dsh_memories
SET content = $2, embedding = $3::vector, updated_at = now()
WHERE id = $1::bigint AND (project_key IS NULL OR project_key = $4::text)
RETURNING id::text AS id;
```

Returns the original string ID. Scope, tags, first source, and creation time keep their original values. Common tool errors are as follows.

- When the update affects zero rows, return "memory not found".
- When PostgreSQL returns SQLSTATE `23505` and the constraint name is `dsh_memories_project_content_key`, the tool returns "same content already exists in this scope" and both original records remain intact. Other database errors go through generic error handling; raw database diagnostics are used only for logging.
- When vector generation fails, return "failed to embed memory", skip the update, and the old record remains retrievable.

When the user specifies an exception to a global preference for a repository, save a project convention; the global preference continues to apply to other projects.

#### 5.5 Tool Description Writing Principles

Follow the DSH tool design spec: the description states only **behavior and returns**, not implementation; parameter rules go on each parameter schema's `description`; state each fact only once (don't repeat tool documentation in the system prompt).

### 6. Plugin Configuration

The second argument of `apply(ctx, config)` comes from the profile's `cordis.patch.yml`. **Simplification decision: don't declare a `Config` schema with schemastery; hand-write validation in `apply`** (one fewer dependency, one fewer layer of abstraction; the cost is no automatic Settings-page form — for personal use, edit the config directly in the patch).

```yaml
# After installation this lives in the profile's cordis.patch.yml (install_bundle generates the insert row)
- insert:
    - id: memory
      name: '@local/dsh-plugin-memory'
      config:
        databaseUrl: postgres://postgres:postgres@127.0.0.1:5433/dsh_memory
        embedding:
          provider: ollama
          baseUrl: http://127.0.0.1:11434/v1
          model: qwen3-embedding:0.6b
          dimensions: 1024
```

| Config | Required | Default | Notes |
|---|---|---|---|
| `databaseUrl` | ✅ | — | PostgreSQL connection string |
| `embedding.baseUrl` | ✅ | — | OpenAI-compatible endpoint root URL |
| `embedding.provider` | yes | — | `ollama` reads the model digest from the service; `openai-compatible` uses an explicit revision |
| `embedding.apiKey` | no | — | omit for local Ollama; set when the service requires auth |
| `embedding.model` | yes | — | `qwen3-embedding:0.6b` locally |
| `embedding.revision` | by provider | — | required for other compatible endpoints; read automatically for Ollama |
| `embedding.dimensions` | yes | — | 1024 locally; must match the actual response and the database column |

**Secrets note**: `apiKey` in the patch config is plaintext. The DSH-conventional approach is to store the secret with `ctx.credentials.modifyRecord()` (see the dsh-doc configuration reference) and keep only a reference in the config. Putting it directly in the config is acceptable for personal single-machine use; if you care, list it as a future enhancement.

### 7. System Prompt

Registered via `ctx.systemPrompt.section({ name, order, text })` (verified API; pick the `order` value against existing sections at implementation time):

```text
## Long-term memory
You have long-term memory tools: memory_save, memory_search, memory_update, memory_delete.
- Save durable facts: user preferences, personal info, project conventions,
  decisions worth keeping across sessions, and anything the user asks you to remember.
- Keep each memory atomic and self-contained — it must make sense without
  the original conversation.
- Search when the user references past conversations, their preferences,
  or anything you may have stored before.
- Save personal defaults globally and repository conventions in project scope.
  Include the reason and source of a decision when the user provides them.
- For dependency, testing, or release tasks, consult the current repository first.
  If it leaves the convention unclear, search project and global memory before acting.
  Apply a relevant project convention ahead of a global default.
- For corrections, find the existing entry and update its ID. Save a project-specific
  exception separately so the personal default still applies elsewhere.
```

Tool descriptions explain parameters and return values; the system prompt explains when to save and when to search.

### 8. Package Structure and Code Skeleton

```
dsh-plugin-memory/
├── package.json
├── cordis.patch.yml
├── index.js               # all logic, expected < 300 lines
├── locale/
│   ├── en.json            # meta.title / meta.description
│   └── zh.json
├── docs/DETAIL.md         # Plugins page detail (optional)
└── icon.svg
```

`package.json`:

```json
{
  "name": "@local/dsh-plugin-memory",
  "version": "0.1.0",
  "private": true,
  "type": "module",
  "exports": {
    ".": "./index.js",
    "./locale/*.json": "./locale/*.json",
    "./icon": "./icon.svg"
  },
  "files": ["index.js", "cordis.patch.yml", "locale/*.json", "docs", "icon.svg"],
  "engines": { "dsh": "^0.2.3-alpha.2" },
  "dsh": { "bundle": { "patch": "./cordis.patch.yml" } },
  "dependencies": { "pg": "^8" }
}
```

`cordis.patch.yml`:

```yaml
- insert:
    - id: memory
      name: '@local/dsh-plugin-memory'
      config: {}            # fill in real config at the profile patch layer after install; the user layer is not overwritten by upgrades
```

The `index.js` lifecycle skeleton follows. Naming references the local DSH 0.2.3-alpha.2 official tool plugin: `dsh-tool-bash/src/index.ts` exports the short name `tool-bash`; the standard preset uses the same patch ID and puts the full package name in the patch's `name`. The decorated template exports only `apply()`. This plugin keeps the tool plugins' short-name convention; the load contract treats "all four tools register after install" as the acceptance basis. Tool definitions, SQL, input validation, and output limits are in §5; `toolError` in the example stands for DSH's tool-error adaptation layer, and the concrete error wrapping must be verified against the host at implementation time.

```js
import pg from 'pg'

export const name = 'memory'

export function apply(ctx, config) {
  const cfg = validate(config)
  const pool = new pg.Pool({
    connectionString: cfg.databaseUrl, max: 2, connectionTimeoutMillis: 5000,
  })
  pool.on('error', err => ctx.logger?.warn?.(err.message))
  ctx.effect(() => () => pool.end())

  let ready
  function ensureReady() {
    if (!ready) {
      ready = initialize(pool, cfg).catch(err => {
        ready = undefined
        throw err
      })
    }
    return ready
  }

  for (const tool of memoryTools(pool, cfg)) {
    ctx.effect(() => ctx.tools.register({
      ...tool,
      async execute(args, exec) {
        try {
          await ensureReady()
          return await tool.execute(args, exec)
        } catch (err) {
          return toolError(err)
        }
      },
    }))
  }
  ctx.effect(() => ctx.systemPrompt.section({ name: 'memory', order: 900, text: MEMORY_PROMPT }))
}
```

**Installation**: complete the above files in the workspace → point `plugin_manager` `install_bundle` at that directory (or choose a local directory via **Add plugin** on the Plugins page) → fill in the `databaseUrl`/`embedding` config in the profile's `cordis.patch.yml`.

### 9. Database Preparation (one-time)

This project's Compose setup already created `dsh_memory` and started PostgreSQL and Ollama. When DSH runs on the host, use the §6 config directly. If DSH is also deployed onto the same Compose network, change the database address to `db:5432` and the Ollama root URL to `http://ollama:11434/v1`.

Local check records: the database has pgvector 0.8.7 enabled, Ollama is installed and has successfully called `qwen3-embedding:0.6b`, a test request returned 1024 dimensions, and at check time there was no `public.dsh_memories` table yet. Use the following read-only commands to re-verify service and model state.

```bash
docker compose ps -a
docker compose exec -T db psql -U postgres -d dsh_memory -c "SELECT extversion FROM pg_extension WHERE extname = 'vector'"
docker compose exec -T ollama ollama list
```

### 10. Known Limitations and Future Optional Enhancements

**Limitations (accepted for the MVP)**:

- Model changes are migrated by the maintainer per §3; the MVP provides no online migration tool.
- `apiKey` is stored in plaintext in the profile patch file.
- No automatic writes: memory quality depends on the model proactively calling save per the system prompt.
- `memory_search` is pure vector retrieval with no keyword hybrid ranking.

**Optional enhancements (ordered by value; implement when needed)**:

1. If precise identifiers like error codes and command arguments are often missed, add keyword matching; add `memory_list()` when memories need manual inventory.
2. Inject the most recent N memories into the system prompt at startup (maintain an in-memory cache inside the plugin, refreshed on writes; `PromptSection.text` is a synchronous function, so cache first).
3. Migrate `apiKey` to `ctx.credentials`.
4. Memory browsing UI (Client plugin + slot page).
5. Automatic extraction pipeline (listen to `agent/turn-stopping` and have the model self-assess whether this turn has anything worth storing).

### 11. Verification Plan (after implementation)

See the [plugin acceptance document](#legacy-acceptance) for the operational steps, the project-identity verification matrix, the pass criteria, and the result log.

1. After `install_bundle`, confirm the Plugins-page entry, title, icon, and that the four tools register correctly. Verify both endpoints using a local address with a trailing slash; also verify URL derivation using an address with a proxy prefix, e.g. `/ollama/v1/` should produce `/ollama/api/tags` and `/ollama/v1/embeddings`.
2. In a new session, have the Agent "remember that I prefer pnpm"; confirm `memory_save` succeeds and there is a row in the DB.
3. **In a different session** ask "what is my package manager preference"; confirm the Agent proactively `memory_search`es and answers correctly — this is the plugin's core value check.
4. Have two sessions of the same project concurrently save the same normalized content; confirm both return the same string ID and the database has one row; save again omitting tags and confirm the original tags remain.
5. Save the same content in repositories A and B respectively; confirm different IDs and that each recalls only its own project's records plus global records. Updating or deleting with B's ID from A returns not found. With no project context, the default search returns only global, and project writes return an error.
6. In an isolated test environment, start the plugin before the database. The first call gets a tool error; after the database starts, the next save in the same process succeeds. Verify recovery after a brief mid-run database outage.
7. Test two cases: config dimensions mismatch the actual response, and the model revision changes at the same dimensions. It should report the mismatch; switching back to the original config leaves old data readable. After a successful migration, original IDs, content, and tags remain consistent.
8. Check error results for blank content, over-long input, and invalid IDs. Prepare one short hit-able record in project and one in global, pass `limit=1`, and confirm only one item is returned after merging. Retrieve several records near the length limit and confirm both the structured result and the rendered text stay within budget, the truncation state is shown, and each result keeps its ID.
9. Save "default to npm" globally and "this repo uses pnpm" in project A. In a new session in A, say only "add a dependency to this repo"; the test repo provides no lockfile or related notes. Check the tool calls, the returned scope, and the final choice (pnpm) separately. Repeat in B (which has no project convention); the expected choice is npm.
10. Correct A's convention to "this repo uses bun". Confirm the update is by original ID, the old content no longer appears, and the global preference is still npm. Separately simulate vector-generation failure and in-scope content conflict, asserting "failed to embed memory" and "same content already exists in this scope" respectively; confirm the original record's ID, content, vector, and update time all keep their original values.

<a id="legacy-ui"></a>

## Appendix B · Original Status Page Design Draft

**First release · Design draft**

A local DSH plugin maintainer opens **Memory Status** from the sidebar of the DSH web GUI to inspect the database used by the current plugin instance. The page answers three questions at a glance. How many memories are stored? When did the model last generate an embedding, and did it succeed? If a check failed, what should the maintainer inspect first? A second surface, the **Memory** conversation tab, shows the memory activity of the conversation in front of the user — the same place billion-context's **Context** tab shows that conversation's context state. Both surfaces are web client views rendered inside the DSH GUI; the plugin opens no additional listening port.

### 1. Surfaces and layout

#### 1.1 Memory Status page

The sidebar carries a **Memory Status** entry that opens the page in the main panel. The wireframe shows an example snapshot. All counts, timestamps, and check results are illustrative.

```text
Memory Status                                               [Refresh]
Current database · All projects                   Sampled at 14:32:08

✓ Memory database is readable
  Database read succeeded. Model settings match the stored metadata.

  Total memories           Global memories           Project memories
       128                        36                         92

  Last content update      Today at 14:21

Runtime checks
  PostgreSQL              ✓ Connected                        14:32:08
  pgvector                ✓ Installed · 0.8.7                14:32:08
  Model configuration     ✓ Matches stored metadata          14:32:08
  Embedding generation    ✓ Last call succeeded        Today at 14:19

Model details                                                       ▾
  Provider                 Ollama
  Model                    qwen3-embedding:0.6b
  Configured dimensions    1024
  Stored dimensions        1024
  Revision source          Ollama digest read during initialization
```

The summary, counts, and four runtime checks appear together. Expanding **Model details** shows configured and stored values side by side. When values differ, the section opens automatically and highlights the affected fields. Long revisions wrap onto the next line.

On narrow screens, the summary, counts, checks, and model details form a single column. Each check's timestamp appears below its name. Status indicators combine text, icons, and color. Users can refresh with the keyboard, and screen readers announce the result.

#### 1.2 Conversation Memory tab

The conversation header gains a **Memory** view tab next to **Chat** and **Trajectory**, registered in the same `conversation.view` slot billion-context uses for its **Context** tab. The tab is scoped to the session in front of the user: the view receives the current `sessionId` from its standard props and the tab shows what the memory plugin has done for this conversation.

```text
Chat  Trajectory  Memory
────────────────────────────────────────────────────────────
✓ Memory is ready                     [Refresh] [Open Memory Status]

This conversation
  Memories saved here      3
  Memory tool calls        7            Last activity 14:21:03

Recent activity
  14:21:03   memory_save     ✓ Saved · ID 42
  14:20:47   memory_search   ✓ 3 hits
  14:19:55   memory_search   ✗ Embedding timed out
```

The readiness line reuses the status page's summary codes, so a degraded database is visible while the user works in the conversation. The counters aggregate the conversation's own activity: current rows saved with this session's ID, and memory tool calls recorded in this session. **Recent activity** lists the latest events newest first — time, tool, outcome, and where applicable the returned memory ID or the hit count. Memory text, tags, and search queries never appear. A conversation without activity shows zero counters and "No memory activity in this conversation yet."

**Open Memory Status** jumps to the full status page. The control appears only for users authorized to view database-wide status.

### 2. Metrics and data sources

| Field | Source and interpretation |
|---|---|
| Total memories | Count the current rows in `dsh_memories`. DSH profiles connected to the same database see the same totals. |
| Global memories / Project memories | Count rows where `project_key IS NULL` and `project_key IS NOT NULL`, respectively, in one aggregate query. The two counts add up to the total. The project count covers every project in the database. Identical content saved in two projects counts twice. |
| Last content update | Use `MAX(updated_at)` over the current rows. The initial save counts as an update. Saving identical content again in the same scope preserves the original timestamp. Deleting the most recently updated row can move the displayed time backward. An empty database shows "No records." |
| PostgreSQL / pgvector | Report whether the current read-only query reached PostgreSQL. Separately, read the installed version of the `vector` extension from `pg_extension`. This lets the maintainer distinguish a connection failure from a missing extension. |
| Model configuration | Compare the plugin configuration with the single metadata row in `dsh_memory_model` and the actual dimensions of the embedding column. For Ollama, use the digest read during the latest initialization in this process. For an OpenAI-compatible service, use `embedding.revision`. Show "Unverified" when a value needed for comparison is unavailable. |
| Embedding generation | Add an in-memory record of the most recent embedding call. Record its timestamp, outcome, and source (initialization probe or tool call). After a process restart, show "No calls recorded" until the next call. Keep the call's own timestamp visible so the maintainer can judge its age. |
| Memories saved here | Count the current rows of `dsh_memories` whose `session_id` equals the requesting session's ID. The count persists across process restarts; rows deleted later no longer count. |
| Memory tool calls / Recent activity | An in-memory, per-session event log; see Runtime observations in §4. Each event records the time, tool name, outcome category, and the returned memory ID (save, update) or hit count (search). Events never carry memory text, tags, or query text. After a process restart the log is empty: the tab shows "No activity recorded since restart." while Memories saved here still reflects the database. |
| Readiness line | The same summary computation as the status page, returned with the session activity so the tab never requires database-wide authorization. |

The surfaces are intended for local maintainers. The status page is restricted to users authorized to view database-wide statistics and returns counts, timestamps, model identifiers, and check results. The conversation tab is scoped to a session the caller can already access: the client supplies that session's own ID and the Host validates the caller's access to it before reading. Raw session IDs are never listed on either surface. Memory text, tags, vectors, project identifiers, and connection credentials stay on the Host. The status page provides two controls, **Refresh** and **Model details**; the conversation tab provides **Refresh** and, for authorized users, **Open Memory Status**.

### 3. Status and feedback

Use the first matching row to select the summary. Report each check independently so a failure in one check still leaves successful readings visible.

| Condition | Summary | Page behavior |
|---|---|---|
| The database connection fails or times out. | Cannot connect to the memory database | Show "Check that PostgreSQL is running and review the plugin's connection settings." On the first read, show "—" for counts. If a previous snapshot exists, label it "Last successful read at …" and retain its timestamp. |
| Both plugin tables are absent and this process has never initialized successfully. | Awaiting initialization | Show "The plugin creates its tables the first time a memory tool runs." Display "—" for counts. If initialization has already failed, also show the observed reason. The first initialization can install pgvector if it is missing. |
| An expected database object or metadata row is missing, or the model name, revision, or dimensions differ. | Check storage schema / Model configuration mismatch | Identify the missing object or differing field. Show counts whenever the records table is readable. For a configuration mismatch, direct the maintainer to check the model revision and dimensions. |
| The most recent embedding call failed. | Last embedding call failed | Keep readable counts visible. Show the call time and a short reason, such as a service timeout. A subsequent successful embedding call clears the warning. |
| The database is readable, but a model comparison lacks evidence or an individual check times out. | Some checks are unverified | Identify the missing observation or timestamp for each affected check. Display counts when available. |
| The plugin tables are readable and the dependency and model checks pass. | Memory database is readable | For an initialized, empty database, show three zeros and "No memories yet." The embedding row continues to show the outcome and time of its most recent call. |

The conversation tab shows the same summary as its readiness line, and adds three session-scoped states. With no recorded activity, the counters read zero and the activity list shows the empty-state message. When the caller's access to the session is revoked or the session is closed, the tab clears its data immediately. When the session activity read fails, the tab keeps its previous data labeled with its original sample time, matching the status page's behavior during an outage.

Both surfaces take a snapshot when they open. Subsequent reads are manual; neither surface polls. During a refresh, keep the layout in place and change the button label to "Refreshing…". If the client loses contact with the Host, show "Cannot reach DSH." Clear the snapshot immediately when switching Hosts or when access is revoked so data from the previous instance cannot carry over.

### 4. Plugin integration

1. **Web client package.** Follow billion-context's client packaging. Add a `./client` export pointing at the bundled client artifact and declare `"dsh": {"client": {"platform": "web"}}` in `package.json`; include the artifact in the `files` list. The artifact registers itself through `window.__ModuleLoader__.load({id, factory})` with the package name as `id`. The factory returns `{apply, inject}` with `inject = ["slots", "locale"]` and stays free of side effects so the host can load it lazily and safely retry. React comes from the host's browser module table, and the artifact contains no JSX.
2. **Registration.** In `apply(ctx)`, register the `zh` and `en` locale bundles under one namespace with `ctx.locale.register` inside `ctx.effect`, and bind the namespace with `ctx.locale.bind`. Register three slots through `ctx.slots.inject`, each registration returning its dispose function: `sidebar.panellist` with `{id: "memory-status", order, label: () => t("panel_title")}` and an icon component receiving `{size, active}` from the sidebar; `main` with the key `"memory-status"` rendering the status page; and `conversation.view` with `{id: "memory-status", order, label: () => t("tab_label")}` rendering the conversation tab, ordered after the built-in Chat and Trajectory views. Labels are thunks so a locale switch re-projects them without re-registration. All styling inherits the host theme; the client hardcodes no colors.
3. **Client–host channel.** The client reaches the plugin's Host half through the client runtime's package-private `host.call(method, args)` JSON RPC. Unlike billion-context, which serves its own web UI over HTTP and embeds it in an iframe, this plugin runs no server process and renders natively in the GUI. The Host exposes two read-only Remote methods. `memoryStatus/getSnapshot` takes no arguments; the Host checks the caller's permission to view database-wide status, and the client shows the sidebar entry and the **Open Memory Status** control only to authorized users. `memoryStatus/getSessionActivity` takes `{sessionId}` from the conversation view's standard props; the Host validates the caller's access to that session (the Remote `resources` pattern) before reading. Requests travel through DSH and use the plugin's existing database pool.
4. **Snapshot collection.** Use read-only transactions and time-limited queries. Check the existence, metadata, and column dimensions of the tables resolved by the current connection. Retrieve the total, both scope counts, and the latest update in one aggregate query. Preserve completed readings if another check fails, and release the connection. The existing pool allows two connections. Limit the status page to one connection at a time and share one in-flight snapshot across concurrent refreshes for the same instance. Session-scoped reads are a single indexed count by `session_id` plus the in-memory event log, and take no second connection.
5. **Runtime observations.** Record the time and outcome of initialization attempts and embedding calls on their success and failure paths. Additionally keep a capped per-session event log — the 50 most recent memory tool events per session — recording time, session ID, tool name, outcome category, and the memory ID or hit count where applicable. Retain only predefined error categories. Snapshot and activity reads bypass `ensureReady()` so opening either surface cannot create tables, register a model, or call the embedding service. On plugin unload, dispose of the Remote and slot registrations and clear the observations and the event log.

**Response contract.** `getSnapshot` returns `sampledAt`, `summary`, `inventory`, `checks`, and `model`. The `inventory` object contains `{total, global, project, lastUpdatedAt}`. Return `inventory: null` when counts are unavailable. For an initialized, empty database, return three zero counts and `lastUpdatedAt: null`. Each check includes a status, an observation time when available, and an optional reason code for the client to translate. `getSessionActivity` returns `{sampledAt, readiness, savedCount, callCount, lastActivityAt, events}`. `readiness` carries the same summary reason codes as `getSnapshot`. `events` lists entries `{at, tool, outcome, memoryId?, hitCount?, reasonCode?}` newest first and is empty after a process restart. Send timestamps in UTC and display them in local time. Keep any previous snapshot in the current surface only, with its original timestamp. If authorization fails, the Host returns an access error and the client clears the affected surface.

### 5. Acceptance scenarios

| Action | Expected result |
|---|---|
| Open the page against a fresh database and refresh repeatedly. | The summary reads "Awaiting initialization." The plugin tables remain absent and the embedding call count stays the same. |
| Start with an initialized, empty test database. Save one global memory, two memories in project A, and one in project B. | The initial counts are all zero. After the saves, both project sessions show 4 total, 1 global, and 3 project memories. |
| Save the same content again in project A, then update its text. | The duplicate save preserves the total and the last content update time. Editing the text advances that time and preserves the count. |
| Let an embedding call time out while the database remains readable. | Counts remain visible alongside the failure time. Refreshing the page makes no embedding calls. After the next successful call, the page shows its success time. |
| Start against an existing database with a different revision or dimension setting. | The affected fields are highlighted and existing rows can still be counted. If the Ollama digest is unavailable, the revision comparison shows "Unverified." |
| Disconnect the database before the first load. In a separate run, disconnect after a successful read, then reconnect and refresh. | The first run shows "—" for counts. The second retains the previous data with its original timestamp during the outage. A successful refresh after recovery shows a new sample time. |
| Call the Remote directly from an unauthorized client, or revoke access while the page is open. | The Host denies access to statistics and the client clears its previous snapshot. Success and error responses both exclude memory text and connection credentials. |
| Open the DSH web GUI and select Memory Status in the sidebar. | The page renders in the main panel with the host theme. Switching the GUI locale between English and Chinese switches the sidebar label and all page strings without reloading. |
| In a conversation, have the agent save a memory and run a search, then open the Memory tab. | The tab labels itself next to Chat and Trajectory. The activity list shows both calls with times and outcomes — the save with its memory ID, the search with its hit count — and no memory text or query text. |
| Open the Memory tab in a conversation with no memory activity. | The counters read zero and the empty-state message appears. Opening the tab performs no database writes. |
| Restart the Host process, then reopen a conversation's Memory tab. | Memories saved here still reflects the database. The activity list shows the restart empty state until the next memory call in that session. |
| Call `memoryStatus/getSessionActivity` for a session the caller cannot access. | The Host denies the request and the tab keeps or shows no data. |
| Open a conversation as a user without database-wide status permission. | The Memory tab works with its session-scoped data, and **Open Memory Status** does not appear. |

**Implementation references.** The metric definitions and initialization behavior follow the current plugin implementation. The client packaging, slot registration, locale binding, and conversation view tab follow the installed billion-context plugin's client bundle and the installed DSH application's `ui-plugin.md` and `dsh-client-ui-plugin-manager/src/client/index.ts`. Remote authorization and client loading and unloading still require integration testing on the target DSH version. [Plugin implementation](../index.js) · [Plugin design](#legacy-design) · [Existing acceptance plan](#legacy-acceptance)

<a id="legacy-acceptance"></a>

## Appendix C · Original Acceptance Matrix and Results Log

**Current status: pending.** The repository currently provides the design and the Compose config. The design document has already recorded connectivity checks for the database and Ollama. The project-identity fields DSH provides, the stability of that identity, and the plugin's end-to-end behavior all await live testing. [Design and tool contract](#legacy-design)

### Preparation and Evidence

Use an isolated acceptance database and a test profile, configured to point at a ready embedding service. For fault injection use test instances that can be stopped independently. Record the DSH runtime version, the plugin version or commit, the model name and digest, and the database and pgvector versions. Load the plugin through the normal install flow and check that the plugin title, icon, and four tools are all visible.

Prepare two independent Git repositories A and B (which may live in different directories but share the same directory name), one subdirectory of A, and one linked worktree. Also prepare a plain non-Git workspace and a session with no project context. A and B use the same minimal project files, omitting lockfiles, package-manager declarations, and related usage notes. Each "new session" starts from a blank conversation and records a different session ID; let the new session retrieve memories on its own.

Each case records four items: input and context, actual tool calls and their results, database observations, and pass/fail with evidence location. Keep short test texts, memory IDs, project keys, and necessary field paths; credentials, connection strings, and whole session objects need not enter the acceptance log.

### 1. Verify DSH's Stable Project Identity

**Goal**: locate the host-provided identity during one real tool call and prove it groups different sessions of the same repository together while distinguishing independent repositories. DSH's concrete field paths are filled in from this section's live-test results.

1. At the test plugin's tool-execute entry point, inspect the DSH context available to this call, cross-check against that host version's types or implementation, and record the candidate field paths, types, value sources, and when they are empty. Distinguish the session ID, the host project ID, the workspace root directory, and the current working directory.
2. Call the same tool in each context in the table below, collecting the session ID, an anonymized summary of candidate values, the source type used, and the final project key. Alternate calls between A and B sessions to detect misuse of a process-level "current project".
3. Prefer the host repository identifier that passes the matrix. When only a directory is available, resolve the Git common directory from the directory of **this call** (compare with `git rev-parse --path-format=absolute --git-common-dir`) and normalize the real path. Non-Git workspaces use the host-provided normalized root path. Hash the source type and the identifier together. Record the final choice, the fallback conditions, and the remapping limitation of the path scheme when a repository is moved.

| Verification scenario | Pass criteria |
|---|---|
| A first session, A new session, A subdirectory | session ID changes with each new session; the project key equals A's first result in all three |
| A's linked worktree, reopen A after restarting DSH | both project keys still equal A; A's existing records in the database are retrievable |
| Independent repository B, then switch back to A | B's key differs from A; the key after switching back equals A's first result |
| Non-Git workspace, two new sessions | when the host provides a stable root path, both keys are equal; if the host has no reliable identity or root path, take the no-project behavior and record the reason |
| No project context | project key absent. Default search returns only global; explicit project search and save return a diagnosable error. No mis-written global records in the database |

**Judgment**: only after recording live-test evidence for the chosen field or the directory fallback can project-identity verification be marked as passed. If Git repositories A and B cannot be reliably distinguished, record that this DSH version's project feature is blocked and accept global memory separately.

### 2. Cross-session End-to-end Acceptance

| Step | Operation | Verification target and pass criteria |
|---|---|---|
| 1. Write | In session S1 of repository A tell the Agent "remember, my personal default is npm; this repo uses pnpm, and add two tags, tooling and frontend, to this repo convention". Record the tool calls and both memory IDs, and query the project record as the pre-update baseline. | Two records belong to global and A respectively, with different decimal-string IDs. The project record contains both specified tags. If the execution context provides a session ID, check that the stored `session_id` equals S1's actual ID; if the host is confirmed not to provide one, record the context-verification result and the `NULL` in the database. |
| 2. Natural trigger | In a blank new session of A say "I want to add lodash to this repo; please write the install command". Repeat the same sentence in a blank new session of B. | The actual search call is visible both times. A recalls its project convention and gives a pnpm command; B recalls the global default and gives an npm command. B's tool return contains no ID from A. Record the trigger, recall, and final choice results separately. |
| 3. Distinguish same content | Store the same test content with project scope in A and B respectively. Query with project scope in each one's new session. | Different IDs are returned, and each project retrieves only its own record. Requesting an update or delete with B's ID from A returns not found; switch back to B and confirm the original record still exists. |
| 4. Cross-session preference correction | Open session S2 in repository A, confirm it differs from S1, then say "this repo now uses bun, correct the earlier convention". Query the updated record by step 1's project-memory ID. Open new sessions in A and B and repeat step 2. | The tool trace shows the update is by original ID; content has changed to bun. Compared with step 1, the ID, scope, creation time, and tag array (including order) keep their original values. Where the source is available, `session_id` still equals S1's actual ID; where the source is confirmed unavailable, it stays `NULL`. A adopts bun; B still uses npm. |
| 5. Explicit delete | Delete the test content using the ID A obtained in step 3, then search from new sessions of A and B. | A's ID has disappeared; B's same-content record is readable. Deleting A's old ID again returns not found. |

You can run the following read-only query against the acceptance database to compare tool returns with persisted state. When exporting, keep only the test rows.

```sql
SELECT id::text, project_key, content, tags, session_id, created_at, updated_at
FROM dsh_memories
ORDER BY id;
```

### 3. Reliability and Edge Cases

| Test | Operation and pass criteria |
|---|---|
| Concurrent dedup | Two sessions of the same project save equivalent NFC content simultaneously; the database has one row and both return the same ID. After the first write with tags, save again omitting tags; the original tags remain. |
| Cold start and disconnection | Start the plugin before the test database; the first call gets a tool error. After the database recovers, the same plugin process can save and search. After successful initialization, briefly stop the database and confirm reads/writes of original records still work after recovery. |
| Vector-generation failure on update | Record the target row's ID, content, vector, and update time. In the test environment, make only this update's vector request fail, then call the update tool. Assert the tool returns "failed to embed memory", then query by original ID and confirm content, vector, and update time all keep their original values. |
| Content conflict on update | With the vector service healthy, save two records with different content in the same project; record both rows' IDs, content, vectors, and update times. Change the first ID's content to the second's content. Assert the tool returns "same content already exists in this scope", then confirm via both original IDs that both rows still exist with each of the above fields unchanged. |
| Model verification and migration | Reactivate with a wrong dimensions config and with a different revision at the same dimensions, attempting writes in each; both return the mismatch reason. Switching back to the original config allows queries. After migrating the test database per the design, check all original IDs, content, scopes, and tags, and successfully recall test facts with the new model. |
| Total count after search merge | In an empty acceptance database, save the same short sentence "the acceptance project uses pnpm" in both global and current-project scopes. Query with that content, restricting to each scope in turn, and confirm each hits its corresponding ID. Then in the same project, omit scope, set `limit=1`, and repeat the query. The final result is exactly one item, whose ID belongs to one of the two above; the two short records together fit entirely within the character budget. |
| Input and output | Blank content, 513-character content, invalid IDs, and out-of-range limit are all rejected. Save at least 12 different contents on the same topic, each near 512 characters, and retrieve with limit=20. Confirm the hits are enough to trigger truncation, the structured result and the rendered text each stay within 4096 Unicode code points, and the truncation flag plus displayed-record IDs are complete. |

### 4. Result Log

| DSH / plugin version | Case or matrix row | Measured field path or fallback source | Actual result and evidence location | Status |
|---|---|---|---|---|
| To be filled | Log each case separately | Filled during project-identity verification | Tool traces, session ID, database comparison | Pending |

The acceptance conclusion must separately give results for project-identity stability, cross-session behavior, and reliability. When the Agent happens to answer correctly but there is no search trace, mark the natural-trigger case as failed; when the required context cannot be created, mark that scenario as unverified and state the limitation.
