# DSH model routing

A local DSH Desktop plugin that recommends a model for each delegated task and records how the recommendation compares with child execution. The bundle ships V2 in shadow mode. Existing installations without an engine setting use V1.

## Try V2

1. Load the updated plugin and set `engineVersion: v2-shadow` in its configuration. Delegate an edit with a short summary, then inspect the recorded V1 recommendation and V2 comparison through the owner read route.
2. To let V2 choose for edits, use the settings below. A fixed `taskModel.edit` takes priority when eligible. Remove that pin if you want score-based selection. Keep the plan and review pins if you prefer fixed assignments.
3. After a child completes, inspect its reported model and use offline replay to inspect learning before enabling it for active traffic.

```yaml
engineVersion: v2-active
v2:
  activeTasks: [edit]
  learning: false
  escalation: false
  semantic: false
```

| Mode | What the lead agent receives |
| --- | --- |
| `v1` | Existing task pin, edit preference, tier or optional Jev choice. This is also the rollback switch. |
| `v2-shadow` | V1 result. SQLite records a local V2 comparison, candidate scores and exclusion reasons. |
| `v2-active` | V2 recommendation for opted-in task classes. Tasks outside `activeTasks` follow the shadow path. |

The bundled low and trivial weights give a legacy edit preference 15%. With the bundled profiles and no endpoint history, the default routine priority binding selects Flash for a typo. A cross-module refactor with rollback tests selects Pro in V1 list order, while the default complex V2 ranked comparison selects GPT. V2 uses task-specific capabilities, complexity, cost estimates, observed latency, reliability and role/project preferences. To calibrate an endpoint, add fields like these to its existing route. The numbers below illustrate the configuration format.

```yaml
revision: my-eval-1
capabilities: { coding: 88, debugging: 84, reasoning: 86, tools: 90 }
roles: [executor]
projects: [dsh-model-routing]
pricing: { input: 1.0, output: 3.0 }  # illustrative USD per million tokens
```

For example, delegate “refactor the SQLite migration across three modules and add rollback tests” as `edit`, with `tools: true`, the combined token budget and its expected output portion. The profile will identify coupled changes and rollback work. A missing price is displayed as unknown and a configured hard budget requires a known estimate. A hard tool, image, privacy or capacity constraint can exclude the highest-scoring model.

V2 semantic classification is optional for ambiguous active requests. It requires an OpenRouter credential. Local-only requests and local shadow scoring use the built-in rules. The V1 `jev` flag selects a model within one tier. Set `v2.semantic` to classify tasks for the V2 scorer.

For all controls, scoring weights, execution evidence, adaptive feedback and replay, see the [architecture and operations guide](../docs/plugins/operations.md#model-routing).

## Capability-aware recommendation API

`@local/dsh-model-routing/capability-recommend` exports `recommendCandidate({requirements, agentPool, modelPool, facts, policy, signal})`. This pure API applies the existing Agent/model eligibility functions first and the existing V2 scorer only to eligible candidates. It returns separate `modelRoute` and `agentRoute`, structured rejection reasons, scores, ranking policy and evidence coverage. Unknown capabilities fail closed; unknown cost, quality, reliability and samples remain explicit. Strict/preferred/override and Host denial remain exact-or-null.

The default 40/25/20/10/5 quality/capability/reliability/cost/latency weights are provisional inputs to this API and do not modify the shipped production policy. `select_subagent_model` remains the authoritative live selection path, and a null route still stops dispatch. The pure API is suitable for trusted composition, deterministic replay and shadow evaluation with explicitly supplied authorized pools.

## Recommendation inspection and execution review bridge

Routing provides an optional, Host-local `routingRecommendations` service for
Observability's external agent execution projection:

- `routingRecommendations.inspect(recommendationId)` reads only this Routing
  store's latest valid `delegation-recommendation` rows (never an Observability
  database). `recommendationId` must be a safe identifier; invalid IDs, unknown
  recommendations, malformed candidates, closed storage or timeout/failure all
  resolve `null`.
- Success resolves **only** `{ recommendationId, requestedAgent, requestedModel,
  recommendedAgent, recommendedModel }`. `recommendedAgent`/`recommendedModel`
  come from the recommendation's `agentRoute` (or explicit `selectedAgent`/
  `selectedModel` fields), never from actual execution; `requestedModel` is a
  validated string or `null` (objects/nested fields are never unwrapped).
  `summary`, `task`, raw `route` and other private fields are never returned.

