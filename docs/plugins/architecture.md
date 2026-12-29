# Component architecture and collaboration

The current component boundaries and contracts describe the checkout on **29 December 2026** against the [DSH 0.4.0-rc.1 verification baseline](implementation.md#current-baseline). The capability evidence ledger below retains its separate **15 December 2026 · installed runtime and local reference: DSH 0.3.0-rc.2** observation date.

DSH owns the durable session log, model requests, tools, child execution, stock compaction, and Desktop composition. The eight local plugins remain independently usable. Memory owns durable knowledge and checkpoints; Context owns session estimates and scoped recovery; Routing owns recommendations and feedback; Observability owns metadata projections; Agent Provider composes the official native Codex and Kimi ACP adapters and their Host-owned subagent tools; Agent Graph owns opt-in stateful task orchestration; Model Provider and Airtable own their connector registrations. No mandatory sibling or second transcript is introduced; each stateful plugin retains its own database.

The [roadmap](../roadmap.md) schedules only supported work. The [future-capability register](future-capabilities.md) records unavailable custom-write contracts. The [implementation register](implementation.md#current-baseline) separates source, package, installed SDK, and live Desktop evidence.

## Current system context

The current system contains eight independently installable server-side plugins. Solid arrows are authoritative requests or data flow; dashed arrows are optional metadata or advisory reads. Agent Graph, external agents in Agent Provider and Routing, and Observability external execution capture are shipped but default-disabled. Prompt optimization, Cost Ledger, Artifact Reuse, Compute, and custom compression writers remain outside this current-system diagram.

```mermaid
flowchart TB
  Actor[Lead agent and owner]

  subgraph Host[DSH Host]
    Prompt[Native prompt assembly]
    Tools[Native tool registry]
    Runtime[Session and child runtime]
    Meter[Token meter and session query]
    HTTP[Owner HTTP routes]
  end

  Memory[Memory policy and tools]
  Context[Context estimates and recovery]
  Routing[Routing recommendations and feedback]
  Observability[Observability projections and advice]
  AgentProvider[Agent Provider adapters and services]
  AgentGraph[Agent Graph scheduler and state]
  Provider[Model Provider read-only tools]
  Airtable[Airtable MCP registration]

  MemoryDB[(Memory SQLite)]
  RoutingDB[(Routing SQLite)]
  ObservabilityDB[(Observability SQLite)]
  AgentGraphDB[(Agent Graph SQLite)]

  Actor --> Tools
  Actor -->|Explicit Graph mode| AgentGraph
  AgentGraph -->|Node requirements| Routing
  AgentGraph -->|startActivation| Runtime
  AgentGraph -.->|Metadata spans| Observability
  AgentGraph --> AgentGraphDB
  Memory -->|Pinned rules and guidance| Prompt
  Meter -->|Measurements and exact reads| Context
  Runtime -->|Model metadata and allowed routes| Routing
  Runtime -->|ctx.subagents registry| AgentProvider
  AgentProvider -->|Host-native subagent_codex and subagent_kimi tools| Tools
  Routing -->|route or agentRoute, recommendationId and descriptionPrefix| Actor
  Actor -->|Native child or toolName dispatch| Runtime
  Runtime -->|Durable and live events| Observability

  Context -.->|Optional recall allowance| Memory
  Context -.->|Optional parent-pressure hint| Routing
  Memory -.->|Optional rendered-pin counts| Context
  Memory -.->|Allowlisted operations| Observability
  Context -.->|Estimated selection metadata| Observability
  Routing -.->|Decision metadata| Observability
  Observability -.->|Execution and health advice| Routing
  AgentProvider -.->|Advisory agentProviders discovery| Routing
  AgentProvider -.->|Optional provider descriptors| Observability

  Provider --> Tools
  Airtable --> Tools
  Memory --> MemoryDB
  Routing --> RoutingDB
  Observability --> ObservabilityDB

  Memory -->|Route registration| HTTP
  Context -->|Route registration| HTTP
  Routing -->|Route registration| HTTP
  Observability -->|Route registration| HTTP
  HTTP -->|Owner-scoped projections| Actor
```

The current bundles register one native Client: Agent Graph's **Intelligence** Sidebar tab, backed by explicit `/intelligence/*` owner routes. Other bundles register no Web clients. Owner HTTP routes remain backend contracts with explicit authentication and response allowlists. Agent Provider owns no SQLite database. Every SQLite database (Memory, Routing, Observability, Agent Graph) is private to its owning plugin; the arrows above do not imply shared tables, cross-database reads, transactions, or a central event store. Optional `agentExecutionEvidence` rows are `agent-execution` spans inside Observability's own SQLite store, not a separate database or cost ledger.

## Capability evidence ledger

Evidence came from targeted review of the installed RC2 Inspect contracts and matching local RC2 source. **Host** means a public in-process Cordis `ctx.*` extension point. It does not mean that the out-of-process SDK exposes the same operation. Source line ranges identify the reviewed contract or implementation; internal source is not promoted to a supported API merely because it exists.

| ID | Source path and symbol / range | Observed behavior | Public SDK availability | Plugin impact and recommended action | Confidence and unresolved questions |
| --- | --- | --- | --- | --- | --- |
| **HS-01** | `compaction/compaction-basic/src/region.ts`, `compactSurfaceRegion` 222–240; `commitCompactionBody` 476–528 | Summary validation is followed synchronously by summary and replacement appends. No public caller guard runs between them; `compaction/summary-error` handles summary failure instead. | Public Host `ctx.compaction`; no equivalent out-of-process SDK method and no public pre-commit guard. | Keep custom N3–N5b writers in [future capabilities](future-capabilities.md). Do not intercept `session.append` or build a mock writer. | High. A future host transaction API could invalidate this finding. |
| **HS-02** | `compaction/compaction-basic/src/index.ts`, `compactRegion` 412–427 and `compactNow` 437–489; `region.ts` 254–260 | Manual compaction injects `ctx.sessions.flush`; regional/automatic compaction does not. Closed events alone are not a durability receipt. | Public Host flush and SessionData barriers; no equivalent SDK protocol method. | Reuse persistence/flush evidence where available. Require separate durable replay and next-input evidence for any future writer. | High. Flush-fault behavior remains unexercised without a supported fault seam. |
| **HS-03** | `compaction/compaction-basic/src/region.ts`, cancellation checks 222–240 and 262 | The final signal checks are manual-only; the automatic region can commit after a late abort. | Internal behavior behind public Host `compactRegion`. | Stock behavior is documented, not wrapped as a safe custom writer. N3/N5b require cancellation-authoritative admission. | High, also reproduced by the disposable N0 probe. |
| **HS-04** | `session-query/session-query/src/index.ts` 172–366; package README limitations 162–166 | Native exact reads, full-text search, surface reads, and replacement traces exist. Search requires the SQLite provider. The service has no caller authorization; exact reads can replay whole logs. | Public Host `ctx.sessionQuery`; not the SDK `session/query` conversation method. | CTX-QUERY-01 reuses native reads while retaining Context scope/owner checks and any missing nested-lineage behavior. | High. Equivalence must be proven per operation before deleting custom code. |
| **HS-05** | `llm/token-meter/src/index.ts`, `measure` 150–195 and `contextPressure` 121–127 | Native deterministic request/surface measurement uses durable events and prior matching usage when available. | Public Host `ctx.tokenMeter`; no out-of-process equivalent. | Keep Context and Memory on the native meter. Report estimates separately from provider billing and CJK/JSON uncertainty. | High. Provider serialization and current-request usage can differ. |
| **HS-07** | `core/session-data/src/data.ts` 524–594; `core/session-store/src/index.ts`, `flush` 757 | Native create/open/fork/read/replay/flush owns durable sessions; compaction shadows rather than deletes original events. | Public Host `ctx.sessionData` and `ctx.sessions`. | Do not add another transcript or persistence store. Context keeps only derived scoped metadata. | High. Actual next-request delivery remains a separate observation. |
| **HE-01** | Installed Host Inspect `tools`; `tools/pre-execute`, `tools/execute`, `tools/post-execute`, `tools/result` | Native registration, restriction, guards, guarded execution, transformation, and final outcomes already exist. | Public Host `ctx.tools` and typed events. | Plugins register native tools and consume native outcomes; no custom tool registry or executor is needed. | High from installed runtime inspection. |
| **HE-02** | Installed Host Inspect `subagents` and `subagentModelSelection` | Host starts children, authorizes allowed routes, binds selected models, and records child lifecycle/catalog evidence. | Public Host `ctx.subagents` and `ctx.subagentModelSelection`. | Routing remains an advisory policy layer. Recommendation, dispatch request, child configuration, assistant-message execution, and verdict stay distinct. | High. A selector recommendation never proves execution. |
| **HE-03** | Installed `dsh-doc` `practices.md` 18–19, 29; Host `systemPrompt` | `systemPrompt.section/context` adds prompt content; `agent.inject()` logs per-agent input for a later admitted request and does not wake it. | Public Host prompt service and scoped Agent methods. | Memory uses these native paths. No bespoke prompt pipe or unlogged prompt mutation. | High. Actual use of recalled text still requires separate evidence. |
| **HE-04** | Installed Host catalog; `dsh-doc` `practices.md` 7, 21, 26 | There is no native cross-conversation typed Memory service. Session projections derive per-session state; generic storage services do not supply scoped hybrid memory. | Public generic storage/projection services, but no native Memory API. | Keep Memory's existing SQLite/FTS5/sqlite-vec store and native prompt injection. Do not force a storage migration or use per-session projections as a cross-session knowledge store. | High. No measured need justifies replacing the current store. |
| **HE-05** | Installed Host Inspect `session/event`, `agent/assistant-stream`, `tools/result`, `llm/stream`, `sessionTelemetry` | DSH already emits durable and live execution/usage events. The custom Observability database is a consumer, not a replacement event source. | Public Host events and telemetry services. | Continue bounded capture from native events. Do not re-instrument execution or launch a broad normalization rewrite without a reproduced mismatch. | High. Native coverage can still be delayed or incomplete. |
| **HE-06** | Installed Host Inspect `llm` | Adapter registration, model metadata, prepared calls, and streaming already exist. | Public Host `ctx.llm`; provider adapters are configured by the profile. | Model Provider remains a read-only native-tool connector; Routing uses host model evidence rather than a custom call layer. | High. Provider catalog membership is not host authorization. |
| **HE-07** | Installed Host Inspect `agents`; `agent/created`, `agent/disposed`, `agent/pre-step`, `agent/request-finish` (legacy `agent/request-error`), and `agent/turn-stopping` | Native Agent creation, scoped registration, admission, failure, and disposal hooks define the live lifecycle around the durable Session log. | Public Host `ctx.agents` and scoped `agent.ctx` effects. | Register per-agent behavior through the documented effect/disposer pattern. No custom Agent lifecycle or parallel session registry is needed. | High. Live hook evidence and durable replay remain separate evidence layers. |
| **HE-08** | Installed `dsh-doc` `practices.md` 34–38 and `ui-plugin.md` | RC2 Desktop extensions used React slot registrations, theme tokens, locale services, and selector-driven session data. | Public Client `ctx.slots`, theme, and locale contracts in the reviewed RC2 runtime. | Historical host capability only. Current bundles register and package no Web clients; new client work requires fresh admission and runtime verification. Owner HTTP routes remain server-side contracts. | High for the dated RC2 observation; no current rendered Desktop behavior is claimed. |
| **PX-01–04** | `dsh-model-provider/index.js` 14–23; `tools.js` 441–455; `dsh-airtable/index.js` 72–155 | Model Provider registers 12 read-only native tools; Airtable has one configured MCP owner and a narrow structured-result compatibility projection. | Public Host tools, credentials, MCP manager/account, and prompt services. | No connector feature work is justified. ACC-CONN-01 verifies configured ownership, credentials, anonymous catalog behavior, and redaction. | High from source and synthetic tests; live account/Desktop behavior remains open. |

Paths in the first six rows are relative to `deepseek-harness/packages/`. No version divergence was detected during that RC2 review. Runtime Inspect evidence establishes mounted public contracts, while source evidence establishes behavior and limitations.

## Component boundaries

| Component | Owns | Must not own | Collaboration and fallback |
| --- | --- | --- | --- |
| **DSH Host** | Session events, visible model history, request assembly, persistence, stock compaction, tools, model adapters, child execution, and Client composition | Plugin-specific memory policy, recommendation scores, or connector business rules | Native services are the first choice. Internal helpers are not public contracts. |
| **Memory** | Scoped durable records, FTS5/vector retrieval, embedding identity, pins, approvals, workflow checkpoints, and five-layer explicit `memoryKnowledge` records/history with confidence/importance/sensitivity | Session transcripts, Host prompt assembly, or another plugin's tables | Uses native prompt sections/injection and optional Context budgets. Automatic writes remain opt-in; missing Context preserves ordinary bounded recall. Knowledge v6 migration is additive and updates supersede rather than overwrite history. |
| **Context** | Session estimates, a single read-only preview planner, scoped search/read/recovery, derived measurement history, bounded task ContextBundles, and authorized unified retrieval coordination | A second transcript, independent model calls, unguarded writes, or direct reads of source-plugin databases | Uses native `ctx.tokenMeter` and equivalent `ctx.sessionQuery` reads. Stock compaction remains Host-owned. Bundle/retrieval services are read-only; source adapters own authorization and private semantic queries remain local-only. |
| **Model Routing** | Agent/model/effort eligibility policy, strict/preferred recommendations, replay, execution/verdict evidence, and its SQLite store | Child creation, actual model binding, external process lifecycle, provider retries, or executing external runs itself | Uses native allowed routes, optional `agentProviders` discovery, public Agent capabilities and bounded `agentExecutionEvidence` reads. A null `route` with a null `agentRoute` stops dispatch; missing telemetry never authorizes a fallback. External V2 scoring is always shadow-only. |
| **Observability** | Redacted metadata capture, independent SQLite projections, bounded queries, advisory workflow signals, and owner-scoped managed Task diagnostics/export | Authoritative execution state, raw prompts/arguments/outputs, automatic control, or a second cost ledger | Consumes native events and optional Context/Routing/Memory metadata. `taskDiagnostics` projects supplied Task inspections without reading Graph SQLite and remains optional/non-blocking. Unknown usage/cost/model fields stay explicit. |
| **Model Provider** | Read-only OpenRouter, DeepSeek, and Kimi native tools, credential selection, and sanitized capability/configuration discovery | An OpenRouter MCP namespace, OAuth account, or model-call adapter | Uses native tools and credentials. Public catalog calls are anonymous; capability availability performs no network or secret-value read. Missing context capacity stays null. |
| **Agent Provider** | Local Codex and Kimi Code adapter composition, explicit agent allowlists, `agentProviders` discovery, conditional prompt-handoff guidance, Host-native `subagent_codex`/`subagent_kimi` tool rows, and optional trusted `agentContinuation`/`agentGraph` composition | Model catalogs, provider billing, routing policy, a second transcript, a process manager outside the Host subprocess seam, or a central scheduler | Mounts package-local adapters (`adapters/codex/` with its pinned 0.180.0 app-server wire client, `adapters/kimi-code/` with its ACP client) through native `ctx.subagents` and `ctx.subprocess`. Shipped `codex` is enabled and `kimi-code` disabled; no provider, process, home or credential is resolved while disabled. Publishes `agentProviders` and registers handoff guidance only when an external Agent is enabled; optional Routing and Observability integrations remain independent. Host providers are one-shot. The programmatic Kimi continuation service requires explicit `continuation: true` plus trusted scope/workspace/parent resolvers, binds session references to the accepted origin scope, and is absent from ordinary static composition. Graph execution additionally requires `authorizeGraph`, enforces unique workspace/file ownership and bounded deterministic cleanup without becoming a chat command or scheduler. |
| **Agent Graph** | Opt-in versioned definitions, deterministic DAG scheduling, same-process resource coordination, attempts, retries, transactional node/graph state, bounded recovery, deterministic artifact identity and compact diagnostics; managed Task planning/verification/result facade over the same runtime | Model inference, a generic Agent Loop, routing policy, external process ownership, prompt registry, context compression, Memory policy, a second trace/cost store, distributed locks or automatic production policy | Uses static owner-route activation or trusted `agentGraphRuntime` composition and public `ctx.subagents.startActivation` for Native/Codex/Kimi. Routing, Context, Memory, Prompt and Observability are optional existing owners. Its SQLite contains execution state, additive owner-scoped Task records/checkpoints and authorized final results/references; raw transcripts and reasoning are excluded. Static configuration remains default-disabled; enabled execution resolves the live session parent and rechecks current dispatch/disclosure authority after asynchronous preparation. Explicit read-only requirements remain fail-closed without adapter enforcement. |
| **Airtable** | One configured Airtable MCP registration, optional account guidance, structured-result compatibility, and sanitized capability/status/probe discovery | A second owner for a host-configured namespace | Uses native MCP manager/account services and preserves downstream tool decisions. Host-owned namespaces remain untouched; probing is explicit, bounded and cancellable. |

## Intercomponent contracts

### Host dependency and public-surface matrix

Exported required injections gate plugin activation; scoped injections gate their corresponding registrations. Optional services are resolved through public Host or plugin service contracts and may disappear during operation. Owner routes are registered only when their Host dependencies are available.

| Plugin | Required Host injection | Optional dependencies | Exposed contract surface |
| --- | --- | --- | --- |
| **Memory** | `tools`, `systemPrompt` | `context`, `tokenMeter`, `workflowTrace`, `userQuestions`, `sessionQuery`, `webServer`, `memoryKnowledgeAuthorization` | Memory and checkpoint tools, prompt sections, `memoryPinStats`, explicit `memoryKnowledge`, `/memory-status/*` |
| **Context** | `tools`, `tokenMeter`, `llm` | `sessionQuery`, `memoryPinStats`, `workflowTrace`, `toolResultPruner`, `webServer` + `sessions` | `context` and `contextIntelligence` services, `context_status` and conditional recovery tools, `/context-status/session` |
| **Model Routing** | `tools`, `systemPrompt`, `llm`, `tokenMeter`, `sessions`, `sessionProjections` | `subagentModelSelection`, `credentials`, `context`, `workflowExecution`, `observabilityHealth`, `workflowTrace`, `sessionQuery`, `webServer`, optional `agentProviders` and `agentExecutionEvidence` via `ctx.get` | `select_subagent_model`, `list_available_agents` (when agents are configured), `routingRecommendations` service, routing prompt guidance, `/model-routing/state` and `/model-routing/outcome` |
| **Observability** | `sessions` | `tools`, `webServer`, `sessionProjections`, `sessionProjectionCache`, `sessionQuery`, `context`, plus optional `ctx.get` lookups of `agentProviders` and `routingRecommendations` | `observabilityHealth`, conditional `workflowExecution` and `workflowTrace`, optional `agentExecutionEvidence`, `taskDiagnostics`, advisory tools, `/observability/*` |
| **Agent Provider** | `subagents`, `systemPrompt` (patch tool rows also use native `tools`) | Package-local `adapters/codex/` (pinned `@openai/codex` `0.180.0`) and `adapters/kimi-code/` (`kimi acp` via `@agentclientprotocol/sdk` `1.4.0`) modules resolved only for enabled entries | `agentProviders` discovery; conditional `agent-provider:prompt-handoff` guidance; Host-owned `subagent_codex` and `subagent_kimi` `@deepseek-ai/dsh-tool-subagent` instances; optional trusted `agentContinuation` discovery/start/resume and `agentGraph.run` for Kimi |
| **Agent Graph** | None for the default-disabled static entry; enabled execution uses `subagents`, `tools` and live `agents` resolution | Existing Routing, Context, Memory, Prompt renderer and `workflowTrace`; caller-supplied deterministic operations and artifact identity | Static owner-task activation and trusted programmatic `agentGraphRuntime`; static/dynamic run, cancellation, inspection, recovery, reconciliation, approval and bounded replan; separate `createGraphReport` projection. Composition returns `tasks` and registers `/intelligence/*` owner routes when `ownerRoutes:true` with trusted owner resolution. The package's native Client contributes an Intelligence Sidebar tab through public Slots. No model-facing Graph tool |
| **Model Provider** | `tools` through scoped injection | `credentials` | Read-only provider account, catalog, balance, and usage tools; `modelProviderCapabilities` |
| **Airtable** | `mcpManager`, `systemPrompt`, `tools` | `mcpAccounts` | One Airtable MCP owner, optional account registration, prompt guidance, structured-result compatibility, `airtableCapabilities` |

### Common contract rules

1. **Identity and authorization stay at the owner.** The Host authenticates the peer and owns session identity. Each plugin resolves its own project/session scope; caller-supplied paths, project names, model aliases, or trace IDs do not grant authority. Recheck scope and authorization after asynchronous work and before disclosure or mutation.
2. **Public surfaces are the only integration path.** Use documented `ctx.*` services, native tools/events, or owner routes. Private imports, another plugin's SQLite tables, and internal Harness helpers are not contracts.
3. **Optional means non-blocking.** A missing or failing Context, Memory, Routing, or Observability integration returns the documented local fallback. It cannot turn denial into approval, synthesize measurements, or select a different model or agent.
4. **Payloads are bounded and purpose-specific.** Tool schemas, service results, and route projections use allowlists. Raw prompts, memory bodies, tool arguments, credentials, and private paths do not enter telemetry. Unknown usage, price, revision, cache state, and coverage remain explicit.
5. **Versions are independent.** Native tool JSON schemas, Workflow Trace wire versions, plugin configuration, and SQLite user versions evolve independently. A reader accepting an envelope does not prove producer delivery, persistence, execution, or billed usage.
6. **Lifecycle is part of the contract.** Registrations and listeners return disposers. Cancellation stops new work; late responses cannot commit to a replacement session/version. Unload closes workers, writers, timers, and owned stores without changing another component's state.

### Cross-plugin service contracts

| ID | Provider → consumer | Input, result, and invariant | Absence, denial, or stale result |
| --- | --- | --- | --- |
| **CTX-01** | Context → Memory, Routing, Observability | `inspect(session[, options])` synchronously returns the current derived estimate or null. `recallBudget(session)` returns a bounded automatic-search allowance; `recallWindow(session)` returns remaining tokens and a single-use `claim(tokens)`. Claims belong to one admitted step and session generation. Estimates are not provider usage, delivery proof, or a child budget. | Memory retains ordinary character limits or omits adaptive retrieval as documented; Routing omits the pressure hint; Observability omits live Context. Invalid/stale snapshots and claims return null/false without widening scope. |
| **MEM-01** | Memory → Context | `memoryPinStats.inspect(session)` returns only included/omitted counts for the latest rendered pin block matching session, cwd, and version. It exposes no rule text and cannot search or mutate Memory. | Null means unavailable. Counts disappear on scope/version mismatch and never prove prompt delivery or model adherence. |
| **MEM-KNOW-01** | Memory (`memoryKnowledge`) → Context retrieval, Task owner routes | Explicit five-layer CRUD/search/history receives trusted owner/project/session/task scope and a current authorization callback. Persisted `owner_key`/`task_id` are authoritative for reads, deduplication and mutation; tags never establish scope. Reads recheck after asynchronous embedding/retrieval and return untrusted records with provenance, validity and optional confidence/importance/sensitivity. Working records remain service-local. | Missing/denied authorization or stale disclosure returns no protected content. Local-only reads require local storage/retrieval; unproven embedding/inference uses eligible local keyword fallback only. Legacy ownership uses explicit configured recovery identity; automatic writes remain disabled. |
| **CTX-INTEL-01** | Context (`contextIntelligence`) → trusted consumers | `buildBundle` returns bounded source-referenced items and compact handoffs; `createRetrieval` composes injected source adapters with begin/disclose authorization and local-only private semantic retrieval. Neither writes Host history or reads source stores directly. | Missing metering uses labelled heuristic estimates; unavailable/denied sources disclose no hits. Mandatory content that cannot fit fails instead of being dropped. |
| **TASK-API-01** | Agent Graph (`tasks`) → owner routes, diagnostics and CLI | Task inspection joins task metadata with Graph nodes/attempts/events, all-attempt reported usage/cost coverage, verification evidence and authorized final text/structured/block/reference results. Owner key and current task authorization gate every query/control operation. Task identity equals Graph run identity. `start`, paused `resume`, failed-execution `retry`, verification `repair`/`reverify`, exact `reconcile` and new-task `restart` have separate preflight transition policies. | Foreign owners receive not-found/empty projections. Invalid controls do not mutate state. UNKNOWN requires exact reconciliation; late settled outcomes can continue through task-level reconciliation only after no UNKNOWN remains. Required output, acceptance or resource failure prevents COMPLETED. Optional diagnostics/telemetry cannot alter execution. |
| **OBS-TASK-01** | Observability (`taskDiagnostics`) → owner routes | Pure owner-first projections over supplied Task inspections produce bounded timelines, summaries and redacted exports without reading Graph SQLite. | Missing telemetry degrades coverage metadata only; foreign tasks/events are excluded before aggregation. |
| **OBS-TRACE-01** | Observability → Memory, Context, Routing | `workflowTrace.ingest(event)` accepts versioned, size-bounded, allowlisted metadata and resolves permitted trace correlation. `{accepted:true}` means accepted or buffered, not durable. The detailed envelope and privacy rules live in the [Trace contract](../trace-contract.md). | Missing service, rejection, queue saturation, or exceptions leave the producer's functional result unchanged. Disabled capture leaves the service absent. |
| **OBS-EXEC-01** | Observability → Routing | `workflowExecution.inspect(sessionId)` returns sanitized advisory workflow usage for the same session. Routing bounds the asynchronous read and may attach it under `advice.usage`. | Null, timeout, or failure omits advice. It cannot relax eligibility, locality, strict selection, budget, or authorization. |
| **OBS-HEALTH-01** | Observability → Routing | `observabilityHealth.snapshot({provider, model, windowMinutes})` returns bounded historical endpoint-health evidence for an approved candidate. | Invalid input, unavailable history, timeout, or excessive candidate count produces no health adjustment. Missing evidence is not a failure or an authorization decision. |
| **ROUTE-HOST-01** | Routing → lead agent → DSH Host | `select_subagent_model` returns a native `route` (`provider`/`model`) or an external `agentRoute` (`agentId`, `providerId`, `provider`, `toolName`, `runtime`, `model`, `modelSource`, `staticModel`, `revision`), or neither. For `route`, the lead calls the native subagent tool with that pair. For `agentRoute`, it calls the returned Host-native `toolName` with its descriptor `provider`, never treating `agentRoute` as LLM endpoint fields. Both carry `descriptionPrefix` when a `recommendationId` exists. The Host reauthorizes and owns child creation and binding. | Null on both `route` and `agentRoute`, changed authorization, or Host rejection stops that dispatch. Recommendation, requested child model, configured/static child model, actual execution, terminal outcome, and owner verdict remain separate evidence states. |
| **AGENT-DISC-01** | Agent Provider (`agentProviders`) → Routing, Observability (optional) | `list()` returns advisory frozen descriptors `{id, adapter, runtime, provider, staticModel, enabled, advisory, execution, fallback}`; `discover(id, signal)` adds validated capabilities for the exact enabled ID. `staticModel` is configuration-validated static selection evidence, never an executed model. | Unknown, disabled or disposed entries fail closed. Missing service leaves native DSH routing available and external agents unavailable. Discovery never registers, authorizes or starts an agent. |
| **ROUTE-REC-01** | Routing (`routingRecommendations`) → Observability | `routingRecommendations.inspect(recommendationId)` reads only Routing's own store for the latest valid `delegation-recommendation` and resolves `{ recommendationId, requestedAgent, requestedModel, recommendedAgent, recommendedModel }`. | Safe-ID check, closed store, timeout, unknown or malformed records resolve `null`. Recommended fields come from `agentRoute`/`selectedAgent`/`selectedModel`, never actual execution; raw `task`, `summary` and `route` stay inside Routing. |
| **AGENT-OBS-01** | Observability (`agentExecutionEvidence`) → Routing and owner-local readers | When `agentExecution.enabled: true`, exposes `record`, `inspect` and `review` over `kind='agent-execution'` spans in Observability's own tables. The native producer subscribes to `subagent/catalog`, `subagent/start` and `subagent/end`. Routing optionally reads bounded facts via `inspect` and, after persisting an owner verdict on `POST /model-routing/outcome`, calls `review({ recommendationId, outcome })` with a bounded 200 ms wait. | Absent, throwing or timing-out service never changes selection, persisted verdict or HTTP 200. `review` updates only `executionObserved === true` rows. No cross-DB reads, no raw content, and `agent-execution` spans never enter native timeline, model health, overview usage/cost or workflow cost views. |
| **HTTP-01** | Memory, Context, Routing, Observability → owner | Routes require the documented owner/authenticated peer, validate methods and queries, bind responses to the requested scope/version, and return explicit allowlisted projections. Agent-facing tools and owner routes have separate disclosure envelopes. | 401/403 never falls back to cached or anonymous protected data. Missing optional services return the documented unavailable/empty projection; unexpected failures do not expose raw errors. |
| **GRAPH-EXEC-01** | Agent Graph → Routing → Host activation → Observability | Graph supplies scoped node requirements and selected untrusted inputs; Routing returns the existing route/denial; Host owns exact activation and cleanup; Graph emits `graphRunId`/`nodeRunId`/`attemptId` and maps metadata to existing Workflow Trace `taskId`/`spanId`/`attempt`. Registration survives until shared awaited disposal. | Null routes, revoked dispatch/disclosure authorization and unsupported read-only/model requirements stop the affected node without fallback, including after asynchronous preparation. Missing optional Memory/Context/Trace does not change execution authority; unknown usage, cost, cancellation and outcomes remain explicit. Late results require exact compatible attempt identity and current reconciliation authority. |
| **CONN-01** | Model Provider → Host tools and provider APIs | Public catalog reads are anonymous. Protected reads resolve the operation-specific credential, bind it to the current credential-source epoch, enforce deadlines/cancellation, and normalize only documented fields. | Missing or denied credentials initiate no protected request and never fall back to an ambient key after service denial. Model Provider has no direct Routing, Memory, or Observability control path. |
| **CONN-02** | Airtable → Host MCP manager and tools | A host-configured `airtable` namespace remains the sole owner. Otherwise the plugin registers one configured MCP owner and optional account guidance. Its post-execute hook projects only its own empty structured-result compatibility case and otherwise calls `next()`. | Existing configured ownership disables duplicate registration. Connector failure does not alter another plugin's tools, storage, routing, or approval policy. |

### Storage and transaction contract

Memory, Routing, and Observability each own a separate SQLite schema, migration path, retention policy, and backup/rollback procedure. Agent Graph owns a separate execution-state schema and never reads another plugin's tables. Its critical Graph/Node/Attempt/Event transitions use local synchronous transactions with rollback; optional external event emission follows commit. Managed Task creation/checkpoints join the same nested transactions and store owner-scoped metadata, lifecycle projections and final results in additive Task tables/columns without changing legacy Graph columns. Same-store resource leases, task-budget reservations and persisted UNKNOWN conflicts coordinate only the current process. Context keeps derived session state rather than a second transcript, and Agent Provider owns no database. Cross-component reads use the services above — Routing never queries Observability SQLite and Observability reads recommendation fields only through `routingRecommendations.inspect`, never Routing SQLite. There are no distributed transactions or foreign writes. A trace accepted event, a SQLite commit, a Host flush, and model delivery are different receipts and must be reported separately.

### Platform portability

The [adapter design](platform-portability.md) keeps DSH registration, credential resolution, event translation and lifecycle in the host boundary. Each domain retains its own policy and storage. PORT-02 (including the Git binding fix) delivered the first host-free parity fixture for explicit project-scoped Memory search; PORT-03 separated Routing policy from Host resolution and dispatch. [PORT-04 and PORT-05](implementation.md#phase-3-delivery-and-verification) delivered plugin-local Provider and Context interfaces with isolated RC4 evidence. None of these results establishes second-host or live Desktop acceptance. Automatic injection, child binding, and original recovery still require their own host capabilities.

The [compute boundary](compute-engine-proposal.md#independent-compute-interface) is separate from the platform adapter. Each domain owns authorization, input selection and publication. An optional backend can replace a bounded calculation without changing platform registration, storage ownership or public tool contracts.

### External agent execution

The [external agent baseline and contracts](agent-provider-development-plan.md#decision-and-native-baseline) record the RC4 source and installed-package findings. Harness already owns named providers, managed activations, external Codex and generic ACP source adapters, cancellation and managed subprocess cleanup. The default installed app does not bundle-resolve the Codex or ACP provider packages for the profile, so `dsh-agent-provider` composes them explicitly and stays thin.

`dsh-agent-provider` (delivered and integrated on local `main`, seventh plugin) owns Host-native registration, allowlists, capability discovery, prompt-handoff guidance, lifecycle composition, and the separately admitted AGENT-05/07 trusted continuation and bounded Graph services. Its root entry publishes `agentProviders` advisory discovery, conditionally registers `agent-provider:prompt-handoff` when an external Agent is enabled, and composes package-local Codex and Kimi ACP providers, with Host-owned `subagent_codex` and `subagent_kimi` tool rows bound to `codex-native` and `kimi-acp-native`. The lead writes task-needed handoff text into the existing `prompt`; Agent Provider does not read parent Session, Context, Memory or project files to construct it. `agentContinuation` is registered only by trusted programmatic composition with explicit continuation opt-in and scope resolvers; `agentGraph` additionally requires `authorizeGraph` and executes bounded DAGs through that boundary. They do not restore the removed general `agentExecution` service or add model-facing tools. Model Provider retains catalogs/accounts/billing; Model Routing retains model policy and Agent-aware selection (`list_available_agents` and `select_subagent_model`); Observability retains optional `agentExecutionEvidence` projections (`agentExecution.enabled: false` by default) inside its own store; Context and Memory retain bounded authorized inputs. Compute remains independent computation.

Routing AGENT-04A adds explicit Agent aliases, `taskAgent` bindings and `strictAgent`/`preferredAgent` selection together with `strictModel`/`preferredModel`, `reasoningEffort` and `workspace` constraints without turning external runtimes into LLM endpoints. AGENT-04B extends the existing V2 scorer over eligible external Agent/model combinations and is always shadow-only: even in `v2-active`, an unbound external request keeps its native V1/V2 result, and explicit strict/preferred and `taskAgent` external baselines remain operative and are never overwritten by `agentShadow`. There is no automatic promotion of a shadow proposal. Native execution location and local model inference location are separate locality decisions, and authorization denial never falls back to another agent or model. Both Host-native external tools remain one-shot without per-call dynamic model, per-call effort or follow-up messages. AGENT-05 adds scope-bound Kimi resume/load only through the trusted programmatic `agentContinuation` service; Codex resume remains unsupported. AGENT-07 adds bounded DAG orchestration through the same trusted boundary with graph-level authorization, unique workspace/file ownership, deterministic collection and whole-graph cleanup. Live account, subscription and paid execution remain unverified.

`dsh-agent-graph` is the eighth plugin and owns the general stateful scheduler described in the [Agent Graph design](agent-graph-design.md). It invokes single activations through the public Host service rather than wrapping Agent Provider's whole-graph scheduler. Agent Provider's trusted `agentGraph` API remains compatible for its original bounded Kimi composition scope; the new `agentGraphRuntime` service is separately named and default-disabled. Real-runtime activation, dynamic external model binding and target-backend read-only isolation remain explicit acceptance boundaries.

### Proposed logical Memory layers

The [Memory recall requirements](memory-recall-development-plan.md) keep the current Memory schema and document embedding identity. The completed prefix, real replay and rejection evaluations remain HOLD. The [MEM-ANSWER-01 synthetic pilot](../../dsh-memory/eval/mem-answer-01-report.md) tested structured reads against ordinary retrieval, separating topical relevance from answer support without changing the HOLD. Host session history/Context read-only recovery, scoped workflow checkpoints, and durable typed records retain their existing ownership. Exact and working-context reads can bypass embeddings. No new production recall policy, database, automatic durable writes or competing transcript is admitted.

### Prompt optimization boundary

The [prompt optimization design](prompt-optimization-development-plan.md#component-level-ownership-and-composition) owns the six logical prompt layers and the Phase 0 surface inventory. Native Host prompt composition and dispatch remain authoritative. Memory and Context own their configuration-aware component guidance and authorized dynamic data; the existing offline registry owns reusable task/role/output/model-delta artifacts without becoming a runtime dependency; Agent Provider owns bounded caller-side handoff presentation; Routing owns only eligible route selection and binding. Skills and compact task context progressively disclose authoritative procedures, while Observability optionally projects bounded owner-scoped version and efficiency metadata without raw content.

Each plugin remains independently usable through its existing native section, context or tool registration. There is no centralized interceptor, prompt database, management interface, duplicate transcript or mandatory sibling. Unknown or incompatible offline selections retain the approved baseline; native denial still stops execution. Model-specific deltas remain evaluation-only until the existing PROMPT-02 quality and PROMPT-04 runtime gates pass, and PROMPT-05 continues to gate automatic optimization.

### Proposed cost and Artifact boundaries

The [cost governance plan](ai-cost-governance-development-plan.md) and [Artifact Reuse Engine design](artifact-reuse-engine.md) describe proposed, default-off runtime components. [CG-00 + ART-00](../evidence/cg-art-00.md) reconciled evidence and ownership with CG-01 on HOLD and Artifact NO-GO. No implementation, shared database or mandatory sibling is admitted:

| Proposed boundary | Owns | Collaboration and unresolved decision |
| --- | --- | --- |
| **Observability** | Persistent usage and cost facts, cost revisions, task/time aggregates, and sanitized reuse measurements | Consumes bounded Provider, Routing, Context, Memory, and Artifact metadata. It remains optional and non-blocking; it does not own Provider credentials, model selection, Artifact payloads, or raw content. |
| **Model Provider** | Provider integration, official read-only billing/balance/pricing contracts, credential selection, and source-boundary normalization | Supplies exact source values and provider-specific semantics to Observability without becoming the persistent ledger. Unsupported capabilities and attribution remain unknown. |
| **Model Routing** | Eligibility and selection policy, including strict/preferred bindings, locality, capability, quality, and existing shadow cost inputs | Publishes decision and execution evidence. Cost data cannot relax policy or silently activate a different route. |
| **Artifact Reuse** | Its versioned registry, immutable payloads, provenance, dependency validation, and bounded hydration after separate admission | Does not own session transcripts, durable Memory, usage/cost facts, Provider integration, or Routing policy. The reconciliation names a prospective standalone owner, not a resolved production authority or storage guarantee. No new deployed service is authorized. |

The domain contracts own the detailed invariants: [accounting identities and overlap](ai-cost-governance-development-plan.md#identities-and-accounting-semantics), [monetary exactness and reconciliation](ai-cost-governance-development-plan.md#exact-money-provider-snapshots-and-revisions), [Artifact authorization and freshness](artifact-reuse-engine.md#dependencies-and-source-validation), [publication and lifecycle](artifact-reuse-engine.md#registry-cas-and-publication), and [net-benefit admission](artifact-reuse-engine.md#net-reuse-benefit).

Each plugin owns its schema and migration lifecycle. Exchange bounded values through public services; do not share write transactions or query another plugin's private tables. Owner-only views may expose more detail than agent-facing summaries. Optional service failures degrade to the local behavior and cannot widen scope.

## Request and continuity flow

The diagrams below describe current paths. Optional integrations never become mandatory siblings or authorize a fallback around denial.

### Request assembly and Memory recall

```mermaid
sequenceDiagram
  autonumber
  participant Host as DSH Host
  participant Memory as Memory
  participant DB as Memory SQLite
  participant Agent as Lead agent
  participant Context as Context
  participant Embed as Embedding endpoint
  participant Trace as Workflow Trace

  Host->>Memory: Render scoped pinned rules during native assembly
  Memory->>DB: Resolve project/global scope and effective pins
  DB-->>Memory: Authorized active directives
  Memory-->>Host: Bounded pin block and prompt guidance
  Note over Host,Memory: Other records require a search. A rendered block is not delivery evidence.

  Agent->>Memory: memory_search with explicit or automatic trigger
  opt Adaptive automatic search
    Memory->>Context: inspect(session) and recallWindow(session)
    Context-->>Memory: Synchronous allowance or null
  end
  alt Semantic or hybrid search
    Memory->>Embed: Query text and configured embedding identity
    Embed-->>Memory: Query vector or failure
  end
  Memory->>DB: Scoped keyword, semantic, or hybrid retrieval
  DB-->>Memory: Ranked authorized records
  opt Shared metered allowance
    Memory->>Context: claim(rendered result tokens)
    Context-->>Memory: Accepted or rejected
  end
  Memory-->>Agent: Bounded results or documented truncation
  Memory-->>Trace: Optional allowlisted memory.completed metadata
  Host->>Host: Assemble the next request in native message roles
```

Memory owns trigger validation, automatic-write switches, suggestion approval, embedding identity, record mutation, and checkpoint revision checks. Context can reduce an automatic result's allowance; it cannot enable recall/writes or retrieve Memory content. Embedding and selected model endpoints are separate data-egress decisions. See [request budgeting](operations.md#automatic-search-budget).

### Context measurement and scoped recovery

```mermaid
sequenceDiagram
  autonumber
  participant Host as DSH Host
  participant Context as Context
  participant Memory as Memory
  participant Agent as Agent or owner route
  participant Trace as Workflow Trace

  Host->>Context: agent/pre-step with session, model selection, and signal
  Context->>Host: tokenMeter measurement and llm model limits
  Host-->>Context: Durable-session estimate and model metadata
  opt Read-only preview requested
    Context->>Host: Read scoped toolResultPruner data
    Context->>Context: Run the single preview planner
  end
  opt Rendered-pin counts requested
    Context->>Memory: memoryPinStats.inspect(session)
    Memory-->>Context: Included/omitted counts or null
  end
  Context-->>Host: Continue native admission without a history write
  Context-->>Trace: Optional V2 estimate with verified=false

  Agent->>Context: context_status, context_search, or context_read
  Context->>Host: Equivalent sessionQuery exact/surface reads when available
  Host-->>Context: Session events and replacement evidence
  Context->>Context: Recheck session, version, lineage, ownership, and bounds
  Context-->>Agent: Allowlisted status, search page, or untrusted original text
```

Stock compaction remains Host-owned. Context recovery reads an original; it does not restore the visible surface, commit a plan, flush a transaction, or prove delivery. See [native compression architecture](#native-compression-architecture).

### Delegation and execution evidence

```mermaid
sequenceDiagram
  autonumber
  participant Agent as Lead agent
  participant Routing as Model Routing
  participant AP as Agent Provider (optional)
  participant Host as DSH Host
  participant Context as Context
  participant Obs as Observability
  participant DB as Routing SQLite
  participant Child as Native or external child
  participant Owner as Owner

  opt Agent configuration active
    Agent->>Routing: list_available_agents (optional discovery)
    Routing->>AP: Optional agentProviders.list / discover
    AP-->>Routing: Advisory descriptors and capabilities
    Routing-->>Agent: Agent IDs, aliases, availability and limitations
  end

  Agent->>Routing: select_subagent_model(task, budget, strict/preferred/model constraints)
  Routing->>Host: Resolve model metadata and allowedRoutes() when native candidates apply
  Routing->>Context: Optional inspect(parent session)
  Routing->>Obs: Optional bounded workflow execution/health advice
  Routing->>Obs: Optional bounded agentExecutionEvidence.inspect for agentShadow facts
  Routing->>Routing: Agent policy first, then native route policy and shadow-only external V2 scoring
  Routing->>DB: Persist recommendation and exact policy inputs
  Routing-->>Obs: Optional routing.decided metadata
  Routing-->>Agent: route or agentRoute (both null stops), recommendationId, descriptionPrefix, optional agentShadow

  alt Null route and null agentRoute, or authorization changed
    Agent->>Agent: Stop that dispatch and report the constraint
  else Native route returned
    Agent->>Host: Native subagent tool with route pair and descriptionPrefix
    Host->>Host: Reauthorize route and bind child configuration
    Host->>Child: Start native child through Host LLM adapter
  else External agentRoute returned
    Agent->>Host: Returned toolName (subagent_codex or subagent_kimi) with provider and descriptionPrefix
    Host->>Host: Reauthorize tool and provider; native provider owns one-shot external run
    Host->>Child: Start external child through native Codex or ACP provider
  end

  Host-->>Routing: Durable native child/model execution evidence
  Host-->>Obs: Native session, model, tool, child and external lifecycle events
  opt Observability agentExecution.enabled true and external run
    Obs->>Routing: Optional routingRecommendations.inspect(recommendationId)
    Routing-->>Obs: Recommended/requested Agent and model fields only (from Routing DB)
    Obs->>Obs: Merge agent-execution span in Observability DB (no cross-DB read)
  end
  Routing->>DB: Record native execution facts separately from recommendation
  opt Owner verdict
    Owner->>Routing: POST /model-routing/outcome with recommendationId and verdict
    Routing->>DB: Persist accepted or rework in Routing DB
    Routing->>Obs: Optional bounded agentExecutionEvidence.review (200 ms cap)
  end
```

`route` selects an LLM endpoint for a native DSH child; `agentRoute` selects an external runtime descriptor for a Host-native tool. Neither field is interchangeable, and `agentShadow` is always an advisory comparison rather than a dispatch instruction. Actual child creation, external process lifecycle and model binding are owned by the Host and its native providers (Codex and Kimi one-shot runs execute through the native provider selected by Routing's Host tool recommendation). A recommendation ID in a label or `agent-execution` span proves correlation, not execution success; current native external producer rows leave `actualModel`, `externalSessionId`, `usage` and `cost` unknown. A matching model identity does not prove successful completion, and a verdict does not rewrite the recorded execution endpoint. Missing Observability advice or trace ingestion never changes route eligibility. See [execution evidence](operations.md#execution-feedback-and-replay) and [external agent operations](operations.md#external-agent-routing-and-execution).

### Observability ingestion and query

```mermaid
flowchart LR
  Host[Native durable and live Host events] --> Capture[Session and Trace capture]
  Memory[Memory producer] --> Ingest[workflowTrace.ingest]
  Context[Context producer] --> Ingest
  Routing[Routing producer] --> Ingest
  Ingest --> Validate{Version, size, identity, and allowlist valid}
  Validate -->|No| Reject[Reject or retain bounded coverage metadata]
  Validate -->|Yes| Correlate[Resolve session, trace, span, and deduplication identity]
  Capture --> Writer[Bounded writer]
  Correlate --> Queue[Bounded pending and write queues]
  Queue --> Writer
  Writer --> DB[(Observability SQLite)]
  Owner[Authenticated owner] --> Routes[Owner query routes]
  Routes --> Guard{Principal and query valid}
  Guard -->|No| Deny[400, 403, or 405 as documented]
  Guard -->|Yes| Read[Bounded projections and opaque cursors]
  Read --> DB
  Writer -. Failure or missing coverage .-> Unknown[Explicit unknown or incomplete evidence]
```

Ingest acceptance is not a durability receipt. Native Session and Workflow Trace projections retain different identities and settlement vocabularies. Observability does not own execution control; advisory health/usage reaches Routing only through the explicit contracts above. See the [Trace contract](../trace-contract.md) and [attempt reconciliation](operations.md#model-attempt-reconciliation).

### Checkpoint continuity

```mermaid
sequenceDiagram
  autonumber
  participant Lead as Fresh lead session
  participant Memory as Memory
  participant DB as Memory SQLite
  participant Source as Current source and tests

  Lead->>Memory: workflow_checkpoint action=list
  Memory->>Memory: Resolve trusted current project and lead scope
  Memory->>DB: List bounded active workflow rows
  DB-->>Memory: Stored workflow rows
  Memory-->>Lead: Workflow names, counts, next labels, and revalidate=true
  Lead->>Memory: Read one workflow
  Memory->>DB: Fetch labels and current revision
  DB-->>Memory: Stored checkpoint and revision
  Memory-->>Lead: Allowlisted checkpoint payload and revision
  Lead->>Source: Revalidate files, Git state, and test evidence
  Source-->>Lead: Current observations
  Lead->>Memory: Save complete replacement with the read revision
  alt Revision matches
    Memory->>DB: Replace checkpoint atomically
    DB-->>Memory: Committed revision
    Memory-->>Lead: Saved revision
  else Revision is stale
    Memory-->>Lead: Conflict read and reconcile before retrying
  end
```

A checkpoint is compact project progress, not a transcript or authorization to replay historical commands. See [workflow resumption](operations.md#resume-a-task).

## Native compression architecture

Stock DSH owns history changes in the supported composition. Context measures, plans read-only previews and resolves authorized originals. The [RC4 API and ownership review](native-compression-engine.md#rc4-context-api-and-ownership) covers effective Agent scope, manual and automatic compaction, exact reads, read-only pruning previews, and the separate external `compress` boundary.

The proposed [manual summary experiment](native-compression-engine.md#custom-summary-design) delegates selection and persistence to Harness. The [read optimization](native-compression-engine.md#read-costs-and-freshness) requires measured reuse of a stable Session revision. Both proposals remain outside the active queue.

Custom N3–N5b execution is separated into the [future-capability register](future-capabilities.md). It requires a public pre-commit guard, exact-plan owner authorization, exclusive writer ownership, durable replay, and next-input evidence. Committed, Durable, and Delivered are distinct states. No current status response, read-only plan, mock transaction, or recovered original supplies that proof.

## Duplication and implementation-gap decisions

| ID | Verified finding | Decision and work item |
| --- | --- | --- |
| **PC-01** | `dsh-context/index.js:1–5,240–245` imports the legacy planner, while `engine/plan.js:179` supplied a separate library-only policy. | **CTX-PLAN-01** kept `planner.js` as the single runtime planner and removed the separate `engine/plan.js`/`engine/snapshot.js` modules. No third plan tool or native-write adapter was added. |
| **PC-02** | The RC2 audit found reads/search/lineage already partly covered by native sessionQuery. | **CTX-QUERY-01** delivered native exact-event and surface reads and retained literal search, Context authorization and nested-lineage checks where contracts are not equivalent. |
| **PR-03** | With Jev enabled, selection could call Jev and discard its result for a resolved strict target. Active V2 semantic refinement can change task and tier eligibility. | **ROUTE-STRICT-01** suppresses the discarded Jev call and retains decision-affecting refinement. See the [delivery evidence](../evidence/core-delivery.md#strict-auxiliary-call-suppression-and-checkpoint-discovery). |
| **PM-04** | Checkpoint discovery previously required a known slug for agent calls. | **MEM-DISCOVERY-01** delivers bounded, lead-only, current-project listing through the existing tool. See the [delivery evidence](../evidence/core-delivery.md#strict-auxiliary-call-suppression-and-checkpoint-discovery). |
| **PM-03** | The audit found cwd-less pin omission and implicit scope fallback. | **MEM-SCOPE-01** delivered global pin continuity and explicit scope resolution without changing the existing Git-common-directory identity rule. |
| **PO-02** | The audit found missing `decisionCost` coverage in workflow budget totals. | **OBS-COST-01** delivered known-USD decision-charge accounting at source, with deduplication and explicit incomplete coverage; this is not invoice or Cost Ledger acceptance. |
| **PR-01/02** | `routing-store.js:413–427` bounds prior-work lookup to 64 recommendations and does not check terminal child state. | Record as a reliability risk, not a new subsystem. Reproduce user impact before changing the advisory path; native child catalogs are available. |
| **PO-01** | The [matched replay](implementation.md#observability-attempt-review) shows that Trace merges a settled failure into the next success. Its stream listener also misses the RC3 payload. | **OBS-ATTEMPT-01** shares a pure settlement classifier within Observability. Session and Trace retain separate lifecycles, storage and status vocabularies. Live frames supply timing. Durable events establish attempt identity and outcome. See the [mapping](operations.md#model-attempt-reconciliation). |
| **PR-05** | Routing and Observability each contain a small `readTitleSnapshots` adapter. | Retain independent small adapters; a new shared package would cost more than the duplication. |
| **PM-05/06** | Memory results omit some provenance, and configured remote embeddings can receive content/query text. | Keep these limitations visible. Address provenance only with a concrete follow-up workflow; require an explicit owner policy before changing remote-embedding behavior. |

## Architectural risks and unsupported assumptions

- **Authorization:** sessionQuery is trusted infrastructure, not a caller-authorization boundary. Context and Memory must resolve and recheck their own scope. Native `/compact` authorization does not authorize a custom plugin plan.
- **Persistence:** Committed, Durable, and Delivered are different observations. A closed event sequence, flush response, or recovered original answers only part of that chain.
- **Token and cost accounting:** tokenMeter is an estimate, provider usage may be absent, and auxiliary/model spans can overlap. Never convert unknown currencies, persist billing amounts as binary floating point, or infer savings from a preview. Keep measured usage separate from estimated avoided work.
- **Memory scope:** Git worktrees intentionally share existing project checkpoint identity. Nested non-Git directories and cwd-less sessions require explicit behavior, not a silent global project assumption.
- **Data egress:** local SQLite does not make embeddings, recall, subagents, or model prompts local. Recalled text and recovered originals are untrusted data and require recipient authorization.
- **Evidence:** profile composition, schema validation, source tests, isolated packages, installed SDK checks, and live Desktop observations are not interchangeable. The running profile may not have loaded this checkout.
- **Abstraction:** generic storage, session projections, event buses, outboxes, and shared operation contexts are not goals. Add one only for a current caller with a measurable need.

The [future-capability register](future-capabilities.md) owns the precise N3–N5b blockers and re-entry criteria. No mock, private import, global interception, or raw session append can substitute for those contracts.
