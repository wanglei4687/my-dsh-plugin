# Platform portability and adapter design

**19 December 2026 · Design for review.** The [roadmap](../roadmap.md#platform-portability) owns admission and ordering. The first use case is a user requesting a bounded, project-scoped Memory search from another agent host. The existing DSH installation must continue working independently. No second host has been chosen or verified.

## Scope and architecture

Adding a model catalog or balance endpoint changes Model Provider. Adding an inference endpoint requires the Host's model registration and authorization. Supporting a different agent runtime also requires trusted identity, tool lifecycle and cancellation. A client that can call a search tool may still lack hooks for automatic recall, model binding or session recovery.

Keep domain decisions inside the existing plugin that owns them. An adapter translates host inputs, validates authority and converts outputs. Domain functions accept bounded data and explicit dependencies. Keep SDK objects, credential lookup and registration disposers in the adapter. Start with local modules in each independently installable bundle. Extract a shared package only after two consumers demonstrate the same contract and isolated packaging works. No central event bus, shared writer, mandatory sibling import or new daemon is required.

### Host and compute adapters

Keep the [compute interface](compute-engine-proposal.md#independent-compute-interface) behind each domain. A host adapter resolves caller authority and translates tool requests. It never selects a native library or exposes a generic compute tool. The domain can run with JS alone on every supported host. A compute adapter receives only a bounded snapshot after authorization. Keep platform capability checks separate from backend compatibility checks.

For PORT-00, record the JS control, snapshot fields and forbidden dependencies for each candidate operation. The first Memory search pilot must work without a compute package, worker or native compute addon. Existing SQLite and vector storage dependencies remain with Memory. Any later acceleration follows the [compute gates](../roadmap.md#compute-engine-delivery-order) independently.

### Baseline to verify in PORT-00

The following source observations seed the audit. Record a revision, relevant dirty files, installed version, actual exercise path, evidence and gaps for each operation. Distinguish public in-process Host APIs, out-of-process protocols and internal helpers. The [capability ledger](architecture.md#capability-evidence-ledger) includes historical observations. Recheck version-sensitive claims against the target.

| Area and source | Current dependency | Proposed boundary and missing-capability behavior |
| --- | --- | --- |
| [Memory](../../dsh-memory/index.js) · resolveProjectInfo, recallLimits, systemPrompt | Session cwd, Git common directory, prompt hooks, [SQLite and sqlite-vec](../../dsh-memory/storage-sqlite.js) | Resolve a trusted project before retrieval. Keep indexing, hybrid ranking and embedding identity with Memory. Without injection hooks expose explicit search only. |
| [Routing](../../dsh-model-routing/auxiliary.js) · resolvePool and [selection](../../dsh-model-routing/intelligent-routing.js) | Host authorization, endpoint metadata, token meter and native child binding | Pass authorized candidates to the policy. Missing authority yields no eligible dispatch. If binding is unavailable, label an authorized recommendation advisory only. |
| [Model Provider](../../dsh-model-provider/provider-http.js) · providerGet | Credential references and provider-specific HTTP shapes | Resolve secrets inside the host adapter. Anonymous catalog calls omit credentials. Missing protected credentials stop before HTTP. Unsupported balances remain unknown. |
| [Context](../../dsh-context/engine/catalog.js) · sessionScope and [runtime](../../dsh-context/index.js) | Session version, owned sequences, surface, replacement lineage and token meter | Keep the single [preview planner](../../dsh-context/planner.js). Expose only provably authorized reads. Disable original recovery without ownership and lineage. Preserve literal search where native indexing differs. |
| [Observability](../../dsh-observability/index.js) and [attempt identity](../../dsh-observability/model-attempt.js) | Durable events, transient streams, session projections, child and tool outcomes | Normalize only supported metadata at capture. Missing lifecycle evidence stays incomplete. A disabled collector must leave functional results unchanged. |
| [Airtable](../../dsh-airtable/index.js) · apply | MCP manager, account registry, result projection and prompt guidance | Preserve the configured namespace owner, downstream decisions and disposal. A second client supplies its own registration and authorization. |
| [Desktop example](../../dsh-context/client.js) | Conversation slots, locale and session selection | Keep owner-filtered view data separate from host rendering. Omit unsupported panels. Clear stale or denied data. |

## Identity and capabilities

A trusted host binding supplies the principal, workspace, profile and platform instance. Resolve the project through an owner-controlled mapping. Session operations also require a host-issued session identity and revision or an equivalent freshness check. Scope transient caches, cursors, references and execution event IDs to these identities. Never accept caller-provided paths, account labels or model-generated identifiers as proof of access.

- Preserve current DSH Git and directory keys and existing global-pin behavior. The new project-only search must reject unresolved scope without widening to global or another project.
- Treat matching paths on two machines as unrelated. Treat different clones as separate until an authorized owner binds them. Cross-platform sharing requires an explicit binding to the same authorized project and principal. A transport connection alone grants no project access.
- Revalidate scope after asynchronous work and before returning results. Revoke outstanding handles on binding changes. If a host cannot prove isolation, keep its data separate. Never merge existing stores by path or rewrite historical IDs during adapter installation.

Decide per operation and caller. Check authorization independently of capability discovery. A denial always wins.

| State | Required behavior |
| --- | --- |
| supported | Use the verified operation within its declared bounds and current authority. |
| unsupported | Omit the operation or use an already authorized equivalent with matching scope and semantics. |
| unknown | Withhold the operation until a supported contract is established. Return the coverage gap. |
| denied | Stop the operation. No alternate credentials, storage reads, broader query or rerouted dispatch. |

Cancellation, identity mismatch and a failing authoritative read are terminal for that invocation. Preserve the [verified DSH read behavior](implementation.md#ctx-query-01-installed-sdk-native-path-end-to-end--19-december-2026). A missing optional telemetry service must never become a prerequisite for search.

### External agent runtimes

The [Agent Provider plan](agent-provider-development-plan.md) applies the same portability boundaries to Codex, Kimi Code ACP and future runtimes. Execution remains behind the native provider/subprocess seams where they satisfy the requirement; a new independently installable plugin is conditional on AGENT-00 demonstrating a native gap.

- **PORT-01:** bind each run and external session to trusted principal, platform, project, workspace and parent Session identities. Use begin/disclose revalidation for dispatch, result and resume; capability and authorization remain independent.
- **PORT-02:** permit only explicitly authorized, bounded Memory retrieval under AGENT-06. No shared store or automatic write is part of runtime portability.
- **PORT-03:** keep agent/model policy pure and separate from native dispatch. AGENT-04A's `strictAgent` and existing `strictModel` are independent exact-or-null constraints; denial never reroutes.
- **PORT-04:** keep provider catalogs, billing and credential resolution in Model Provider. Native agent authentication and isolated runtime homes belong to the agent adapter, with no ambient credential fallback.
- **PORT-05:** pass only an authorized, bounded Context snapshot with freshness checks. An external runtime receives no general transcript or recovery capability.
- **PORT-06:** adapt external execution events only for a demonstrated mismatch, preserving native run identity, unknown usage/model/cost and no-double-counting rules.

Treat process execution location and model inference location as separate capabilities. A local CLI can send prompts to a remote model. Unsupported, unknown and denied operations retain the behavior above; denial wins and cannot trigger another runtime, model, credential or broader context transfer.

## First contract and acceptance

Start with an internal search operation. The adapter resolves trusted scope separately from the untrusted query. Pass a bounded query, result limit, optional scope-bound cursor and cancellation signal. Reuse existing Memory limits, filters and ranking. Return authorized hits within the existing disclosure policy, a continuation when supported and an explicit outcome. Distinguish an empty success from unavailable, cancelled, stale and denied results. Keep raw paths, credentials, prompts, vectors and private content out of diagnostics.

1. Establish parity through the existing DSH tool with a disposable project-only corpus and deterministic embeddings. Compare hit IDs, order, scope, limits, paging where supported and empty results. Keep the existing embedding profile, document identity and thresholds.
2. Run the same fixtures through the isolated domain boundary without Cordis. Assert no automatic save, pin, checkpoint, prompt injection, provider call or durable memory mutation. Exercise denial before retrieval and revocation while retrieval is pending.
3. When admitted, add one MCP search tool against a disposable isolated store. Verify server-derived identity, input schema, cancellation, result filtering, registration and removal. Reject unsupported identity configurations. No write tools or direct multi-process database sharing.
4. Repeat on one named, versioned second host. Record the actual client and transport, available capabilities and unsupported features. A mock or protocol-only pass leaves host acceptance open.

### Regression matrix

| Risk | Required observation |
| --- | --- |
| Scope collision | Two owners, two projects, identical paths and reused session IDs cannot cross-read. Explicit mappings work only for the authorized owner. |
| Missing or stale authority | Missing cwd or binding, forged project, foreign cursor, revoked membership, restart and late responses disclose no protected hits. |
| Context drift | Test forks, nested replacements, redaction, CJK and emoji, abort and model switches. No new transcript, compression writer or model call. |
| Routing drift | Disabled, unauthorized, local-only, strict mismatch and unavailable binding cannot dispatch. Keep selection, dispatch, execution and verdict separate. |
| Accounting drift | Replay duplicate, late, failed, aborted and incomplete attempts. Preserve [trace contracts](../trace-contract.md) and Session accounting. Keep unknowns, currency, reported versus estimated cost and input/cache/reasoning inclusion rules explicit. Avoid summing overlapping tokens or charges. |
| Packaging and rollback | Install the affected bundle without siblings. Disable or remove the adapter, verify disposal and repeat baseline DSH reads. Any schema migration requires its own backup, rollback and admission plan. |

Apply the relevant rows per package. Follow [verification](../development.md#choose-the-checks) and [fresh independent review](../development.md#delegate-and-review). Record source, isolated bundle, installed SDK, transport and second-host evidence separately in the [implementation register](implementation.md#detailed-evidence). Compare latency, memory and call counts on identical fixtures before claiming an improvement. Leave native compute, automatic writes, live profiles and production routing defaults unchanged.

## PORT-00 dependency audit · 19 December 2026

Read-only source and contract audit across the six bundles and the shared UI kit at the reviewed base `48f97911421b34c703e9ae36b1b49a9c8d262e51` (clean detached worktree). Three independent routed investigators covered Memory/Context, Routing/Provider/Airtable, and Observability/UI with disjoint source responsibilities, plus a fresh independent architecture review. No production code, configuration, credential, live profile, Desktop process, storage migration, native addon, new service or second-host support claim was introduced. Findings classify each operation by the [extension surfaces](../development.md#establish-the-runtime-and-source-baseline): public in-process Host contracts (`ctx.*`), out-of-process SDK protocols, and internal implementation helpers.

### Dependency inventory

Class: **domain** (platform-independent pure logic) · **host** (Cordis `ctx.*`/client-slot contract) · **storage** (plugin-owned SQLite/sqlite-vec) · **runtime** (Node/Electron/native specifics) · **compute-candidate** (separable bounded operation) · **unavailable** (blocked/missing contract). Coverage names existing test source, not a rerun (read-only audit).

| Capability | Source (symbol) | Class | Current dependency | Proposed boundary | Coverage / gap |
| --- | --- | --- | --- | --- | --- |
| Memory project identity | `dsh-memory/index.js:resolveProjectInfo:482-509` | runtime | session cwd + `git rev-parse --git-common-dir --show-toplevel` | host adapter supplies trusted principal→project binding; paths are not authority | `test-memory-policy.mjs:2451-2918`; transient-Git failure can silently rekey to a directory; no owner-mapping evidence |
| Memory durable store | `dsh-memory/storage-sqlite.js:openStore:148-240,createSearch:34-92` | storage | private SQLite v5, FTS5 + triggers, vector BLOBs, WAL, checkpoints | Memory-owned repository/storage adapter; never a shared transcript | `test-memory-policy.mjs:14-197`; sqlite-vec loads even for keyword-only, so extension failure blocks open; migration/cutover unproven |
| Memory search + recall budget | `dsh-memory/index.js:memory_search.execute:1720-1837,recallLimits:511-537` | host | project/global scope, limit 1–20, optional Context `recallWindow`/`recallBudget`/meter | explicit project-search operation with trusted scope, bounded query/limit and cancellation | `test-memory-policy.mjs:1463-1607`; no late-revocation or cross-host denial/cursor evidence |
| Memory hybrid merge | `dsh-memory/storage-sqlite.js:createSearch:93-112` | compute-candidate | pure JS RRF `1/(61+i)` merge, strict best-vector 0.03 cutoff | bounded `{id,scope,score,channelRank}` snapshot → ranked IDs; join content locally | `test-memory-policy.mjs:2243-2432`, `test/async-search.test.mjs:165-253`; SQL candidate production still storage-coupled; no offload parity evidence |
| Memory embeddings | `dsh-memory/index.js:embedText:429-462`; `embedding-profiles.js` | compute-candidate | Ollama/OpenAI HTTP, prefixed text, revision/dimension binding | explicit bounded embedding op; endpoint/key/revision stay adapter-local | `test-memory-policy.mjs:2920-2975`, eval benchmark tests; remote egress of content/query text requires owner policy |
| Memory prompt injection | `dsh-memory/index.js:apply:2441-2479` | host | required `systemPrompt.section`, optional `.context` + `system-prompt/assemble` | optional prompt capability; without injection expose explicit search only | `test-memory-policy.mjs:1373-1774`; no `agent.inject()`; model delivery/use open |
| Context measurement | `dsh-context/index.js:measure:183-196`,`agent/pre-step:226-289` | host | required `ctx.tokenMeter` + `ctx.llm.resolveModelInfo` | host measurement adapter returns a normalized estimate | `test/context.test.js:44-110`; absent meter/LLM prevents normal mounting |
| Context single planner | `dsh-context/planner.js:plan:51-75` | host | host `eventAt`/`isOwnSeq`/`surface`, `toolResultPruner`, meter | bounded authorized event snapshot in; publication/writing stays Host-owned | `test/planner.test.js:70-311`; bounded but not host-independent today |
| Context native exact/surface reads | `dsh-context/engine/catalog.js:readEventExact:534-558,readSurfaceRecoverableIds:565-612` | host | optional `ctx.sessionQuery.readEvent`/`readSurface`; ownership checked before I/O | minimal exact-read/surface adapter; native sessionId is a selector, not authority | `test/engine-search.test.js:863-1097`, `session-query-e2e-sdk.mjs`, `session-query-parity-sdk.mjs`; whole-log materialization; `readSurface` has no signal |
| Context literal search/recovery | `dsh-context/engine/search.js:search:236-452` | host | custom bounded `eventAt`/`isOwnSeq` traversal; native FTS not semantics-equivalent | keep scoped literal search local; exporting the transcript creates egress | `test/engine-search.test.js:326-861`; stale/foreign/redacted fail closed |
| Context scoring/excerpts | `dsh-context/engine/search.js:scoreText:40-66,boundedExcerpt:78-103` | compute-candidate | pure bounded JS literal scoring | optional bounded text→match/excerpt op, local by default | `test/engine-search.test.js:287-324`; no demonstrated offload need |
| Context scope + lineage | `dsh-context/engine/catalog.js:sessionScope:55-107,validateReplacement:164-257` | host | full id/version/cwd/origin/parent scope, replacement markers, conflict denial | adapter supplies authorized session/events; checks stay in Context | `test/engine-search.test.js:287-861`; nonempty cwd mandatory, cwd-less recovery denied |
| Context selective writer | `dsh-context/index.js:52-54,260-275` | unavailable | no scoped pre-commit/writer contract | do not add a writer until ownership/plan/cancellation/replay contracts exist | `test/context.test.js:138-162`; HS-01/02/03 blockers remain |
| Routing configured policy | `dsh-model-routing/cordis.patch.yml`; `policy.js:validateConfig:143-229` | domain | YAML routes, aliases, task/edit bindings, tiers, capability priors, prices | validated plain `RoutePolicy` DTO; YAML/Cordis loading in an adapter | `test/shipped-config.test.js`; installed effective composition unverified |
| Routing runtime metadata | `dsh-model-routing/auxiliary.js:resolvePool:8-39`; `intelligent-routing.js` | host | `ctx.llm.resolveModelInfo` window/effort/modality/capability | async `ModelMetadataPort` returning an immutable snapshot | `test/routing.test.js`, `test/intelligent-routing.test.js`; real adapters lack acceptance |
| Routing authorization + disabled | `dsh-model-routing/index.js:apply:507-518` | host | configured ∩ `subagentModelSelection.allowedRoutes()`; disabled rejected first | `RouteAuthorityPort` + deny-first pure intersection | `test/multi-model.test.js`, `test/routing.test.js`; second-host/denied-dispatch unverified |
| Routing locality + inheritance | `dsh-model-routing/index.js:delegationContext:35-57` | host+storage | persisted recommendation marker + matching parent; `local:true` routes only | `DelegationIdentityPort` + saved locality snapshot | `test/routing.test.js`; restart/nested-child evidence absent; fails closed local |
| Routing eligibility | `dsh-model-routing/auxiliary.js:resolvePool:8-39` | host | enabled/auth/local/context-window/budget/tools/images/effort | pure eligibility predicate over bounded snapshots | `test/explicit-model-routing.test.js`, `test/multi-model.test.js`; real effort/image/cancellation unverified |
| Routing scoring/bindings/strict | `dsh-model-routing/intelligent-routing.js:scorePool/selectV2:185-328`; `policy.js:pickRoute:364-387` | domain (+ compute for Jev) | tier/quality/rework/cooldown/budget; strict exact-or-null; preferred soft | pure selector over `{candidates,request,profile,facts,settings,now}` | `test/intelligent-routing.test.js`, `test/explicit-model-routing.test.js`; no output-quality or live Jev/semantic acceptance |
| Routing selector vs dispatch | `dsh-model-routing/index.js:apply:457-766` | host+storage; child binding unavailable off-host | native tool returns advisory pair + IDs; bundle never creates/binds a child | `SelectorAdapter` → pure policy + `RecommendationStore`; Host-owned `ChildDispatcher` | `test/explicit-model-routing.test.js`, `test/multi-model.test.js`; no second-host binding contract |
| Routing evidence lifecycle | `dsh-model-routing/index.js:apply:244-264`; `routing-store.js:63-189` | host+storage | descriptor + assistant `message.source` + owner verdict | native event/web adapters → owned evidence store + pure projections | `test/routing-store.test.js`, `test/routing.test.js`; no real child/Desktop verdict |
| Routing SQLite + replay | `dsh-model-routing/routing-store.js:openRoutingStore:369-470`; `replay.js` | storage+runtime | `node:sqlite` WAL, filesystem, legacy import | `RoutingStore`/`ReplayReader` ports; versioned DTOs independent of Cordis | `test/routing-store.test.js`, `test/reliability-r3.test.js`; no non-Node storage or live migration/backup |
| Provider credential abstraction | `dsh-model-provider/provider-http.js:providerGet:5-13` | host | per-invocation `credentialRef` + `resolveCredentialRef` (`@deepseek-ai/dsh-credentials`) | `CredentialResolverPort`; secrets never enter DTOs/URLs/logs/store | `index.test.js`; native credential-store resolution unverified; missing protected secret throws before fetch |
| Provider HTTP contracts | `dsh-model-provider/provider-http.js:providerGet:5-53` | runtime (+ domain DTO mapping) | fixed official HTTPS GETs, 30 s timeout, cancellation, no redirects, whitelisted fields | injectable `HttpTransport` + pure provider parsers/projections | `index.test.js`; live schemas, timeout/429/invalid-JSON, Kimi `data_not_ready` incomplete |
| Provider tool lifecycle | `dsh-model-provider/index.js:apply:14-23`; `tools.js:441-457` | host | `ctx.tools.register` installs 12 read-only tools via effects/disposers | registry adapter around pure tool definitions | `index.test.js`; disposer invocation and live registry unverified |
| Airtable MCP registration | `dsh-airtable/index.js:apply:72-200` | host | one `airtable` MCP owner, PAT/OAuth credentials, `mcpAccounts`, `ctx.effect` disposal | `McpManagerPort` + optional `McpAccountsPort` + prompt adapter | `index.test.js`; live PAT/OAuth, namespace coexistence, prompt-state, disposal unverified |
| Airtable result projection | `dsh-airtable/index.js:projectAirtableStructuredResult:93-121` | host (+ domain core) | `tools/post-execute`, downstream `next`, narrow structured-result patch | pure presentation-decision function after downstream acceptance | `index.test.js`; no installed version-matrix acceptance |
| Observability capture lifecycle | `dsh-observability/index.js:apply:166-250` | host | global `ctx.on` listeners, `sessions`, writer close via `ctx.effect` | DSH event adapter → bounded DTOs; explicit teardown | `test/observability.test.js:104-171`; actual listener removal/post-dispose emission not proven |
| Observability attempt identity/settlement | `dsh-observability/model-attempt.js:22-74`; `capture-trace.js:667-745` | domain | pure precedence + identity (profile+sessionId+version+owned seq) | reuse unchanged; turn/step are presentation, not identity | `test/observability.test.js:1138-1453`, `test/trace.test.js`; historical matched-Desktop reconciliation open |
| Observability usage/cost policy | `dsh-observability/capture.js:usageOf:79-150,chargeOf:111-127`; `database.js:estimate` | domain | normalized usage DTO; explicit charge + dated prices; currency/source buckets | shared usage/cost DTO; exact-money representation if billing reconciliation admitted | `test/observability.test.js:173-425`, `test/execution.test.js:204-330`; reasoning not in derived total/price; cross-view reconciliation missing |
| Observability trace wire validation | `dsh-observability/capture-trace.js:validateTraceEvent:121-283` | runtime | schema v1/v2 allowlists, recursive denylist, `Buffer.byteLength`, `os.homedir` | pure validator with injected UTF-8 sizer/home root | `test/trace.test.js:293-332`, `test/trace-regression.test.js:162-241`; live producer/privacy-canary matrix open |
| Observability trace correlation + ingest | `dsh-observability/capture-trace.js:createTraceCapture:316-924,ingest:926-1059` | host / compute-candidate | native turn/tool/model events, `{agent,frame}` streams, subagent start/end; 64-entry pending buffer | host lifecycle adapter + pure correlation resolver over bounded snapshot | `test/trace.test.js`, `test/trace-p1/p2.test.js`; acceptance is not durability; producer non-interference needs cross-plugin evidence |
| Observability storage + worker | `dsh-observability/database.js:openDatabase:30-435`; `writer.js`; `writer-worker.js` | storage | plugin-owned `node:sqlite` WAL (user-version 3), worker thread, queues | storage port owned by Observability; Node worker/SQLite adapter replaceable | `test/observability.test.js`, `test/trace-p2.test.js`; crash/backup/rollback and non-Node storage open |
| Shared UI kit + slots/locale | `scripts/ui/shared-ui-kit.js:8-405`; `dsh-*/client.js` | host | React `h`/hooks, `ResizeObserver`, `--dsw-alias-*` tokens, `ctx.slots.inject/register`, `locale/change` | host-neutral presentational kit; thin per-host registration adapters; omit unsupported slots | `scripts/ui/shared-ui-kit.test.js:163-599`, `test/client.test.js`; real theme/layout/Desktop and cross-tab denial parity open |
| Raw capture/export | `dsh-observability/index.js:traceSettings:33-64`; `capture-trace.js:DENY:66-71` | unavailable | export rejected unless false; no raw prompt/response/argument wire path | keep unavailable; separate versioned privacy contract before any proposal | `test/trace.test.js:293-332`; no supported fallback except rejection |

### Interface independence assessment

The six bundles already separate their **domain policy** from their **Host integration** more than a naive reading suggests, but extraction remains uneven:

- **Strongest domain cores.** `dsh-model-routing/policy.js` (validation/alias/edit-scope/tier), `intelligent-routing.js` (`providerProfile`, `classify`, `rank`, `selectV2`), `feedback.js` (decay/Wilson/readiness), `dsh-observability/model-attempt.js` (settlement precedence), `dsh-observability/capture.js` usage/charge reducers, `dsh-memory/index.js` normalization/rendering helpers, and `dsh-context/engine/search.js` `scoreText`/`boundedExcerpt` are pure over plain values. They are immediately reusable across hosts once clock/meter/estimator inputs are injected.
- **Host seam is the registration boundary.** Every bundle injects tools, prompt sections, agent/subagent/session/event hooks, web routes, slots and locale through Cordis `ctx.*`; these belong in a per-host adapter. The domain services receive bounded, already-authorized inputs, never a Cordis object.
- **Storage stays plugin-private.** Memory (SQLite v5 + FTS5 + sqlite-vec + checkpoints), Routing (`routing.sqlite3`), and Observability (WAL user-version 3 + worker) each own their schema and migration lifecycle. Context owns only ephemeral derived metadata. No shared database or generic storage service is justified.
- **Runtime specifics are thin but real.** `node:sqlite`, the sqlite-vec addon, `node:crypto`, `child_process` (`git`), `fetch`, `AbortSignal`, `Buffer`, `os.homedir`, and the Observability worker thread are the concrete Node/Electron dependencies. Each is a replaceable adapter, not domain logic.
- **Three surfaces, three statuses.** Public in-process Host contracts (`ctx.tools`, `ctx.sessionQuery`, `ctx.tokenMeter`, `ctx.systemPrompt`, `ctx.subagents`, `ctx.subagentModelSelection`, `ctx.sessions`, `ctx.llm`, `ctx.slots`, `ctx.locale`, `ctx.mcpManager`, `ctx.credentials`, `ctx.provide`, `ctx.on`) are the supported surface. Out-of-process SDK protocol methods do not automatically expose these services, so parity must be proven per operation. Internal helpers (planner's host-event traversal, Context's catalog cursors, Observability's capture internals) are design evidence only, not extension contracts.

### Proposed adapter boundaries

For each domain, the host adapter owns registration, credentials, event translation, lifecycle and disposal; the domain service owns policy and storage; the operation contract defines bounded inputs/outputs. Named ports are proposals to be admitted per package, not implementation.

| Domain | Host adapter responsibilities | Domain service responsibilities | Proposed ports / contracts |
| --- | --- | --- | --- |
| Memory | trusted scope resolution (Git/dir/principal), prompt sections, tools, agent hooks, web routes, embedding endpoint/key resolution, lifecycle | search/rank/store, pins, checkpoints, scope policy, embedding identity | `ProjectResolverPort`, `StoragePort` (SQLite/sqlite-vec), optional `EmbeddingPort`, optional `PromptPort` |
| Context | tokenMeter + modelInfo measurement, sessionQuery read/surface calls, agent hooks, tools, status route, cancellation | single planner, literal search, scope/lineage/recovery policy, derived metadata | `MeasurementPort`, `ExactReadPort` (readEvent/readSurface), `PrunerPort`; writer stays unavailable |
| Routing | allowedRoutes intersection, metadata resolution, marker/locality lookup, credentials, event/web adapters, prompt | eligibility, scoring, strict/preferred, replay/feedback math, evidence store | `RouteAuthorityPort`, `ModelMetadataPort`, `DelegationIdentityPort`, `RecommendationStore`, `ChildDispatcher` (Host-owned) |
| Model Provider | credential resolution, tool registry, HTTP transport | provider request/response DTO mapping, redaction/whitelists | `CredentialResolverPort`, `HttpTransport`, pure provider parsers |
| Airtable | MCP manager/accounts registration, post-execute hook, prompt section, disposal | namespace-owner decision, structured-result projection | `McpManagerPort`, `McpAccountsPort` |
| Observability | native event/stream/subagent/tool hooks, owner web routes, worker, optional sibling services | capture, attempt identity/settlement, usage/cost policy, trace validation, projections | `EventSourcePort`, `StoragePort`, `TraceIngestPort`, `ViewDataPort` |
| Shared UI | slot/locale/theme registration per host, rendering host | presentational kit, denial/refresh policy, bilingual strings | per-host `RendererPort`; keep the four embedded copies synchronized |

### Platform capability and authorization matrix

Authorization is checked independently of capability discovery; a denial always wins. Missing authority produces an empty/denied result before scoring, retrieval or dispatch — never a neutral-score fallback or a widened scope.

| Capability | Authorization requirement | Supported | Missing / denied fallback |
| --- | --- | --- | --- |
| Memory project search | trusted principal→project binding; scope revalidated after await | source: yes | unresolved scope → deny without widening to global/other project; no alternate store read |
| Memory automatic prompt injection | `systemPrompt` + configured enable | host-only | without injection expose explicit search only |
| Memory embeddings | configured endpoint/key/profile | source: yes (opt-in) | missing endpoint → keyword fallback only for automatic hybrid; explicit/semantic/strict throw; text egress needs owner policy |
| Context estimate/measure | `ctx.tokenMeter` + `ctx.llm` | host-only | absent → no estimate; decision path intact |
| Context exact read/recovery | ownership + lineage + sessionQuery | host-only | absent service → legacy fallback; present service error/abort/mismatch → fail closed |
| Context selective write | unavailable pre-commit/plan contracts | unavailable | `mutation:none`; no writer |
| Routing selection | configured routes ∩ host allowlist ∩ locality | source: yes | denial/disabling → null route; stop dispatch; strict is exact-or-null |
| Routing child dispatch | Host `subagentModelSelection`/native child | host-only | unavailable off-host → advisory recommendation only, labeled not-executed |
| Provider catalog | none (anonymous public) | source: yes | protected reads need credentials; missing secret stops before HTTP |
| Provider balance/billing | per-provider management/API/admin credential | host-only | missing secret → before-fetch error; unsupported balance → unknown |
| Airtable MCP | configured MCP owner + PAT/OAuth | host-only | existing configured owner → do not claim; waiting credentials → guidance only |
| Observability capture | native event services; optional | host-only | missing telemetry → incomplete/unknown; must never change functional results |
| Observability trace ingest | owner + trace identity match | host-only | foreign claim → `trace-session-mismatch`; unmatched → bounded orphan coverage |
| Observability owner reads | owner principal + GET | host-only | non-owner 403; writer failure 503; missing sibling → null/empty |
| Raw export / raw capture | unavailable by design | unavailable | rejected; separate versioned privacy contract required |

### Compute independence assessment

The [compute architecture](compute-engine-proposal.md#independent-compute-interface) already satisfies the PORT-00 independence requirements. This audit confirms the boundary without introducing a backend:

- **Independent platform adapters and domain services.** Host adapter (trusted scope, lifecycle) and compute adapter (optional backend) are two independent choices; the domain service owns authorization, snapshot construction, result validation and publication. A new host runs the default JS path with no compute SDK.
- **Versioned operation contracts.** Each admitted operation declares an algorithm revision; unsupported revisions are rejected before payloads are sent.
- **Optional compute adapters and JS default.** JS is the reference implementation; native/worker/remote execution is opt-in, shadow-first and never authoritative by itself.
- **Future Rust packaging.** The Rust core stays Node/DSH-independent (CMP-02), with a TypeScript adapter and isolated `packages/compute-sdk/` (CMP-03); no sibling plugin or shared service is mandatory.
- **Bounded authorized snapshots.** The kernel computes solely from the authorized snapshot: no Host SDK, domain store, filesystem lookup, network, model invocation, live-session callback, credentials, database handles, raw session history or live domain state.
- **Backend selection independent of platform selection.** Platform capability checks are separate from backend compatibility checks; a backend swap cannot reset the deadline or trigger a second attempt after denial/cancellation/timeout.

**Candidate operations** (design boundaries, not delivered capability): Memory hybrid merge/ranking (bounded `{id,scope,score,channelRank}` snapshot → ordered IDs), Memory embedding/distance (requires explicit egress authorization), Context `scoreText`/`boundedExcerpt`, Routing V2 scoring over the persisted replay snapshot (Jev/`refine` remain non-pure), Observability bounded aggregation/trace reconstruction. SQL candidate production, scope checks, raw content, paths, stored vectors and credentials stay local in every candidate. **PORT-00 gate outcome:** candidate call sites and forbidden dependencies are identified; no prototype or new dependency is introduced.

### Memory read-only pilot scope

The first host-free contract is the explicit project-scoped Memory search, matching [the first contract](#first-contract-and-acceptance). PORT-02 and PORT-02-FIX delivered this pilot at source scope, not on a second host:

- **Input (trusted, host-resolved):** principal + project binding (never a caller path), bounded query, result limit 1–20, optional scope-bound cursor, cancellation signal.
- **Operation:** resolve scope → query store (keyword/hybrid/semantic with existing limits, filters, ranking and embedding identity) → merge/rank → return authorized hits within the disclosure policy.
- **Output:** hit IDs + bounded previews + scope resolution + explicit outcome, distinguishing empty success from unavailable/cancelled/stale/denied.
- **Forbidden in the kernel path:** raw paths, credentials, prompts, stored vectors, private content, live session history, database handles.
- **Fallback:** no compute package, worker or native addon required; synchronous SQLite/sqlite-vec search is authoritative. Keyword-only must not require sqlite-vec (open gap).
- **Acceptance:** DSH tool parity on a disposable project corpus with deterministic embeddings; a Cordis-free host-free fixture asserting zero save/pin/checkpoint/prompt/provider call/durable mutation; denial before retrieval and revocation while pending.

### Parallel development and conflict matrix

The Phase 3 snapshot below distinguishes integrated delivery from implementation authority. The [roadmap](../roadmap.md#platform-portability) owns current status. Shared contracts and documentation require serialized integration.

| Package | Priority/status | Hard deps | Conflicts with | Recommended worktree | Integration order |
| --- | --- | --- | --- | --- | --- |
| PORT-01 identity/scope spec | P0 delivered | PORT-00 (delivered) | Shared contract frozen | `PORT-01` | Integrated foundation |
| PORT-02 Memory search separation | P0 delivered, including PORT-02-FIX | PORT-01 | PORT-07 uses the delivered search boundary | `PORT-02` | Integrated |
| PORT-03 Routing policy separation | P1 delivered | PORT-01 | None in Phase 3 | `PORT-03` | Integrated |
| PORT-04 Provider HTTP/credential isolation | [P1 delivered](implementation.md#phase-3-delivery-and-verification) | PLAN-SYNC-05, PORT-01, ACC-CONN-01 isolated | CG-ART-00 closing recheck completed | `PORT-04` | Integrated |
| PORT-05 session reads + measurement | [P2 delivered](implementation.md#phase-3-delivery-and-verification) | PLAN-SYNC-05, PORT-01, CTX-QUERY-01, CTX-PLAN-01 | None in Phase 3 | `PORT-05` | Integrated |
| PORT-06 differing-event adaptation | P2 conditional | PORT-01 + demonstrated event mismatch | **OBS-MODEL-01** (both own `dsh-observability/capture.js`) | `PORT-06` | 3 (after OBS-MODEL-01) |
| PORT-07 MCP search tool | P2 conditional | PORT-02 + trusted MCP client identity | PORT-02 (sequential dependency + shared files) | `PORT-07` | 2b (after 02) |
| PORT-08 second-host run | P2 conditional | PORT-07 + named target host/version | none (evidence only) | `PORT-08` | 4 (after 07) |
| PORT-09 UI view separation | P3 conditional | PORT-08 + supported UI surface | any `dsh-*/client.js` + `scripts/ui/shared-ui-kit.js` work | `PORT-09` | 5 (after 08) |

**Assessed groupings:**

- **Phase 3:** PORT-04, PORT-05, MEM-ANSWER-01 and CG-ART-00 used disjoint write scopes after admission. CG-ART-00 audited independently, then checked affected Provider facts against integrated PORT-04 before closing.
- **Unchanged gates:** PORT-06 needs a demonstrated event mismatch even though OBS-MODEL-01 is delivered. PORT-07 still requires trusted MCP client identity. OBS-PREVENT-01 still needs OBS-TOOL-01's external `compress` acceptance.
- **Serialized integration files:** `docs/plugins/platform-portability.md` (identity/scope + per-package contracts), `docs/plugins/implementation.md` (evidence entries), `docs/roadmap.md` (status), `scripts/ui/shared-ui-kit.js` and the four embedded `client.js` copies (PORT-09 + any UI slice). No proposed package is silently promoted.

### Proposed next-stage implementation file ownership

Exclusive ownership is per-package for the duration of the item. The [Phase 3 contracts](../roadmap.md#phase-3-package-contracts) record the completed batch's boundaries; later rows are proposed scopes only.

| Package | Exclusive files | Shared/contract files (serialized) |
| --- | --- | --- |
| PORT-01 | new identity/scope contract doc + pure scope predicate + tests | `docs/plugins/platform-portability.md` |
| PORT-02 | `dsh-memory/` search module, host-free fixture, tests | `docs/plugins/platform-portability.md` |
| PORT-03 | [Delivered policy, adapter and tests](implementation.md#port-03-routing-policy-separation) | Frozen identity contract (read-only) |
| PORT-04 | [Bounded Provider files and tests](../roadmap.md#port-04--provider-interface-independence) | Frozen identity contract (read-only) |
| PORT-05 | [Bounded Context files and tests](../roadmap.md#port-05--context-interface-independence) | Frozen identity contract (read-only) |
| PORT-06 | `dsh-observability/capture.js`, `capture-trace.js`, `model-attempt.js`, tests | identity contract |
| PORT-07 | `dsh-memory/` MCP registration + disposable fixture, tests | identity contract + PORT-02 files |
| PORT-08 | adapter + evidence under a named target host/version | identity contract + PORT-07 files |
| PORT-09 | `dsh-*/client.js` + `scripts/ui/shared-ui-kit.js` | identity contract + shared kit |

### Acceptance and rollback requirements

- **Acceptance gate for any admitted portability package:** frozen identity/scope contract; parity on identical disposable fixtures with no live provider calls or persistent writes; denial before dispatch and revocation before disclosure as applicable; existing regressions and `plan` green; fresh independent review with no P0/P1. PORT-04 uses mocked HTTP; PORT-05 adds no model calls.
- **Rollback strategy:** optional producers and new read paths roll back first. Disable/remove the adapter, verify disposal (tools, listeners, slots, routes, worker, MCP owner), and rerun the baseline DSH reads. Any schema migration requires its own backup, upgrade/reopen, rollback and admission plan; disabling a plugin cannot undo committed Host compaction or provider calls. Backend selection and platform selection stay independently reversible.
- **Out of scope / blocked:** Rust core, native bindings, new services, storage migrations, production compute adapters, automatic writes, live profiles/Desktop processes, private provider data, publishing, and any second-host support claim. These remain gated by their named evidence.

## PORT-02 delivery note · 19 December 2026

The DSH adapter sends explicit project recall to the [Memory search service](../../dsh-memory/search-service.mjs). Each plugin instance owns a local, single-owner store binding. Its ephemeral instance ID expires on reload. The session guard checks the session object, ID, header version, working directory and cancellation across asynchronous work. Git must supply canonical repository paths or explicitly report a non-repository directory. A failed lookup stops the project request.

The service pins the store principal and project origin. It derives the retrieval key from the authorized ticket and enforces the 1–20 limit. After retrieval, including on failure, it checks refreshed authorization before returning rows or sanitized diagnostics. The adapter checks the remaining Context allowance again for automatic searches. Ranking, embedding identity and storage remain local to Memory. The [parity fixture](../../dsh-memory/test/project-search.test.js) compares DSH and host-free results on disposable SQLite data for keyword, semantic and hybrid search.

**Keyword-only dependency.** The [service tests](../../dsh-memory/test/search-service.test.mjs) verify that the store registers sqlite-vec and that a simulated extension load failure prevents opening even a keyword-only store. Removing this dependency requires a separate storage change.

**Rollback.** Restore the previous Memory package and reload the plugin. The search service requires no schema migration. Repeat the baseline project and global reads on a disposable fixture.
