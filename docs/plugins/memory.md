# DSH Memory architecture

Related architecture guide · [Request and continuity flow](architecture.md#request-and-continuity-flow) · [Desktop UI design](ui-design.md#memory)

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
| `suggestSave` | boolean | `false`. Ask the owner to review one new plain-text candidate at a time. Mutually exclusive with `autoSave`. |
| `adaptiveRecall` | boolean | `false`. Optionally reduce automatic search output when Context reports pressure. |
| `autoRecall` | boolean | `true`. Allows agent-initiated search and pinned context. |
| `databasePath` | string | Absolute or home-relative path. The shipped override is shown above. |
| `embedding.provider` | string | Ollama by default. Use `openai-compatible` with an explicit model revision. |
| `embedding.baseUrl`, `model`, `dimensions` | string, string, integer | Required. Ollama URLs end in `/v1`. Dimensions must match the returned vector. |
| `embedding.revision` | string | Required for `openai-compatible`. Ollama instead resolves the served model digest through its tags API. |
| `embedding.apiKey` | string | Optional. Adds an HTTP Bearer authorization header to embedding requests. Keep real credentials in the host's secret configuration, not in documentation or fixtures. |

The embedding endpoint receives content for new vector writes and queries for semantic retrieval. Recalled records and pinned rules can enter a remote model prompt even with local embeddings. Keep secrets out of memory.

At activation, `apply` validates configuration, opens the store, registers tools and a system prompt section, and attaches agent lifecycle listeners. Tool calls check `enabled`. Automatic search requires `autoRecall`. Automatic mutations require `autoSave`, except for individually approved suggestions described below. Every write (`memory_save`, `memory_update`, `memory_delete`, `memory_archive`, `memory_restore`) requires a nonempty `trigger` field (`explicit` for a direct user request, `automatic` for an agent-initiated operation); a missing trigger fails with a retryable parameter error so an omitted field never silently writes. An omitted trigger on `memory_search` is treated as non-automatic rather than being supplied through a schema default. Disabling tools still initializes storage and registers status routes when the host provides a web server. [Plugin lifecycle](../../dsh-memory/index.js)

`trigger` is caller-supplied intent metadata, not independent proof of user approval. Current host-message provenance checks protect pin creation and mutations involving pinned directives; suggested saves require an owner answer. `autoSave` and `autoRecall` are agent-policy guardrails, not substitutes for host authorization. Keep the declared trigger, source message and actual owner approval distinct in audit evidence. If the threat model includes a misbehaving agent, a future hardening phase should require host-verified provenance or owner approval for other destructive writes rather than trusting the trigger string alone.

## Automatic search budget

Set `adaptiveRecall: true` in the Memory bundle config to test the optional budget. It defaults to false. This setting cannot enable automatic recall or writes. Explicit searches, rules, evidence requests and pinned directives retain their existing limits.

With `adaptiveRecall` enabled, only automatic searches use the synchronous Context hint. A critical band skips retrieval before embedding and returns a truncated empty result. A high band or high pressure caps the serialized array at 2,400 Unicode code points. At the default 75% pressure threshold this can happen while the band is still elevated. Without a usable hint the normal 4,096 limit applies. Older Context versions can supply pressure alone.

When the [Context service](../../dsh-context/README.md#optional-integrations) and local token meter are available, a second limit applies to the rendered tool result. For input budget B after the output reserve, take U as the larger of the last step estimate and the current durable count. The allowance is the smallest of 2,048 tokens, 5% of B and the headroom to 90% of B, rounded down and clamped to zero. For B = 8,000, U = 6,000 allows 400 tokens. U = 7,100 allows 100. At 7,200 the search is omitted before embedding.

After an embedding request, Memory rechecks the limits and keeps the tighter ones. It removes whole rows from the bottom of the ranking until the displayed result fits, including keyword fallback and truncation notices. Empty results report zero returned memory tokens even when the tool displays an omission notice. A missing or failing meter leaves the character limit in effect. With the current Context plugin, metered automatic searches in one session share the allowance for the admitted step. A search claims capacity synchronously when its rendered result is ready. With 400 tokens available, a 300-token result leaves at most 100 for other searches. A rejected claim returns a truncated empty result. A new step resets the allowance and invalidates old claims. Empty searches spend no memory tokens. Older Context versions without shared accounting retain per-search limits. Provider token accounting and final prompt size can differ.

### Boundary with native compression

A [proposed native checkpoint](native-compression-engine.md#summary-expansion-and-plugin-boundaries) belongs to one session. It cannot create a durable Memory record, authorize a pin or update a workflow checkpoint. Preserve the existing save, approval and recall controls. On replacement, discard pending claims tied to the prior surface and remeasure before issuing another allowance. The automatic recall cap and the native minimum compression gain are independent quantities. Test a replacement between retrieval and claim, including a delayed embedding response.

## Review suggested memories

Opt in with this fragment inside the Memory bundle config. The shipped profile keeps both save switches off.

```yaml
autoSave: false
suggestSave: true
autoRecall: true
adaptiveRecall: false
```

The lead can propose a new untyped plain-text note using this tool input.

```json
{"content":"Project documentation uses English.","scope":"project","trigger":"automatic","tags":["docs"]}
```

The plugin checks duplicates before asking. A duplicate reuses its existing ID without a new write or embedding call. The Desktop approval card shows the scope, text, tags, expiration, project path when applicable and embedding origin. Approval applies once. Discard returns `{"status":"declined"}` and a metadata-only trace reason. A missing answer channel, delegated caller, cancellation, ambiguous answer or changed session cannot authorize a new write. No candidate queue is persisted. The host can retain its own interaction history.

This mode cannot automatically pin, supersede, update, archive, restore or delete. A tool call marked explicit still follows the existing direct-request rules. Keep user secrets out of proposals. Approval allows the configured embedding endpoint to receive the text. Search limits and pinned directives remain independent.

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

### Look up a known fact

Save a confirmed attribute as a keyed fact. For example, the following `memory_save` call stores a retention period.

```json
{"scope":"project","trigger":"explicit","content":"Billing backups are retained for 14 days.","record":{"kind":"fact","key":"billing.retention","value":"14 days"}}
```

Use `memory_search` with the exact key and an explicit scope. The lookup trims the key, preserves case and accepts 1–128 Unicode code points. Project lookup requires a project identity and never falls back to global records. Omit the key to list rules only with `intent: "rules"`. A blank or invalid rule key is an error.

```json
{"intent":"fact","scope":"project","key":"billing.retention","trigger":"explicit"}
```

| Status | Interpretation |
| --- | --- |
| `found` | One active keyed fact. Read `memories[0].recordValue` and retain its ID and scope. |
| `missing` | No current keyed fact in this scope. A directive, note or related topic cannot supply the missing value. |
| `conflict` | Multiple eligible owners or another active lineage member. Inspect the conflicting records before selecting a value. |
| `omitted` | Context budget prevented delivery. The result is truncated. Existence remains unknown to the caller. |

The lookup works offline and uses no embedding. Archived and expired records are excluded. Dated facts must cover the current instant. Automatic requests follow the automatic recall switch and optional context budget. Text, ranking, historical and entity filters are unavailable for this intent. When the key is unknown, use ordinary search to discover candidate records and check whether they state the requested fact. Do not assume an absent key means no relevant information exists elsewhere.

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

Use up to 512 characters of normalized content and eight tags of up to 32 characters each. For an intentional change of decision, save a new record with `supersedesId` in the same scope. For a correction to the same item use `memory_update`. Set `pinned` separately from content or effective dates. Confirm the returned action and ID. An explicit pin mismatch or a different record type returns a conflict on duplicate save. Use an explicit pin update or a confirmed replacement. Only a replacement directive can inherit a pin. A pinned predecessor requires an explicit trigger and current user message even if the pin field is omitted or false. The tool rechecks provenance under the write lock. This protection also applies to edits, archival, deletion and rollback involving a pinned record. Owner detail shows the record type, key and directive pin state.

RC2 assembles context before the first pre-step. The plugin resolves project identity in the assembly waterfall when its existing slot is empty, then reuses the matching session object, version and directory. Suppressed slots stay absent. The pre-step listener remains a fallback for older hosts. It resolves each key before filtering pins. An unpinned project override therefore suppresses a pinned global default with the same key. The block contains at most eight whole rules and 1,024 Unicode code points including its header. The current request takes precedence. Verify the generated result separately from rule lookup.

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

Concurrent semantic and hybrid searches can share an in-flight embedding for the same normalized query, project key, session instance, working directory and session version. Each search still applies its own visibility, filters, score threshold, budget and fallback rules. Completion or failure removes the pending entry. Agent disposal detaches the session map. Up to 32 distinct pending keys are tracked per session. Additional distinct queries run independently. No completed vectors or search results are cached by this mechanism. Saves and updates remain separate.

Default search returns up to five records, with an allowed limit of 1–20. The default cosine threshold is 0.3. Hybrid retrieval takes up to `max(30, 3 × limit)` candidates from each channel and sums `1 / (60 + rank)` using one-based ranks. Inspect `matchedBy`, `mode`, `fallback`, `truncated` and `estimatedReturnedTokens` when debugging a result.

Use `kind` or `entity` to narrow a query. Use `asOf` with a dated query for records with a covering effective interval. Undated rows and records expired at the current time are excluded. Historical search can return superseded records. Do not combine it with `archived: true`. Use `intent: "evidence"` and a visible decimal-string ID to inspect one hop of supporting and contradicting records. Rule and evidence lookups require no embedding.

### Strict hybrid search

For a single `memory_search` call, set `strictHybrid: true` with explicit `mode: "hybrid"` and `minScore`. Example for the local test corpus:

```json
{
  "query": "Which environment cannot be reached from the public internet?",
  "scope": "project",
  "mode": "hybrid",
  "strictHybrid": true,
  "minScore": 0.4,
  "limit": 5
}
```

Both the vector and keyword candidate lists must meet the cosine floor before applying their candidate limits. Candidates within 0.03 of the best eligible cosine form the first group. Each group uses the existing reciprocal rank fusion order, then scope and ID. The 0.03 tolerance is an experimental ranking choice. The returned `rrfScore` describes fusion within that ordering and can decrease or increase across the group boundary.

This option rejects rules, evidence, missing thresholds and non-hybrid modes. An embedding failure remains an error because a keyword-only fallback cannot enforce a cosine floor. A successful empty result means no eligible hit passed the filters. Check `truncated` separately for budget cuts. Without the option, hybrid keyword hits remain independent of the vector threshold.

## Trace push

`instrumentTool` wraps `memory_search` and `memory_save` with a metadata-only
trace producer. `memory_search` publishes `memory.completed` with span kind
`memory.recall`; `memory_save` publishes it with `memory.save`. Both the success
and error paths publish an event. Each invocation generates a fresh `opId`, and
`callId` is taken from the host `exec.callId` so ingest can align the memory span
with the host `tool.call` span. The outcome is `ok`, `zero` (recall returned no
hits), `not-captured` (a declined suggestion), or `error`; `scope`, `resultCount`, `durationMs`, `mode`, `fallback`, and
a stable `reasonCode` are added only when available. The envelope never carries
memory content, `preview`, `topHits`, the search query, or any memory body text.
The push is
`ctx.get?.('workflowTrace')?.ingest(event)` inside `try`/`catch`: a missing or
failing trace service is silent and never affects the tool result. See
[trace contract §5/§7](../trace-contract.md).

## Review expiry and conflicts

Open **Memory → Compare conflicts** on the owner status page. Each read returns at most ten groups with up to ten member previews per group. **Show more groups** requests the next page. **More members** loads the next ten IDs in one group. **Open record** clears filters and loads one active record on demand if it is outside the inventory sample. A refresh returns to the first page. The standalone HTML dashboard shows the first previews only.

Pages are independent read transactions. Concurrent changes can move offsets. Refresh if group counts change or a member disappears. Review current ownership before acting.

The comparison is read-only. It sends no mutation requests. Use the existing authorized tools for changes and refresh to check the result. The dashboard reports both multiple active versions of one lineage and independent lineages using the same key in one scope. A project override of a global key is allowed. Status reads never change records. Existing conflicts require review.

| Situation | Result and next action |
| --- | --- |
| Expired or archived row with no active competitor | Restore explicitly. Supply `ttlDays` for a new expiry or omit it for permanent retention. |
| Active successor in the same lineage | Inspect `conflict.current` and `conflict.requested`. Use `rollback: true` only to replace the other active versions in that lineage. |
| Another lineage owns the key | Restore returns `restored: false` and `conflict.reason: "key_in_use"`, even with rollback. Keep the current record or explicitly archive it after review, then retry the restore. |
| A proposed replacement names an unrelated predecessor while its key is occupied | Save returns a conflict before changing the predecessor. Review the active key owner before selecting a replacement. |

For example, an expired project directive for `build.tool` can be followed by a fresh value with a separate lineage. Restoring the old ID cannot silently replace the fresh value. Both the preflight and transactional save check key ownership. Restore checks it under the write lock. These checks require no migration.

## Review usage and retention

Open a record in the Desktop owner drawer. **Times retrieved** counts successful searches that returned this ID, including results outside the first three previews. Repeated copies in one result count once. A pin shown in the prompt or a rule lookup does not establish use. **Confirm use of latest result** marks one adoption reported by the owner. A later retrieval replaces the pending confirmation. A second click, stale confirmation or inactive row cannot add a second use.

These counters cover the current plugin runtime and retain up to 4,096 recently retrieved IDs. Eviction, record changes and restarts can reset history. Missing history means unknown usage. Confirmations stay in process memory. They never modify SQLite content, run an embedding or change ranking.

**Review retention** filters the loaded sample. Active unpinned records qualify if they expire within 14 days, or if they have no expiry, have remained unchanged for at least 90 days and have no retained confirmation. These are review hints only. Check current relevance before using an authorized tool to change retention. Nothing is automatically expired, archived or deleted.

## Effective history audit

Dated writes validate the resulting lineage before commit. A handoff at the predecessor's start, an earlier end or an overlap aborts the transaction. Touching half-open boundaries are valid. Existing data is never repaired on read. Use this read-only query on a disposable database copy to locate damaged intervals without exposing content.

```sql
WITH history AS (
  SELECT i.id, i.memory_id, i.from_ts, i.to_ts,
    max(coalesce(i.to_ts, 'infinity')) OVER (
      PARTITION BY m.project_key, coalesce(m.lineage_id, m.id)
      ORDER BY i.from_ts, i.id ROWS BETWEEN UNBOUNDED PRECEDING AND 1 PRECEDING
    ) AS prior_end
  FROM dsh_memory_intervals i JOIN dsh_memories m ON m.id = i.memory_id
)
SELECT id, memory_id, from_ts, to_ts FROM history
WHERE to_ts <= from_ts OR prior_end > from_ts
ORDER BY id;
```

## Status and user interfaces

The client adds a sidebar status page and a conversation activity tab. The server combines read-only SQLite queries with process-local observations. Saved counts survive restarts. The last embedding observation and event history reset on unload. The activity cache tracks up to 200 sessions, 50 events per session and 200 events in the shared feed. The last search is retained separately for each tracked session. The top three hit references keep IDs and ranking metadata. Owner views resolve previews from current rows, so deleting or archiving a hit removes its old preview. Optional session metadata enriches the dashboard with titles and paths. [Client registration](../../dsh-memory/client.js) · [Activity collection](../../dsh-memory/index.js)

| Host route under `/memory-status/` | Current access and response |
| --- | --- |
| `locale/zh` | Requires authentication. Returns Chinese UI strings. |
| `snapshot` | Requires owner. Returns inventory, model checks and host origin. |
| `session` | Requires owner and a session ID. Returns saved count and recent activity. |
| `web` | Requires owner. Returns cross-project memory content, initial conflict previews and runtime activity as JSON. |
| `conflicts` | Owner GET. Use `?offset=10` for groups, `?anchor=1&reason=key&after=10` for more members or `?record=42` for a single active record. Use the first member ID as anchor and the last loaded ID as the cursor. |
| `confirm-use` | Owner POST. Supply `x-dsh-memory-id` and the latest single-use `x-dsh-memory-receipt` from the owner response. HTTP 409 requires a refresh. |
| `dashboard` | Requires owner. Returns the standalone HTML view of the cross-project data. |

The conversation tab reads `session` and `snapshot` concurrently. If either returns 401 or 403, the tab clears both panels immediately and aborts the other request. Retry starts two fresh reads. A transient failure such as 503 can preserve that panel's last successful data with a warning while the other panel updates. Changing conversations creates a fresh view and cancels outstanding reads.

The standalone page opens at the host origin in a new browser window. The JSON and HTML routes both require an authenticated owner. Each loads up to 2,000 records by default and accepts a limit between 1 and 10,000. The main panel filters loaded records by project, scope and state. Active, Archived and Expired are mutually exclusive at the snapshot time. An archive marker takes precedence over expiry, including records archived by supersession. The API keeps `inventory.archived` as the combined inactive count for older clients. It equals `archivedOnly + expired`. The search option `archived: true` still includes both categories. The conversation tab shows recent activity and recall evidence. [Route registration](../../dsh-memory/index.js)

## Compare retrieval channels

Run the [paired comparison](../../dsh-memory/eval/compare-recall.mjs) from the repository root. The default uses deterministic vectors. The optional second command contacts only the local Ollama service at `127.0.0.1:11434` with the bundled model name and dimensions. It uses synthetic data in a temporary SQLite database. It never loads profile records or pulls a model.

```sh
node dsh-memory/eval/compare-recall.mjs
node dsh-memory/eval/compare-recall.mjs --ollama
```

Each project contains all 16 records in one language before a separate session searches it. For each language pair, 16 queries run through keyword, semantic and hybrid search with the same expected IDs and a limit of five. Direction means query language to record language. The run uses 32 saves, 192 searches and 160 embedding calls. A fallback, truncated result, unexpected project hit or missing or changed model digest invalidates the local comparison.

Read `top1`, `hit5` and `mrr5` together. A miss contributes zero to reciprocal rank. The p95 is the nearest-rank duration of the full search call, excluding setup and saves. `hybridVsKeyword` counts queries gained or lost at rank five. `disagreements` lists cases where any channel missed rank one. Topic numbers are one-based positions in [recallTopics](../../dsh-memory/eval/eval-bilingual.mjs). A null rank means the expected record was absent from the first five.

These are diagnostic cases. Many pairs share English product names or error codes. The older regression suite compares different denominators for keyword and hybrid because its keyword metric also includes supersession. Keep its held-out thresholds separate from this full-corpus comparison.

### Local recall baseline

On 14 December 2026, Ollama served `qwen3-embedding:0.6b` with 1,024 dimensions. The digest matched at startup and in a separate check after the run. Digest `ac6da0dfba84a81fdbfbaf330198c33cd77c4cdfc53e8bc50eb581914a15621d`.

| Channel | Top 1 | Recall at 5 | MRR at 5 | Search p95 |
| --- | ---: | ---: | ---: | ---: |
| Keyword | 63/64 | 63/64 | 0.9844 | 16 ms |
| Semantic | 64/64 | 64/64 | 1.0000 | 2,453 ms |
| Hybrid | 64/64 | 64/64 | 1.0000 | 2,540 ms |

English queries against Chinese records accounted for the only keyword miss (15/16). The other three directions each scored 16/16 across all channels. Hybrid gained one hit and lost none. This run used the full synthetic topic list with 160 local embedding calls. The model and search paths were real. Queries were sequential, and other tests ran on this machine during part of the measurement. Treat latency as a local observation. Before changing defaults, repeat under controlled load with larger projects, ambiguous near matches, paraphrases without shared identifiers and queries with no relevant record.

### Hard queries and request latency

Run the [challenge](../../dsh-memory/eval/challenge-recall.mjs) with `node dsh-memory/eval/challenge-recall.mjs` for a deterministic smoke test or append `--ollama` for the local model. Each run creates eight synthetic project records. Query a separate session with four paraphrases, four near matches and four questions with no supported answer. Positive ranks are one-based with zero for a miss. Negative ranks are null. A candidate may be related but insufficient to answer the question.

The 14 December 2026 local run used the same model digest as the baseline above. It measured one keyword search followed by parallel semantic and hybrid searches for each query. The final row simulates using keyword results whenever any exist and running hybrid only on an empty result.

| Strategy | Top 1 | Hit at 5 | Empty on unsupported questions |
| --- | ---: | ---: | ---: |
| Keyword | 4/8 | 4/8 | 2/4 |
| Semantic | 8/8 | 8/8 | 0/4 |
| Hybrid | 6/8 | 8/8 | 0/4 |
| Keyword first, simulated | 6/8 | 6/8 | 0/4 |

The simulation would skip eight of twelve query embeddings but lose the correct records for cases 3 and 4. Both had incidental lexical matches that pushed the semantic winner to third in hybrid. Keep current defaults. Check evidence sufficiency before relying on a returned candidate. A nonempty result does not prove that a model would answer incorrectly.

| Measured interval | Median | p95 |
| --- | ---: | ---: |
| Keyword search | 15.9 ms | 23.9 ms |
| Parallel search pair | 2,308.2 ms | 2,747.2 ms |
| Shared embedding request | 2,296.2 ms | 2,740.3 ms |
| Pair time outside that request | 11.6 ms | 14.9 ms |

The 24 vector-backed searches issued 12 embedding requests, excluding eight saves. Request timing includes dispatch, local service work, transfer and JSON decoding. The residual is computed per pair before taking percentiles and includes scope resolution and retrieval. With twelve samples the nearest-rank p95 is the maximum. These numbers do not isolate model inference or establish a single-query speedup.

### Strict threshold comparison

Run `node dsh-memory/eval/challenge-recall.mjs --ollama --sweep` for the [hard queries](#hard-queries-and-request-latency). Omit `--ollama` for a synthetic smoke test. The parallel interval now covers eight searches per query, so compare ranking and coverage across modes rather than latency against the original pair.

| Setting | Top 1 | Hit at 5 | Empty on unsupported questions |
| --- | ---: | ---: | ---: |
| Default hybrid | 6/8 | 8/8 | 0/4 |
| Strict 0.3 | 8/8 | 8/8 | 0/4 |
| Strict 0.4 | 8/8 | 8/8 | 2/4 |
| Strict 0.5 | 7/8 | 7/8 | 2/4 |
| Strict 0.6 | 6/8 | 6/8 | 3/4 |
| Strict 0.7 | 4/8 | 4/8 | 3/4 |
| Strict 0.8 | 2/8 | 2/8 | 4/4 |

On 14 December 2026 the same local Qwen3 model and digest produced these results using 12 query embeddings. At 0.4 the unrelated questions returned no records. The questions about a backup encryption key and an inventory database still returned related records lacking those facts. Even a high cosine score cannot establish that a record answers a question. These twelve development cases informed the design. Evaluate new cases and other model revisions independently before choosing a deployment threshold. No default was changed.

### Independent attribute checks

Run `node dsh-memory/eval/fact-recall.mjs --ollama` for [six new bilingual subjects](../../dsh-memory/eval/fact-recall.mjs) in a temporary project. Omit the flag for a deterministic smoke test. Each subject has one stored attribute and one related question about an unstored attribute. For example, a check-in time cannot answer a question about checkout.

On 14 December 2026, the local Qwen3 model from the baseline above ranked the correct record first for 6/6 supported questions at the unchanged strict threshold of 0.4. It returned candidates on all 6 unsupported questions. Exact lookup returned the expected value on 6/6 stored keys and reported missing on all 6 absent keys with zero query embedding calls. Saves and strict comparisons still used embeddings.

The exact lookup received manually specified keys. This checks attribute isolation and does not evaluate automatic key selection or correctness of the stored information. These cases are independent of the previous threshold sweep but share the same authorship and small synthetic scale.

## Troubleshooting

- If Ollama is offline, try keyword mode or a direct rule lookup. For a model binding failure compare the configured model, digest or revision, and dimensions with the original binding. Back up before changing storage. An incompatible vector space requires a separate store or deliberate migration.
- For a tab returning HTTP 404, follow the [Desktop registration checks](../development.md#desktop-and-ui-acceptance). Empty activity is a valid response.
- If a rule is missing, check the effective scope, pin, project identity, recall control and context budget.

## Verification

Run `node .dsh/skills/dsh-plugin-dev/scripts/verify.mjs memory` from the repository root for the canonical plugin and whitespace checks. To run only the Node tests, use `node --test dsh-memory/test-memory-policy.mjs dsh-memory/test/*.test.js`. The suites exercise tool policy, migration and lineage, dashboard permissions, loaded-record filtering and trace publication.

`node dsh-memory/test-e2e.mjs` and `node dsh-memory/test/eval-zh.mjs` are service-dependent integration checks outside the isolated gate. Both use temporary SQLite data and require a running embedding service. The E2E script expects the bundled model on local Ollama at `127.0.0.1:11434`; the Chinese evaluation defaults to the same service and supports its documented environment overrides. Its startup probe exits with status 2 when the service or model is unavailable. Record these results separately from offline source tests.

## Workflow governance

The lead can use `workflow_checkpoint` to list current-project workflows without a slug and read a checkpoint before resuming work. Checkpoint operations are independent of embeddings. See the [resume procedure](workflow-governance.md#resume-a-task) for inputs, limits, and revalidation.