The owner-only `POST /model-routing/outcome` route keeps its existing behavior:
after `delegation-outcome` verdict persistence succeeds, if an optional
`agentExecutionEvidence` service with `.review` is present, Routing calls
`review({ recommendationId, outcome: verdict })` (`accepted`/`rework` unchanged)
with a bounded 200 ms wait whose timer is cleared. Missing, throwing, rejecting
or timing-out services never change the persisted verdict or the HTTP 200 result,
and Routing never creates execution records itself.

## Install and configure

Install the local bundle from the DSH Desktop plugin manager using the package directory or a tarball built with `npm pack`. The bundle runs V2 in shadow mode. V1 selects in configured order. See the [routing guide](../docs/plugins/operations.md#model-routing) for the effective bindings and fallback policy.

The bundled assignments use the following initial policy.

| Task | Preferred model |
| --- | --- |
| Plan, research | Kimi K3.1 Pro |
| Review, complex edit, unknown | DeepSeek V4 Pro |
| Routine edit, retrieval, format | DeepSeek Flash |
| Design, write | Claude Sonnet 5.5 |
| Debug, vision | GPT-6.2 Sol |
| Summary | GPT-6.2 Sol |

All six routes carry editable capability scores under revision `allocation-2026-12-09`. These scores express initial task allocation preferences. They require calibration against your own outcomes. Kimi Pro carries its own quality scores, with endpoint latency measured separately. Prices are taken from declared metadata or explicit configuration. The bundle uses shadow mode, so the table shows the first choice before eligibility checks and fallback. V2 comparisons use the new profiles and weights. In active mode, a classified unknown task uses the inferred task's pin, including design.

Design has a dedicated quality dimension. Pass `task: design` for visual and interaction design, and `images: true` when the child needs screenshots. A `designer` role also supports classification of unknown tasks. Review signals take precedence over design signals, and an explicit task always takes precedence over summary classification.

The bundled pool has six frontier routes. Kimi K3.1 Pro, GPT-6.2 Sol, Claude Sonnet 5.5 and GPT-6 Luna follow DeepSeek V4 Pro and DeepSeek Flash in fallback order. Child selection uses `respectHostAuthorization: true`. Enable host subagent model selection, list the exact provider/model pairs in `allowedModels`, and enable `modelSelection` on the native subagent tool instance. Configure credentials, reasoning effort, output limits and the main agent's default model in DSH.

Edit the routing entry's config in the bundle patch before installation, or in the installed entry. Example configuration follows. Replace the illustrative model names, provider IDs and capability declarations with those of your own installations.

```yaml
enabled: true
databasePath: "~/.dsh/dsh-model-routing/routing.sqlite3"
shadow: true
routeAuxiliary: false
auxiliaryTiers:
  session-title: cheap
  compaction: cheap
  timeline-report: cheap
localOnly: false
jev: false
# false: the selector uses only the routes below (single-point configuration).
# true (default): intersect with the host subagent-model selection allow-list.
respectHostAuthorization: true
# Native DSH is implicit. External agents are disabled until explicitly enabled.
# providerId belongs to ctx.agentProviders; provider/toolName belong to the
# Host-native subagent dispatch tool. Neither form creates an LLM endpoint.
agents:
  - { id: dsh, runtime: native, enabled: true }
  - id: codex
    runtime: codex
    enabled: false
    providerId: codex
    provider: codex-native
    toolName: subagent_codex
    capabilities:
      tools: true                 # Routing declaration, not inferred from text input
      contextWindow: 200000
      workspaces: [workspace-a]   # authorization ceiling; discovery can only shrink it
      operations: { effort: false }  # known unsupported, distinct from unknown
  - id: kimi-code
    runtime: acp                  # Discovery must report capabilities.protocol: ACP
    enabled: false
    providerId: kimi-code
    provider: kimi-acp-native
    toolName: subagent_kimi
    capabilities: { tools: true, contextWindow: 262144, operations: { effort: false } }
agentAliases:
  code: codex
  kimi: kimi-code
# Ordered Agent binding; eligible may use another eligible agent, none may not.
taskAgent:
  review: { candidates: [code, dsh], fallback: eligible }
# A task binding is either a legacy pin — 'provider/model' or { provider, model }
# — or a multi-candidate strategy object. A pin must still satisfy the request;
# unpinned tasks fall back to the tier rule. A strategy object requires a
# non-empty candidates list, `strategy: priority|ranked` and `fallback:
# eligible|none`. Candidate strings split at the first '/' (a qualified model id
# such as openrouter/openai/gpt-6.2-sol keeps its full model name). Duplicate or
# unknown candidates are rejected; every referenced route must exist (it may be
# disabled).
taskModel:
  plan: kimi/your-long-context-model   # legacy single pin
  review:
    candidates:
      - kimi/your-long-context-model
      - deepseek/your-reasoning-model
    strategy: priority
    fallback: eligible
  edit: deepseek/your-reasoning-model
routes:
  - provider: ollama
    model: your-local-model
    tier: cheap
    local: true
    tools: true
    enabled: true      # optional; omitted defaults to true and must be a boolean
    contextWindow: 32768
  - provider: deepseek
    model: your-reasoning-model
    tier: frontier
    tools: true
    description: Multi-step reasoning and architecture review
  - provider: kimi
    model: your-long-context-model
    tier: frontier
    tools: true
    description: Long-context document analysis
```

`routes[].enabled` defaults to `true` when omitted and must be an explicit boolean when present. A disabled route is excluded **before** any adapter metadata lookup, so it can never be reached from the main path, a strategy candidate, an eligible pool fallback, an auxiliary retry or a locality check. Every exclusion records the reason `model-disabled` in the decision's rejected/selection snapshot.

## Delegation

With configured routes or agents, the plugin registers `select_subagent_model` and adds guidance for the lead agent to call it before delegation. The input includes a short summary, task class, combined token budget, and explicit tool, image and privacy requirements. For a native recommendation, pass the returned provider and model to DSH and prepend the returned `descriptionPrefix` to the native subagent description. The child retains this marker in its durable descriptor. The router checks the recommendation ID against its own audit record and the child's parent session, including after a plugin restart. A null route without an `agentRoute` means stop delegation. The host validates the selected pair again when starting the child. This guidance depends on the lead agent calling the selector. It cannot enforce policy on independently issued DSH calls.

### Agent routing

`list_available_agents` is also available when only external agents are configured. It reports each canonical ID, normalized aliases, enabled state, runtime, discovery and execution state, discovered capabilities, configured Routing capabilities, and explicit limitations. A missing Agent Provider service leaves native DSH available and reports external agents as unavailable. Discovery never registers or authorizes an agent.

The selector accepts `strictAgent`, `preferredAgent`, `reasoningEffort` and `workspace` when Agent configuration is present. Agent IDs and aliases use case-insensitive, whitespace-normalized identity rules. A strict Agent is exact-or-null. A preferred Agent denied by configured or current authorization returns `reason: unauthorized` without fallback. `taskAgent` walks its candidates in order: an ordinary disabled/unavailable candidate may fall through, while a denied candidate terminates selection without later candidates or eligible pool-out. An earlier eligible selection remains valid. `fallback: eligible|none` applies only to ordinary misses. Agent and model constraints are evaluated together before model scoring, and an active empty Agent decision never enters the native model scorer.

For an external recommendation, `route` is null and `agentRoute` contains `agentId`, `providerId`, `provider`, `toolName`, `runtime`, `model`, `modelSource` and `staticModel`. The descriptor's dispatch `provider` must match configuration. A non-null descriptor `staticModel` is static selection evidence: it must match a configured fixed/default declaration, and an undeclared Provider static model is returned as `fixed`. A null staticModel cannot prove a configured static/default declaration and returns `static-model-unverified`; conflicting identities return `static-model-mismatch`. These static identities are not per-call execution overrides and are never reported as actual execution. Call the returned Host-native `toolName` with its dispatch `provider`; never copy these values into LLM provider/model endpoint fields. Routing persists only the recommendation and never executes an external run or writes `delegation-executed`. External Codex and Kimi calls are one-shot. A proved static default can coexist with a dynamic allowlist: matching fixed/default requests stay static, while a different strict or preferred model becomes dynamic only when explicitModel is supported and the allowlist contains it. Dynamic model, effort and resume require explicit support.

`submit` and `finalResult` must be `supported`, and real `content.text` must be `true`, before a Provider becomes available. A denied submit/finalResult is terminal as `operation-denied` for strict, preferred and the current taskAgent candidate; preferred denial reports `preferredAgentStatus: denied` with `fallbackUsed: false`. Unsupported/unknown operations and `text: false` remain ordinary unavailable outcomes. Other operations also require `supported` before becoming positive capabilities. Real content uses booleans: true/false map directly and an unknown value stays null. Image input can come from `content.image`; execution tool support must be declared under Routing `agents[].capabilities.tools` and is not inferred from text support.

Unknown external effort remains `null` and rejects a requested effort as `effort-unknown`; explicit `effort: false` produces `effort-unsupported`. Unknown dynamic-model support is similarly distinct as `explicit-model-unknown`. Effort lists are bounded, validated and intersected; `true` is a wildcard input and `false` always wins.

`localOnly` checks `inferenceLocation`, independently of CLI `executionLocation`. Conflicting configured/discovered locations become unknown and fail localOnly; unknown execution remains null. Configured `workspaces` are the support and authorization ceiling, and discovery can only shrink them. Duplicate provider IDs, duplicate normalized discovery keys and provider/runtime/protocol mismatches fail closed. Discovery and model authorization are checked again after asynchronous lookups.

For a native Agent decision, the existing route eligibility, V1/Jev and V2 selection path remains authoritative for the concrete model. Agent preselection defers native tools/images/context/effort metadata checks to that existing `resolvePool` path, so runtime-only Host context and effort need no duplicate Routing declaration and are resolved once. Agent-terminal rejection, unresolved strictModel and closed taskAgent exhaustion still stop before metadata lookup. An unresolved strict model reports `unknown-model`, including with an empty route registry; a resolved strict target keeps its own rejection reason without being masked by another route. A null `route` and `agentRoute`, or any Host rejection, stops delegation.

In V1, retrieval, formatting and summary tasks start at the cheap tier, edits at mid, and planning, review and unknown tasks at frontier. Selection can move up to the first eligible higher tier. Configuration order breaks ties. An explicit `taskModel` pin overrides the tier rule entirely: a task mapped to a specific model resolves to that model whenever it remains eligible (authorized, capable, within context), and falls back to the tier rule when it is not. A strategy object instead selects the first candidate in the configured `candidates` order that satisfies the path's hard constraints; `priority` and `ranked` both use list order in V1. When all candidates are exhausted, `fallback: eligible` runs the existing tier engine over the remaining **enabled** pool (excluding the candidate keys, so a rejected or disabled candidate never re-enters), and `fallback: none` returns null and stops delegation. The decision record's `actualStrategy` states what actually happened: `priority` for any V1 list-order selection (even a configured `ranked`), `priority`/`ranked` for V2, and `tier` for an eligible pool-out — a legacy pin that misses its target is also recorded as `tier` with `fallbackUsed: true`. The fallback enum (`eligible`/`none`) is never used as an `actualStrategy`; `none` still records the attempted candidate strategy. With the default `respectHostAuthorization: true`, only host-authorized routes qualify for delegation; with `false`, every configured route qualifies (subject to capability and context checks). Runtime context capacity and configured limits are intersected. Unknown required capabilities disqualify a route. Declare tool support and local endpoint ownership explicitly. Runtime image modality declarations take precedence over a configured positive claim.

### Agent V2 shadow scoring

External Agent/model combinations use the existing V2 `scorePool` and `selectV2`, not a second ranking engine. Add optional declarations directly to an external Agent; they are policy priors rather than benchmark results and stay separate from execution capabilities:

```yaml
agents:
  - id: codex
    runtime: codex
    enabled: true
    providerId: codex
    provider: codex-native
    toolName: subagent_codex
    revision: agent-allocation-1
    scores: { review: 88, coding: 90, reasoning: 86, context: 85 }
    capabilities: { tools: true, contextWindow: 200000, operations: { effort: false } }
```

V1 does not read Agent evidence or score these candidates. V2 shadow adds an `agentShadow` comparison without changing the baseline or returned selection. In v2-active, Agent scoring remains shadow-only: an otherwise unbound request keeps its native V1/V2 winner, while an external strict/preferred/taskAgent baseline remains effective. There is no automatic promotion of a shadow proposal into the returned selection.

History keys include agentId, runtime, model, revision and task. Native provider/model history remains separate, and older records belong only to native DSH. Execution facts come only from optional bounded `agentExecutionEvidence.inspect` reads. Routing joins its latest owner verdict by recommendationId. Accepted/rework quality samples require a real completed execution, matching actual/recommended identity and known matching actualModel; recommendations, unknown models and mismatches do not learn. selectedModel never substitutes for unknown actualModel. Recent failures, latency and reliability feed the existing V2 components. Resume/context reuse contributes only when explicitly supported.

External or subscription candidates keep `costUsd: null` with unknown cost coverage/evidence. When non-token or unknown-cost candidates are compared with token-priced routes, the Agent shadow excludes the cost dimension and renormalizes quality, latency, reliability and preference, reporting `costComparable: false`. This does not change legacy native unknown-cost behavior.

Agent shadow replay uses `schemaVersion: 3` beside the existing native replay. It stores only pure candidates, request fields, profile and facts needed for reproduction, never summary/raw content. SchemaVersion 1/2 and unversioned records retain their existing replay paths. Missing, malformed or timed-out evidence leaves facts unknown and cannot turn into an active external fallback; cancellation and final authorization checks still apply.

### Try edit routing

`taskModel.edit` always takes precedence over `editModels` and never enters `editScope` inference. Without a `taskModel.edit`:

- **V1** continues to use `editModels` as the fixed routine/complex binding (a pin, or a strategy object with candidates/strategy/fallback).
- **V2** treats the *legacy* `editModels` pin as a soft `preferredEdit` score input, not a hard pin. A *strategy* object `editModels` is instead applied as a hard constraint in V2 comparison and active selection, exactly like a `taskModel` strategy.

The bundled `editModels` use the new strategy shape:

```yaml
editModels:
  routine:
    candidates: [deepseek-official/deepseek-flash, openrouter/openai/gpt-6.2-sol]
    strategy: priority
    fallback: eligible
  complex:
    candidates: [deepseek-official/deepseek-v4-pro, openrouter/openai/gpt-6.2-sol, openrouter-anthropic/anthropic/claude-sonnet-5.5]
    strategy: ranked
    fallback: eligible
```

Ask the lead agent to delegate an edit with a concrete summary. In V1 and the returned shadow result, "Fix a typo in the README" selects Flash and "Refactor across three modules and add regression tests" selects Pro by list order. With the bundled profiles and no endpoint history, the default complex V2 comparison/active ranking selects GPT instead. When an installation uses a legacy edit pin, V2 weighs that preference alongside quality and other components. The selector accepts an optional `editScope` of `routine` or `complex`. Without it, a small English/Chinese summary matcher recognizes cross-module changes and data migrations and otherwise chooses routine. It can misread negation or a documentation reference. The lead agent can supply scope explicitly in those cases.

The decision record includes scope, its source, the preferred model, the configured strategy/fallback, the actual strategy used, whether pool fallback ran, and per-candidate/pool rejection reasons alongside the recommendation after eligibility checks. If the preferred endpoint is unavailable, the configured fallback (or, for a legacy pin, the tier and optional Jev fallback) applies. These preferences apply only to delegated edits. An explicit `taskModel.edit` overrides both, including in installations that retain the old Flash pin. Remove that pin to try the split, or restore it to roll back.

Set `jev: true` to use the OpenRouter Decisions API when multiple eligible candidates share the chosen tier. Supply the `OPENROUTER_API_KEY` Desktop credential. A process environment key is used only if the credentials service is absent. This V1 request contains the task summary and candidate descriptions. The fixed Jev 1.14 decision model may choose an eligible candidate within five seconds. A missing key, error, invalid choice, or confidence below 0.7 falls back to configuration order. This threshold is an initial policy choice. Local-only tasks skip remote decisions. [Decisions API example](https://openrouter.ai/blog/insights/what-is-jev/)

## Stream behavior and privacy scope

Shadow observation forwards the original stream and evaluates the hypothetical route using the same metadata resolution, capability checks, tier floor and candidate ordering as active auxiliary routing. Metadata discovery may contact the configured adapter. The shadow selection itself makes no generation or Jev call. Ordinary turns use a hypothetical frontier floor as the operative choice; each row additionally records the hypothetical pick at every tier floor (`proposals.cheap`/`mid`/`frontier`), so the audit can answer which tier would have sufficed. Excluded purposes have no proposed model.

When enabled, active auxiliary routing handles session titles, compaction and timeline reports by default. An explicit `auxiliaryTiers` map replaces this list. Omit a purpose to keep its original model, or set its minimum tier to `cheap`, `mid` or `frontier`. Authorization reviews always retain the host's reviewer. A private child whose reviewer is outside the local allowlist receives a terminal error before dispatch.

The plugin retries another eligible route on HTTP 429 or 5xx only before forwarding the first chunk. Image-bearing requests have an unknown visual budget: they bypass active auxiliary routing and pass through to the original model unchanged (observed with null proposals), instead of failing; a linked private child's locality check still applies to the passthrough. Other auxiliary budgets use DSH token-meter message estimates, character estimates for system text, tool schemas and tool history, 25% input headroom and the requested output budget (4096 by default). These are heuristics and can underestimate tokenization on a specific model, particularly for Chinese. Child selection instead accepts the caller's estimated combined budget.

Local-only recommendations restrict their linked child's calls and nested selections to declared local routes. Unidentified sessions and unlinked children receive only local candidates for new plugin routing decisions. A lost or mismatched record for a tagged child also blocks original calls to undeclared or remote targets. Independent native delegations without the marker keep host control of ordinary calls. Configure the host separately for device-wide locality.

## Trace push

When Workflow Trace is enabled in `dsh-observability`, the selector pushes one
`routing.decided` event after it has persisted a recommendation decision. The
envelope uses `source: 'routing'` and `spanKind: 'routing.decision'`, and its
attributes are an explicit whitelist: `decisionId`, `recommendationId`,
`requestedModel`, `recommendedModel`, `mode`, and `reasonCode`. The task and
summary text stored in the routing audit record are never copied. `traceId` and
`spanId` stay empty for ingest to resolve from `sessionId`. The push is
best-effort — `ctx.get('workflowTrace')?.ingest(envelope)` runs inside a
`try`/`catch`, so a missing, throwing, or rejecting trace service never changes
routing behavior. See the [trace contract](../docs/trace-contract.md).

## Audit and verification

Routing uses SQLite through the DSH runtime's built-in `node:sqlite` module. Set `databasePath` in the model-routing plugin configuration to an absolute filename or a filename beginning with `~/`. The default is `~/.dsh/dsh-model-routing/routing.sqlite3`. For example, on macOS you can use `~/Library/Application Support/dsh-model-routing/routing.sqlite3`. Missing parent directories are created on first access. Changing the path opens the database at the new location. With a custom `logFile` and no explicit `databasePath`, the database uses that legacy filename plus `.sqlite3`.

When the new default file is missing and the previous default `.sqlite` database exists, the plugin initializes the `.sqlite3` file from a consistent SQLite snapshot, including committed WAL entries. Explicit database paths continue to take precedence.

On the first storage access, the plugin imports events from the configured `logFile` or `decisions.jsonl` in the default storage directory, falling back to the earlier `~/.dsh/model-routing/decisions.jsonl`. It preserves the source file. New events go directly to SQLite. Subsequent opens skip an unchanged source and rescan a changed source. Event IDs deduplicate repeated imports. Older records without IDs use a deterministic key derived from the source path, line number and content. Blank or malformed JSONL records are skipped. The owner state route exposes saved events in scope with pagination.

Each row has a unique ID and policy fingerprint. Shadow records capture the requested and hypothetical routes. Active auxiliary attempts share a logical ID and identify the actual adapter dispatch, outcome, elapsed time and available usage. Use `recommendationId` to join the selector decision, child start (including parent/child session IDs and initial route), model calls and turn outcomes. Use the session ID to distinguish multiple activations. DSH turn completion records operational status. Quality acceptance, external-provider activations, and actual billed costs require separate evidence. Keep the database available at the configured path when resuming linked sessions. A gateway may route an adapter request onward. Raw prompts and credentials are excluded; task summaries are stored truncated to 120 characters.

Run `npm test` for local regression checks, `node benchmark.js` to measure the selector, and `npm run replay -- /absolute/path/to/routing.sqlite3 static` to recompute saved decisions with learning disabled. For a Desktop smoke test, start with shadow enabled, send a normal message, and inspect the shadow decision through the owner read route. Configure two authorized routes, ask the lead agent to delegate a read-only task, then compare the selector result with the native subagent tool arguments. To evaluate savings, compare matched tasks against a fixed strong model and record first-pass success, total cost including retries, and elapsed time.
