# DSH Memory architecture

DSH Memory gives a DSH agent six tools for storing and recalling short facts across conversations. SQLite holds the durable records. An embedding service receives the text of saves, edits, and vector searches. The DSH web client reads status from the host web server. The agent decides when to call a tool according to the plugin's prompt and settings.

```mermaid
flowchart LR
  Agent[DSH agent] --> Tools[Tool handlers and policy]
  Tools --> Provider[Embedding provider]
  Tools --> Store[SQLite store]
  Store --> DB[(Memory rows and FTS5)]
  Client[DSH status panel and conversation tab] --> Routes[Host status routes]
  Browser[Standalone dashboard] --> Routes
  Routes -->|read-only connection| DB
  Tools --> Events[In-process activity]
  Routes --> Events
```

## Startup and configuration

The bundle patch enables memory and automatic recall, disables automatic writes, and sets the database to `~/.dsh/dsh-memory/memory.sqlite3`. When a caller omits the path, the JavaScript default is `~/Library/Application Support/dsh-memory/memory.sqlite3`. The patch points to a local Ollama instance using `qwen3-embedding:0.6b` with 1,024 dimensions. The optional Compose stack runs Ollama and a one-shot model pull. [Bundle configuration](../cordis.patch.yml) · [Service setup](../docker-compose.yml)

At activation, `apply` validates configuration, opens the store, registers tools and a system prompt section, and attaches agent lifecycle listeners. Tool calls check `enabled`. Calls marked `automatic` additionally require `autoRecall` for search or `autoSave` for mutations. Every write (`memory_save`, `memory_update`, `memory_delete`, `memory_archive`, `memory_restore`) requires an explicit `trigger` (`explicit` for a direct user request, `automatic` for an agent-initiated operation); a missing trigger fails with a retryable parameter error so an omitted field never silently writes. `memory_search` still defaults an omitted trigger to explicit. Disabling tools still initializes storage and registers status routes when the host provides a web server. [Plugin lifecycle](../index.js#L486)

## Storage and visibility

| SQLite object | Purpose |
| --- | --- |
| `dsh_memories` | Content, JSON tags, Float32 embedding, search tokens, scope, timestamps, expiry, archive state, source session/message and predecessor ID |
| `dsh_memory_projects` | Maps the project key to a display path |
| `dsh_memory_model` | Binds the file to one model, revision and dimension count |
| `memory_fts` | FTS5 index of content and tag tokens, maintained by insert, update and delete triggers |

The synchronous store loads sqlite-vec, disables further extension loading, enables WAL and sets a five-second busy timeout. Initialization and migration run inside an immediate transaction. Schema version 2 adds nullable provenance and supersession fields to version 1. Separate unique indexes enforce content uniqueness for global rows and for each project, including archived records. [Schema and migrations](../storage-sqlite.js#L23)

A null project key means global. Inside Git, the key hashes the canonical common Git directory, so linked worktrees share memory. If Git lookup fails, the resolver hashes the session working directory with a distinct prefix. With no working directory, unscoped search sees global records and explicit project operations that need a project key fail. ID-based mutations can affect a global record or one in the current project. [Project resolution](../index.js#L205) · [Visibility predicates](../storage-sqlite.js#L74)

## Tool execution

- **Save and update.** The plugin normalizes content, resolves scope as needed and requests an embedding. Ollama supplies its model digest through the tags API. An OpenAI-compatible provider uses a configured revision. On the first successful binding, the store records or checks model identity. Save reuses an active exact duplicate in the same scope. Supersession archives an active predecessor and inserts its replacement in one transaction. Update rewrites content, tokens and vector under the same ID. [Embedding and binding](../index.js#L565) · [Write operations](../storage-sqlite.js#L85)
- **Search.** The default is hybrid. Supplying only a similarity threshold selects semantic search. sqlite-vec computes cosine similarity over eligible rows, while FTS5 ranks segmented content and tag terms with BM25. Hybrid mode combines candidate ranks by reciprocal rank fusion. The minimum cosine score applies to the vector channel. Keyword search works offline. An automatic hybrid search without an explicit threshold may fall back to keyword on an embedding request error. The response limits both row count and the serialized memory array (4,096 Unicode code points). [Search handler](../index.js#L727) · [Retrieval and ranking](../storage-sqlite.js#L136)
- **Archive, restore and delete.** Default searches exclude archived or expired records. Expiry takes effect through the search predicate. Restore clears the archive marker and replaces the expiry with a new TTL or permanent retention. Delete removes the row and its FTS entry. These operations use local storage only. [Lifecycle operations](../storage-sqlite.js#L120)

## Status and user interfaces

The client adds a sidebar status page and a conversation activity tab. The server combines read-only SQLite queries with process-local observations. Saved counts survive restarts. The last embedding observation and event history reset on unload. The event feed retains 50 entries per session and 200 across sessions. Optional session metadata enriches the dashboard with titles and paths. [Client registration](../client.js#L516) · [Activity collection](../index.js#L974)

| Host route under `/memory-status/` | Current access and response |
| --- | --- |
| `locale/zh` | Requires authentication. Returns Chinese UI strings. |
| `snapshot` | Requires owner. Returns inventory, model checks and host origin. |
| `session` | Requires owner and a session ID. Returns saved count and recent activity. |
| `web` | Requires owner. Returns cross-project memory content, groups and activity as JSON. |
| `dashboard` | Allows anonymous access. Embeds the cross-project data in a self-refreshing HTML page. |

The standalone page opens at the host origin in a new browser window. Its access policy differs from the JSON endpoint that serves equivalent data. [Route registration](../index.js#L1126) · [Prioritized review and acceptance checks](recommendations.md)
