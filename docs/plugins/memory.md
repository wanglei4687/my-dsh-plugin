# DSH Memory architecture

Use Memory for stable preferences, decisions and diagnostic experience across sessions. Keep repository-wide procedures in AGENTS.md and the project skill. Use [workflow checkpoints](workflow-governance.md#resume-a-task) for task progress.

**What enters a new session?** With automatic recall enabled, the plugin can supply pinned directives while assembling model context. Other records require a search. The agent uses the memory prompt to decide when a search is useful. A successful write alone does not prove that a later model used the memory.

```mermaid
flowchart LR
  Agent[DSH agent] --> Tools[Tool handlers and policy]
  Tools -->|New content or vector query| Provider[Embedding provider]
  Provider --> Tools
  Store -->|Pinned rules| Agent
  Tools --> Store[SQLite store]
  Store --> DB[(Memory rows and FTS5)]
  Client[DSH status panel and conversation tab] --> Routes[Host status routes]
  Browser[Standalone dashboard] --> Routes
  Routes -->|read-only connection| DB
  Tools --> Events[In-process activity]
  Routes --> Events
```

## Startup and configuration

The bundle patch enables memory and automatic recall, disables automatic writes, and sets the database to `~/.dsh/dsh-memory/memory.sqlite3`. When a caller omits the path, the JavaScript default is `~/Library/Application Support/dsh-memory/memory.sqlite3`. The patch points to a local Ollama instance using `qwen3-embedding:0.6b` with 1,024 dimensions. The optional Compose stack runs Ollama and a one-shot model pull. [Bundle configuration](../../dsh-memory/cordis.patch.yml) · [Service setup](../../dsh-memory/docker-compose.yml)

| Setting | Type | Default and effect |
| --- | --- | --- |
| `enabled` | boolean | `true`. Gates conversational memory operations. |
| `autoSave` | boolean | `false`. Controls agent-initiated writes. Enabling it does not start a background summarizer. |
| `autoRecall` | boolean | `true`. Allows agent-initiated search and pinned context. |
| `databasePath` | string | Absolute or home-relative path. The shipped override is shown above. |
| `embedding.provider` | string | Ollama by default. Use `openai-compatible` with an explicit model revision. |
| `embedding.baseUrl`, `model`, `dimensions` | string, string, integer | Required. Ollama URLs end in `/v1`. Dimensions must match the returned vector. |

The embedding endpoint receives content for new vector writes and queries for semantic retrieval. Recalled records and pinned rules can enter a remote model prompt even with local embeddings. Keep secrets out of memory.

At activation, `apply` validates configuration, opens the store, registers tools and a system prompt section, and attaches agent lifecycle listeners. Tool calls check `enabled`. Calls marked `automatic` additionally require `autoRecall` for search or `autoSave` for mutations. Every write (`memory_save`, `memory_update`, `memory_delete`, `memory_archive`, `memory_restore`) requires an explicit `trigger` (`explicit` for a direct user request, `automatic` for an agent-initiated operation); a missing trigger fails with a retryable parameter error so an omitted field never silently writes. `memory_search` still defaults an omitted trigger to explicit. Disabling tools still initializes storage and registers status routes when the host provides a web server. [Plugin lifecycle](../../dsh-memory/index.js)

## Use memory in a conversation

Ask the agent to save one durable decision per record. For example, “Remember that project documentation should be written in English. Pin that rule in this repository.” The corresponding `memory_save` request is shown below. Pinning requires an explicit user request with a current user message.

```json
{
  "scope": "project",
  "trigger": "explicit",
  "content": "Write project documentation in English.",
  "record": {"kind": "directive", "key": "docs.language", "value": "en", "pinned": true}
}
```

To inspect the effective rule, call `memory_search` with the following arguments. Omitting scope includes the current project and global defaults when the project is known.

```json
{"trigger":"explicit","intent":"rules","key":"docs.language"}
```

For a past incident, ask “What did we learn about Desktop route registration?” A project-only offline lookup can use the following request.

```json
{"trigger":"explicit","scope":"project","query":"Desktop route registration","mode":"keyword","limit":5}
```

### Record types and precedence

| Record kind | Use | Constraints |
| --- | --- | --- |
| Omitted | Ordinary note | Content and scope remain required |
| `directive` | Durable instruction | Requires key and value. Only directives can be pinned |
| `fact` | Confirmed information | Supply both key and value or neither |
| `experience` | A decision or incident with its outcome | Use content, optional entities and provenance |
| `summary`, `hypothesis` | Derived account or tentative interpretation | Supply sources with at least one `supports` relation. Mark counterevidence as `contradicts` |

Use up to 512 characters of normalized content and eight tags of up to 32 characters each. For an intentional change of decision, save a new record with `supersedesId` in the same scope. For a correction to the same item use `memory_update`. Set `pinned` separately from content or effective dates. Confirm the returned action and ID. A reused record need not have changed its pin state.

Before each step, the plugin resolves the session's project. The synchronous context provider requires a prepared identity matching the current session and working directory. It resolves each key before filtering pins. An unpinned project override therefore suppresses a pinned global default with the same key. The block contains at most eight whole rules and 1,024 Unicode code points including its header. The current request takes precedence. Verify the generated result separately from rule lookup.

## Storage and visibility

| SQLite object | Purpose |
| --- | --- |
| `dsh_memories` | Content, JSON tags, Float32 embedding, search tokens, scope, timestamps, expiry, archive state, source session/message and predecessor ID |
| `dsh_memory_projects` | Maps the project key to a display path |
| `dsh_memory_model` | Binds the file to one model, revision and dimension count |
| `memory_fts` | FTS5 index of content and tag tokens, maintained by insert, update and delete triggers |
| `dsh_memory_occurrences` | Source identity and occurrence metadata |
| `dsh_memory_evidence` | One-hop links between derived records and sources |
| `dsh_memory_intervals` | Effective time ranges for historical lookup |
| `dsh_memory_entities` | Entity keys for filtering |
| `workflow_checkpoints` | Separate, lazily created project progress table |

The synchronous store loads sqlite-vec, disables further extension loading, enables WAL and sets a five-second busy timeout. Initialization and migration run inside an immediate transaction. Schema version 2 adds nullable provenance and supersession fields. Version 3 adds a lineage ID and backfills same-scope supersession groups. Version 4 adds typed keys, values and pins. Version 5 adds occurrences, evidence, intervals and entities, including backfill of legacy source message IDs. Separate unique indexes enforce content uniqueness for global rows and for each project, including archived records. [Schema and migrations](../../dsh-memory/storage-sqlite.js)

A null project key means global. Inside Git, the key hashes the canonical common Git directory, so linked worktrees share memory. If Git lookup fails, the resolver hashes the session working directory with a distinct prefix. With no working directory, unscoped search sees global records and explicit project operations that need a project key fail. ID-based mutations can affect a global record or one in the current project. [Project resolution](../../dsh-memory/index.js) · [Visibility predicates](../../dsh-memory/storage-sqlite.js)

## Tool execution

- **Save and update.** The plugin normalizes content, resolves scope and checks existing records before embedding. It rechecks inside the write transaction. An exact duplicate can be reused offline. A new vector write requires a working provider. Resolve conflicts or restore archived records before retrying. Ollama supplies its model digest through the tags API. An OpenAI-compatible provider uses a configured revision. On the first successful binding, the store records or checks model identity. Save reuses an active exact duplicate in the same scope. Supersession archives an active predecessor and inserts its replacement in one transaction. Update rewrites content, tokens and vector under the same ID. [Embedding and binding](../../dsh-memory/index.js) · [Write operations](../../dsh-memory/storage-sqlite.js)
- **Search.** The default is hybrid. Supplying only a similarity threshold selects semantic search. sqlite-vec computes cosine similarity over eligible rows, while FTS5 ranks segmented content and tag terms with BM25. Hybrid mode combines candidate ranks by reciprocal rank fusion. The minimum cosine score applies to the vector channel. Keyword search works offline. An automatic hybrid search without an explicit threshold may fall back to keyword on an embedding request error. The response limits both row count and the serialized memory array (4,096 Unicode code points). [Search handler](../../dsh-memory/index.js) · [Retrieval and ranking](../../dsh-memory/storage-sqlite.js)
- **Archive, restore and delete.** Default searches exclude archived or expired records. Expiry takes effect through the search predicate. Restore clears the archive marker and sets a new TTL or permanent retention. If another version in the same lineage is active, restore returns a conflict. An explicit `rollback: true` archives the other active versions and restores the requested row in one transaction. Delete removes the row and its FTS entry. These operations use local storage only. [Lifecycle operations](../../dsh-memory/storage-sqlite.js)

### Retrieval and history

Default search returns up to five records, with an allowed limit of 1–20. The default cosine threshold is 0.3. Hybrid retrieval takes up to `max(30, 3 × limit)` candidates from each channel and sums `1 / (60 + rank)` using one-based ranks. Inspect `matchedBy`, `mode`, `fallback`, `truncated` and `estimatedReturnedTokens` when debugging a result.

Use `kind` or `entity` to narrow a query. Use `asOf` with a dated query for records with a covering effective interval. Undated rows and records expired at the current time are excluded. Historical search can return superseded records. Do not combine it with `archived: true`. Use `intent: "evidence"` and a visible decimal-string ID to inspect one hop of supporting and contradicting records. Rule and evidence lookups require no embedding.

## Trace push

`instrumentTool` wraps `memory_search` and `memory_save` with a metadata-only
trace producer. `memory_search` publishes `memory.completed` with span kind
`memory.recall`; `memory_save` publishes it with `memory.save`. Both the success
and error paths publish an event. Each invocation generates a fresh `opId`, and
`callId` is taken from the host `exec.callId` so ingest can align the memory span
with the host `tool.call` span. The outcome is `ok`, `zero` (recall returned no
hits), or `error`; `scope`, `resultCount`, `durationMs`, `mode`, `fallback`, and
a stable `reasonCode` are added only when available. The envelope never carries
memory content, `preview`, `topHits`, the search query, or any memory body text.
The push is
`ctx.get?.('workflowTrace')?.ingest(event)` inside `try`/`catch`: a missing or
failing trace service is silent and never affects the tool result. See
[trace contract §5/§7](../trace-contract.md).

## Status and user interfaces

The client adds a sidebar status page and a conversation activity tab. The server combines read-only SQLite queries with process-local observations. Saved counts survive restarts. The last embedding observation and event history reset on unload. The activity cache tracks up to 200 sessions, 50 events per session and 200 events in the shared feed. The last search is retained separately for each tracked session. The top three hit references keep IDs and ranking metadata. Owner views resolve previews from current rows, so deleting or archiving a hit removes its old preview. Optional session metadata enriches the dashboard with titles and paths. [Client registration](../../dsh-memory/client.js) · [Activity collection](../../dsh-memory/index.js)

| Host route under `/memory-status/` | Current access and response |
| --- | --- |
| `locale/zh` | Requires authentication. Returns Chinese UI strings. |
| `snapshot` | Requires owner. Returns inventory, model checks and host origin. |
| `session` | Requires owner and a session ID. Returns saved count and recent activity. |
| `web` | Requires owner. Returns cross-project memory content, groups and activity as JSON. |
| `dashboard` | Requires owner. Returns the standalone HTML view of the cross-project data. |

The standalone page opens at the host origin in a new browser window. The JSON and HTML routes both require an authenticated owner. Each loads up to 2,000 records by default and accepts a limit between 1 and 10,000. The main panel filters loaded records by project, scope and archive status. The conversation tab shows recent activity and recall evidence. [Route registration](../../dsh-memory/index.js)

## Troubleshooting

- If Ollama is offline, try keyword mode or a direct rule lookup. For a model binding failure compare the configured model, digest or revision, and dimensions with the original binding. Back up before changing storage. An incompatible vector space requires a separate store or deliberate migration.
- For a tab returning HTTP 404, follow the [Desktop registration checks](../development.md#desktop-and-ui-acceptance). Empty activity is a valid response.
- If a rule is missing, check the effective scope, pin, project identity, recall control and context budget.

## Verification

Run `node --test dsh-memory/test-memory-policy.mjs dsh-memory/test/*.test.js` from the repository root. The suites exercise tool policy, migration and lineage, dashboard permissions, loaded-record filtering and trace publication. `node dsh-memory/test-e2e.mjs` and `node dsh-memory/test/eval-zh.mjs` use an available embedding service and are useful for integration checks beyond the isolated tests.

## Workflow governance

The lead can use `workflow_checkpoint` to manage versioned project progress independently of embeddings. See [Workflow governance](workflow-governance.md) for usage, limits and recovery.
