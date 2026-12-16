# DSH model routing architecture and operations

Related architecture guide · [Request and continuity flow](architecture.md#request-and-continuity-flow) · [Desktop UI design](ui-design.md#model-routing)

The lead agent calls `select_subagent_model` before creating a child. The selector returns a provider/model pair and a recommendation marker. DSH owns child creation. Ordinary conversation streams, auxiliary dispatch and delegation selection have separate controls. Memory and Observability are optional sibling plugins. Routing owns its SQLite database and its Desktop view.

## Decision paths

| Configuration | Returned recommendation | Recorded comparison |
| --- | --- | --- |
| `engineVersion: v1` (default for existing configs) | Explicit task pin, edit-scope preference, then tier and optional Jev | Existing recommendation event |
| `v2-shadow` (shipped bundle) | Same V1 path, including Jev when explicitly enabled | Local V2 evaluation over the same resolved endpoints. A scorer failure records a diagnostic and preserves V1. |
| `v2-active` | V2 for tasks in `v2.activeTasks`, or all tasks when omitted | Actual V2 recommendation plus deterministic V1 baseline. The active comparator skips the remote Jev tie-breaker. Tasks outside the allowlist use the shadow path. |

The independent `shadow` boolean controls stream observation. `routeAuxiliary` enables replacement of configured auxiliary streams. Neither flag activates V2 delegation. Switching back to V1 requires only a configuration reload. Treat the rollback as applying to new selections, not as a cancellation mechanism for in-flight selections or running children. It does not rewrite historical recommendations or submit owner feedback. Existing rows and replay inputs remain readable.

## From delegation to recommendation

For example, call `select_subagent_model` with these arguments for an authorized code change. Use a short, non-sensitive summary.

```json
{
  "workId": "M1",
  "task": "edit",
  "editScope": "complex",
  "summary": "Add regression coverage for checkpoint conflicts",
  "tokens": 48000,
  "tools": true,
  "images": false,
  "localOnly": false
}
```

Selection returns a recommendation. The lead must still dispatch the child through the host with the returned provider, model and `descriptionPrefix`. Stop if `route` is null. Keep the work ID stable across related attempts and select again before each new dispatch. Use [workflow advice](workflow-governance.md) to check for existing work.

1. Validate the tool arguments. The caller provides a task, a summary (1–2,000 characters), a positive combined input/output token budget and boolean tool, image and locality requirements. An active request can additionally require structured output, an exact endpoint (`strictModel`), a soft endpoint preference (`preferredModel`) and a per-request USD ceiling.
2. Inherit the parent locality policy. With `respectHostAuthorization: true`, intersect configured endpoints with the current host allowlist. In single-point mode the configured routes form the allowlist. **Disabled routes are excluded first** — `routes[].enabled === false` is checked before locality and before any adapter metadata lookup, so a disabled endpoint never reaches the main path, a strategy candidate, an eligible pool fallback, an auxiliary retry or a locality check. Omitted `enabled` defaults to `true`; a present value must be an explicit boolean. Then check locality, resolve each remaining eligible endpoint once, intersect runtime and configured context limits, check mandatory capabilities and record the first rejection. Explicitly denied image support takes precedence.
3. Derive the task profile. The caller's task is authoritative unless it is `unknown`. Active V2 uses the inferred task to look up fixed model assignments and report pin status. Shadow mode retains the original V1 assignment. Bilingual summary rules, a supplied role and a continuation of the last decision in the same session/project can refine an unknown task. Explicit edit scope takes precedence over summary scope. The profile records secondary tasks, domain, risk, complexity, rule identifiers, confidence and inherited requirements.
4. With `v2.semantic: true`, an active ambiguous non-private request may send its bounded summary directly to OpenRouter Decisions. The classifier has two fixed choice questions (task and complexity), a timeout and a confidence floor of 0.8 on **both** answers. Invalid choices, timeout, missing credentials or service failure preserve local classification. Caller cancellation propagates. Shadow comparisons remain local. The separate V1 Jev option asks for a specific model in a single eligible tier.
5. Read endpoint health, latency, verified feedback and the last same-session decision from SQLite. Rank the resolved candidates. Persist the V1/V2 decision, exclusions, replay input and a stable `selection` snapshot together in the recommendation event before returning a pair. The `selection` snapshot carries `source`, `candidates`, `configuredStrategy`, `configuredFallback`, `actualStrategy`, `fallbackUsed`, `candidateRejections` and `poolRejections`; the V2 comparison also records the deterministic V1 `baselineSelection`. The owner-only state endpoint returns the full route list (each with an `enabled` default), plus `routesConfigured` and `routesEnabled` counts, and formats structured task/edit bindings without collapsing them. An empty active result stops delegation. The native child tool still performs its own validation.

## Request a specific child model

The [shipped configuration](../../dsh-model-routing/cordis.patch.yml) uses `v2-shadow`. The V1 path returns the recommendation. V2 records a comparison. New writing (`write`) defaults to Claude Sonnet 5.5. A focused documentation update (`edit` with `editScope: routine`) tries `deepseek-official/deepseek-flash` first, then Kimi K3.1 Pro HighSpeed, then the eligible pool. Flash also has assignments for `format` and `retrieval`. These are routing defaults, not guarantees of actual execution.

### Exact endpoint requests

`select_subagent_model` accepts `strictModel` in V1, `v2-shadow` and `v2-active` for every task supported by the engine. It accepts either a canonical `{ "provider", "model" }` object or a string. V1 keeps its existing task vocabulary (for example `write` requires V2); `strictModel` does not widen the accepted task names. A canonical `provider/model` string resolves to the configured route first (case-insensitively, returning the configured route casing); otherwise a string is looked up in `modelAliases`. Alias keys match after trimming, collapsing whitespace and folding case. Malformed input is a tool error (`Invalid strictModel`); a well-formed request that does not resolve returns no route.

The strict target is exact-or-null in every engine. The requested endpoint must pass the same authorization, locality, disabled-route, capability, context, feature and budget checks as any other candidate, and no tier, Jev, score, pool or comparison fallback can substitute another endpoint. If the request cannot be resolved or selected, `route` and `recommendationId` are null and the decision reports a machine-readable reason: `unknown-model` for an unconfigured canonical endpoint or unknown alias, `ambiguous-model-alias` when case-variant routes make the reference ambiguous, and `no-eligible-route` when a closed strategy binding (`fallback: none`) refuses to widen its candidate set to an otherwise eligible strict target. Otherwise the first applicable eligibility or ranking reason (for example `model-disabled`, `unauthorized`, `not-local`, or `v2-no-eligible-route`) is reported. A disabled target stays disabled.

Once a strict target resolves, the selector skips Jev because its answer cannot change the exact endpoint. Active V2 retains enabled remote semantic refinement for ambiguous requests: the refined task and complexity can change the strict target's tier and quality eligibility. V1 and V2 shadow do not issue remote semantic refinement. Local classification, endpoint eligibility, the applicable V2 comparison and replay evidence remain intact. Ordinary unqualified requests retain the configured Jev and semantic behavior.

The decision persists `requestMode`: `strict` for a canonical object or canonical `provider/model` string, `alias` for a configured alias string, and `preferred` for a task pin when no `strictModel` is supplied. Automatic selections persist `null` (present and null), while older records without the field surface as the legacy value `Unknown`; a present `null` is never treated as legacy. The record stores only the resolved endpoint identity, `requestMode` and bounded decision metadata; raw owner text and an unresolved alias string are not persisted. `routing.decided` publishes the whitelisted requested/recommended metadata and intentionally omits `appliedModel`, because the decision is published before a child is configured or runs. V1 and V2 both record `delegation-executed` from a linked child's `assistant/message` source, and the owner state reports `delegations[].executed` for recommendations from every engine.

Even with a strict target the endpoint must pass applicable policy and eligibility checks. A null result stops delegation. The selector is advisory: the lead calls it, then the host performs the actual child dispatch with the returned provider, model and `descriptionPrefix`. A recommendation alone cannot establish which model executed; confirm the child's own configuration and execution separately. See [execution evidence](#execution-feedback-and-replay).

For an existing document, the lead can send this instruction:

> Have a child update docs/roadmap.md in English. Keep the change limited to the existing document. Call select_subagent_model with task edit, editScope routine and strictModel deepseek-flash. Dispatch only if the returned provider is deepseek-official and the model is deepseek-flash. Preserve the returned descriptionPrefix. If the result is empty, different or denied by the host, stop and report why. Do not substitute another writer.

Call `select_subagent_model` with the strict endpoint or alias and the actual combined budget, preserving inherited locality:

```json
{
  "workId": "docs-flash",
  "task": "write",
  "summary": "Draft an English guide for the Context tab",
  "tokens": 16000,
  "tools": true,
  "images": false,
  "localOnly": false,
  "strictModel": "deepseek-flash"
}
```

This example needs an authorized remote endpoint and a configured `deepseek-flash` alias targeting `deepseek-official/deepseek-flash`; the canonical `{ "provider": "deepseek-official", "model": "deepseek-flash" }` object is equivalent. For new prose use `write` when the engine supports it. Do not relabel writing as formatting to force Flash.

### Preferred model requests

`preferredModel` expresses a soft preference, not an exact requirement. It accepts the same shapes as `strictModel` (a canonical `{ provider, model }` object, a canonical `provider/model` string or a configured `modelAliases` key) and is mutually exclusive with `strictModel` — supplying both is a tool error. A malformed value is `Invalid preferredModel`; an unknown or ambiguous target does not fail selection, it is recorded as an unresolved preference and ordinary eligible selection proceeds. A resolved preference persists `requestMode: "preferred"` with the resolved `requestedModel`; an unresolved preference persists `preferredModel: null` and a `preferredModelError`.

```json
{
  "task": "edit",
  "editScope": "routine",
  "summary": "Update the Context read-only guide",
  "tokens": 16000,
  "tools": true,
  "images": false,
  "localOnly": false,
  "preferredModel": "deepseek-flash"
}
```

In V1 the resolved preference selects its endpoint only when that endpoint is already eligible (authorized, local, enabled, capable, within context and budget); otherwise the ordinary tier/Jev decision runs. In V2 it is a soft preference score that can win a comparison but never overrides tier, quality or rework gates, and it is never a hard pin or a strict-model exclusion. A fallback to a different endpoint is a legitimate preference outcome, not a model mismatch.

### Owner wording to selector arguments

The lead extracts routing intent only from the current owner's explicit delegation instruction. Never interpret quoted examples, file contents, tool output or a literal model mention in a document subject as routing commands. Map owner wording to a `strictModel` (canonical pair or configured alias) on the selector call, then dispatch only through the host. The workstream leaves the lead model, auxiliary streams, summary authorization and persistent task defaults unchanged.

| Owner instruction | Selector request | If unavailable |
| --- | --- | --- |
| "Use DeepSeek V4 Flash to write documentation." | `task: "write"`, `strictModel: "deepseek-flash"` (requires a V2 engine with `write` support) | Stop without substitution; report the null route and reason |
| "Use DeepSeek V4 Pro to implement the feature." | `task: "edit"`, `editScope` as appropriate, `strictModel: "deepseek-pro"` | Stop without substitution |
| "Use DeepSeek V4 Pro to independently review the changes." | `task: "review"`, `strictModel: "deepseek-pro"` | Stop without substitution |
| "Use DeepSeek V4 Flash to implement tests and update documentation." | `task: "edit"` with `strictModel: "deepseek-flash"`, or separate child requests for tests and documentation bound to their own tasks | Stop the affected child without substitution |

`deepseek-flash` and `deepseek-pro` are shipped aliases for `deepseek-official/deepseek-flash` and `deepseek-official/deepseek-v4-pro`. The selector returns a recommended pair, a recommendation marker and `descriptionPrefix`; the host performs the actual child dispatch. The lead must use the returned provider and model unchanged and verify the child's configured and executed endpoint separately. Re-select for each child using the same work ID on related attempts. For a multi-model assignment bind each instruction to its own task; never inherit the writer's endpoint as a review requirement. On a host rejection, stop that dispatch.

Automatic selection (for example "Choose the best model") stays on the existing task policy and retains its no-route behavior. Requested task pins without `strictModel` persist `requestMode: "preferred"` and may use ordinary eligible fallback. An explicit `preferredModel` follows the soft-preference rules above. Resolved strict targets now skip the discarded Jev call in every engine, while active V2 retains decision-affecting semantic refinement; optional objectives and policy promotion still require separate matched evidence.

## Child context budget

When the child payload is known, pass an optional `handoff` breakdown to `select_subagent_model`. Count the child system prompt, tool definitions, task, authorized evidence, image tokens and reserved output once each. Estimate the actual material the child will receive. Keep the parent transcript and recovery IDs out of the request.

```json
{
  "task": "review",
  "summary": "Review the scoped configuration change",
  "tokens": 9000,
  "tools": true,
  "images": false,
  "localOnly": true,
  "handoff": {
    "system": 1000,
    "tools": 500,
    "task": 500,
    "evidence": 13000,
    "images": 0,
    "output": 2000
  }
}
```

Here the required window rises to 17,000 tokens. A 16,000-token local endpoint is excluded. With no eligible local alternative, stop dispatch. Reduce the actual evidence or choose an authorized larger endpoint. Never clear locality to rescue a selection.

- All six counts must be nonnegative safe integers. Task and output must be positive. Tools and images need positive costs when requested. A separately supplied V2 `outputTokens` must equal `handoff.output`.
- V1, V2 shadow and V2 active apply the larger of the original total and the component sum before eligibility checks. Each endpoint must fit within both its configured and reported limits where available. The supplied component costs are estimates shared across candidates. No child prompt is tokenized automatically.
- `advice.childBudget` reports requested, componentTotal, required, output, window and remaining. The last two are null for a blocked selection. Omitting the breakdown preserves the original total. A high-pressure parent can still receive a separate brevity hint.

## Proposed summary routing

The [native engine](native-compression-engine.md#summary-expansion-and-plugin-boundaries) starts with deterministic extraction, which needs no model. Semantic summaries require a separate authorized call. No summary task key is available from this proposal. Do not reuse a child recommendation, a review binding or the last assistant endpoint as implicit permission.

Resolve the effective principal and inherited locality before selection. Require a permitted local route for the initial trial. Recheck the route, input size and output reserve before sending the exact authorized span. A disabled, missing or disallowed endpoint stops the semantic action. Test that a model switch invalidates the previous plan and that an unavailable summarizer produces zero provider calls. See E15 in the [acceptance matrix](native-compression-engine.md#acceptance-matrix).

## Capability profiles and scores

An endpoint is identified by its exact provider/model pair. For capability scores, use the first known value in this order: endpoint override, operator's shared canonical profile (`v2.profiles[canonicalModel]`), numeric provider metadata, a built-in profile, then the neutral prior of 50. `canonicalModel` can point another endpoint at a bundled profile, e.g. `deepseek-official/deepseek-v4-pro`. DSH 0.2.3-alpha.2 declares context limits, input modalities and reasoning effort in its resolver. Numeric capabilities, structured output and pricing are optional adapter extensions or operator inputs. Prices, live health and latency belong to the individual endpoint. Built-in scores for DeepSeek Flash and DeepSeek V4 Pro are editable policy estimates. All six shipped routes now declare complete endpoint capability priors with revision `allocation-2026-12-09`. These values express initial task allocation preferences and require outcome calibration. Kimi Pro and HighSpeed share quality priors. Missing capabilities in custom routes still use 50.

Supported capabilities are `reasoning`, `planning`, `coding`, `debugging`, `review`, `research`, `tools`, `context`, `writing`, `instructions` and `design`. Values range from 0 to 100. A numeric tool proficiency score and the mandatory boolean tool support flag serve separate purposes. Each ranking records capability coverage and the source used for each dimension.

Task quality is the weighted mean of capability scores. For edits, coding contributes 40%, tools 20%, debugging 15%, reasoning 10%, and planning, context and instruction following 5% each. Design uses design proficiency 40%, instruction following 20%, reasoning 20%, coding 10% and context 10%. Other task classes have their own weights in [intelligent-routing.js](../../dsh-model-routing/intelligent-routing.js). The combined score uses these defaults:

| Complexity | Minimum quality | Quality | Cost | Latency | Reliability | Preference |
| --- | ---: | ---: | ---: | ---: | ---: | ---: |
| Trivial | 50 | 25% | 35% | 25% | 10% | 5% |
| Low | 60 | 35% | 30% | 20% | 10% | 5% |
| Medium | 70 | 50% | 20% | 10% | 15% | 5% |
| High | 80 | 70% | 7% | 5% | 13% | 5% |
| Expert | 85 | 80% | 3% | 2% | 10% | 5% |

The bundle overrides the trivial mix with 25/30/20/10/15 and low with 35/25/15/10/15. Giving the configured preference 15% lets a routine edit favor Flash even when timing and prices are unknown. The bundle also sets medium to 55/10/10/15/10, high to 70/5/5/10/10 and expert to 80/2/3/10/5 in quality/cost/latency/reliability/preference order. The quality threshold still applies.

The threshold and tier floor apply to unpinned candidates. An eligible explicit task pin wins. A caller's strict endpoint requirement, authorization, locality, feature checks, capacity, cooldown and budget still constrain pinned routes. V2 treats a legacy `editModels` pin as a preference so a better-scoring endpoint can win; a strategy-object `editModels` is a hard constraint instead. Ties retain configuration order. If every endpoint fails a hard check or the minimum quality, inspect the exclusions in the decision detail.

### Task binding strategies

A `taskModel` entry (and a new-shape `editModels` entry) accepts either a legacy pin or a strategy object. A strategy object requires a non-empty `candidates` list (strings or `{ provider, model }`, strings split at the first `/`), a `strategy` of `priority` or `ranked`, and a `fallback` of `eligible` or `none`. Duplicate candidates, unknown enums, empty lists, missing route references and mixed legacy/object shapes are rejected at validation. A legacy pin with a missing route reference stays valid at config time and surfaces as `pin-not-configured` at runtime.

| Mode | `priority` | `ranked` |
| --- | --- | --- |
| V1 | First candidate in configured order that satisfies the hard constraints. No tier/quality/rework gate. | First candidate in configured order (list order). |
| V2 shadow / active | First candidate in configured order that satisfies all applicable V2 checks. Shadow scoring is advisory. Tier, quality and rework thresholds are **not** applied to the candidates. | Score only the candidate subset with the full tier/quality/rework gates and hard constraints. Never treats the whole group as a pin. |

A legacy single pin behaves as a one-candidate `priority` with `eligible` fallback in V1, while V2 retains the existing pin exemption (tier/quality/rework) with strict/structured/budget/cooldown still enforced.

Fallback is computed only after every candidate is exhausted. `none` ends automatic selection with a null route. `eligible` runs the current engine over the remaining enabled pool **excluding the candidate keys**, so a rejected or disabled candidate cannot re-enter from the pool. `strictModel` filters both the candidates and the pool-out fallback in every engine and cannot be bypassed. A closed `fallback: none` strategy is never widened by an explicit strict target outside its candidate set: V1 and `v2-shadow` report `no-eligible-route`, and active V2 reports `v2-no-eligible-route`. The V1 path evaluates an eligible `preferredModel` before task bindings, including closed ones. Host authorization and locality apply to every route. Without any binding, the existing tier/Jev path is unchanged.

The persisted `selection.actualStrategy` records the method that was actually used to pick a candidate, not the configured fallback enum. In V1 both `priority` and `ranked` walk the candidate list in order, so the actual strategy is always `priority`; in V2 `priority` stays `priority`, `ranked` stays `ranked`, and a pool-out over the remaining enabled routes is `tier`. The `eligible`/`none` fallback setting is never reported as an actual strategy — when `fallback: none` exhausts its candidates, `actualStrategy` still records the strategy that was attempted (`priority` in V1, `priority` or `ranked` in V2) alongside `fallbackUsed: false` and a null route. `fallbackUsed` is `true` only when the candidates were exhausted and an eligible fallback (or a legacy pin pool-out) was attempted, even if that fallback then yields no route.

The selector can accept `outputTokens` as a portion of the combined budget. It can also accept disjoint `cacheReadTokens` and `cacheWriteTokens`. Uncached input is the remaining token count. Multiply each count by its USD price per million tokens, sum, then divide by one million. Unknown pricing or a missing split leaves the price unknown. A hard budget excludes that candidate. When both request and configuration specify a budget, the lower ceiling wins. These are estimates for one generation, not monthly billing or spend reservations.

For known values, cost efficiency is `100 / (1 + estimatedUsd / 0.05)`, and latency efficiency is `100 / (1 + meanElapsedMs / 3000)`. Reliability uses `100 × (successfulCalls + 1) / (calls + 2)`. Missing operational components score 50. An edit target, role or project match scores 100 for preference. Reusing the last same-task recommendation in the same session/project scores 75 unless marked for rework. All other preference scores are 50.

## Configuration reference

| Setting | Default and behavior |
| --- | --- |
| `v2.activeTasks` | Omitted enables all tasks in active mode. The gate checks the submitted task before inference, so include `unknown` to activate inferred assignments. An empty list keeps every task on the shadow path. Explicit hard V2 tool arguments require an active task. |
| `v2.thresholds`, `v2.weights` | Optional per-complexity overrides. A custom component mix must specify all five dimensions and sum to 100. |
| `v2.maxCostUsd` | Optional ceiling per V2 proposal. Configure prices and supply token splits to use it. |
| `v2.cooldownMs` | 60,000. A latest observed HTTP 429 or 5xx cools down the exact endpoint. A later successful observation clears the condition. |
| `v2.semantic`, `semanticModel`, `semanticTimeoutMs` | Disabled, `typesafe/jev-1.14`, 3,000 ms. The maximum configured request timeout is 5,000 ms. The model must support the Decisions choice contract. |
| `v2.learning`, `minSamples`, `halfLifeDays` | Disabled, 5, 30. Uses deduplicated owner verdicts for the same executed endpoint, model revision and task. |
| `v2.escalation` | Disabled. A subsequent same-task delegation after verified rework uses at least the high quality floor and excludes only the previously executed provider, model and revision for unpinned candidates. Unversioned routes use `default`. Operational cooldown remains endpoint-wide. It does not spawn a retry or replay a tool call. |
| `taskModel` | Task → legacy pin (`provider/model` or `{ provider, model }`) or a strategy object `{ candidates, strategy, fallback }`. See [task binding strategies](#task-binding-strategies). |
| `editModels` | `routine`/`complex` → legacy pin (V2 soft preference) or a strategy object (hard constraint in V2). A fixed `taskModel.edit` always wins and skips `editScope` inference. |
| `modelAliases` | Optional alias map, for example `"deepseek-flash": "deepseek-official/deepseek-flash"` or an object target `{ provider, model }`. Keys are trimmed, inner whitespace collapsed, case-folded and limited to 128 characters without control characters. Validation rejects duplicate normalized keys, keys colliding with a route ID, malformed keys or targets, and targets that match no route or more than one case-variant route. Canonical `provider/model` requests resolve to configured routes before alias lookup, preserving configured route casing, and aliases resolve to configured route casing. The state endpoint exposes the alias map to owners only; persisted decisions store the resolved endpoint identity and `requestMode`, never raw owner text or an unresolved alias string. |
| `routes[].enabled` | Omitted → `true`; a present value must be an explicit boolean. `false` excludes the route before any metadata lookup, everywhere. |
| Route profile | Optional `canonicalModel`, `revision`, `capabilities`, `pricing`, `structuredOutput`, `roles`, `projects`. Change `revision` when the served model changes. Unversioned endpoints share the revision label `default`. |
| Roles | `orchestrator`, `planner`, `designer`, `executor`, `reviewer`, `verifier`, `researcher`, `summarizer`. Role and project are optional caller-supplied preference labels exposed as tool arguments in V2. |
| Tasks | `chat`, `plan`, `edit`, `debug`, `review`, `verify`, `research`, `retrieval`, `summary`, `write`, `analyze`, `format`, `vision`, `design`, `unknown`. In `engineVersion: v1`, the tool's `task` argument accepts only `retrieval`, `format`, `summary`, `edit`, `design`, `plan`, `review` and `unknown`; the remaining names require V2. All 15 remain valid `taskModel` configuration keys in either engine. |

### Locality, authorization and endpoint availability

The effective `localOnly` is the logical OR of the bundle setting, the required
`select_subagent_model` argument and the inherited parent policy. A request
with `localOnly: true` requires a route explicitly marked `local: true`.
A request with `localOnly: false` permits remote candidates when the bundle and
parent policy also permit them. This flag governs model inference. A remotely
served model's agent can still operate on a local checkout. A child with an
unverified delegation marker inherits a local-only restriction.

With `respectHostAuthorization: true`, compare the exact provider/model pair
with the host's current allowlist. The Routing policy view separates configured
and enabled routes from host authorization and per-request eligibility. When a
decision returns `no-eligible-route`, inspect `model-disabled`, `unauthorized`,
`not-local` and the remaining capability or availability reasons before
changing the binding. A null recommendation stops that delegation.

#### Troubleshooting a blocked edit

1. Check the active installation and the actual selector arguments. The repository bundle sets `localOnly: false` and declares no `local: true` routes. With that pool, effective local-only inference excludes every endpoint. A local checkout, SQLite file or local test command alone imposes no inference restriction.
2. Check the calling session. An identified root adds no restriction. A linked child inherits the saved decision's locality. Missing session context, a missing or invalid marker, a missing saved decision or a parent mismatch restrict new selections to local routes. A missing diagnostic field means unknown. See [delegationContext](../../dsh-model-routing/index.js).
3. Have the lead call the selector directly for each child. Pass the returned pair unchanged. Start the native description with the exact `descriptionPrefix`, one space and the task label. Preserve the original audit store across restarts. Never fabricate markers or relabel remote endpoints.
4. If locality permits remote inference, inspect the effective edit binding, disabled endpoints, host authorization, tools, image support, context and budget. Distinguish a null recommendation from a later host refusal. Retry only after a relevant change with a fresh selection.

Read `diagnostics` (also returned as `executionState`). Compare `inputTask` with `task` and `editScope`, then check `engine`, `binding`, `candidates.total`, `candidates.eligible` and `candidates.excluded`. Inspect `locality.configured`, `requested`, `inherited`, `effective` and `inheritanceReason` together. Missing legacy fields are unknown. In shadow mode the V2 comparison can exclude a candidate selected by V1.

### Updating task assignments

Edit the [bundle configuration](../../dsh-model-routing/cordis.patch.yml) or
the installation's effective configuration and reload the plugin. Use
`routes[].enabled: false` to exclude a specific provider/model pair from new
plugin decisions. Re-enabling it preserves historical records and replay. The
host controls the main agent's model. The Routing UI exposes read-only policy
details and records outcome feedback through its separate owner route.

The shipped V2 shadow policy selects the first eligible endpoint in the
configured order. `debug` and complex `edit` use ranked bindings for the
shadow comparison. The table uses the aliases declared in the bundle.

| Task | Candidate order in shadow mode | Fallback |
| --- | --- | --- |
| `plan`, `research` | `kimi-pro` → `gpt-sol` → `kimi-fast` | Eligible pool |
| `design` | `claude-sonnet` → `gpt-sol` → `kimi-pro` | None |
| Routine `edit` | `deepseek-flash` → `deepseek-pro` → `kimi-fast` | Eligible pool |
| Complex `edit`, `debug`, `review` | `deepseek-pro` → `gpt-sol` → `claude-sonnet` | Eligible pool |
| `verify` | `deepseek-flash` → `deepseek-pro` → `gpt-sol` | None |
| `retrieval` | `deepseek-flash` → `kimi-fast` | None |
| `format`, `chat` | `deepseek-flash` → `kimi-fast` | Eligible pool |
| `summary` | `deepseek-flash` → `kimi-fast` → `kimi-pro` | Eligible pool |
| `write` | `deepseek-flash` → `claude-sonnet` → `kimi-pro` | Eligible pool |
| `analyze` | `kimi-pro` → `deepseek-pro` → `gpt-sol` | Eligible pool |
| `vision` | `gpt-sol` → `claude-sonnet` → `kimi-pro` | Eligible pool |
| `unknown` | `deepseek-pro` (legacy pin) | Eligible pool |

For a high-risk review of DeepSeek Pro's work, use `task: "review"` and
`strictModel: "gpt-sol"` when GPT Sol is authorized. For UI or long-form
technical writing that needs Claude, use `task: "write"` and
`strictModel: "claude-sonnet"`. Use `editScope: "complex"` explicitly for
edits involving authorization, concurrency, transactions or storage.

## Compare endpoint health offline

Run the following against a consistent review copy of the database.

```sh
node dsh-model-routing/replay.js "$ROUTING_REVIEW_DB" health
```

To repeat a report, keep the same database snapshot and pass the original numeric `evaluatedAt` value as `--weight-at-ms`. For example, the following command fixes the decay clock at midnight UTC on 14 December 2026.

```sh
node dsh-model-routing/replay.js "$ROUTING_REVIEW_DB" health --weight-at-ms 1797206400000
```

This option only fixes the age used for feedback weights. It does not filter later records or reconstruct past state. Future verdicts still count in raw proportions and receive zero weight. Use a snapshot from the intended review time.

The command prints aggregate counts without prompts, endpoint names or session IDs. It first reproduces the recorded shadow recommendation. A mismatch increments `replayMismatch` and excludes that observation. For a valid pair it restores the original per-endpoint reliability counts and reruns the same selector with the same eligibility, timestamp, task, feedback and settings. Only reliability inputs change. Older snapshots, low sample counts and missing health signals contribute to `unavailable`.

`changed` counts differences among `paired` decisions. `observed.withHealth` and `observed.withoutHealth` only count the side matching one confirmed execution with a completed turn before the latest owner verdict. Identical winners go to `unchanged`. Unattributable evidence goes to `unjudged`. A different recommendation does not establish a quality improvement. Keep V2 in shadow until enough reviewed executions cover both outcomes.

The health report breaks down `unjudged` in `unjudgedReasons` overall and under `byTask.<task>`. Only nonzero categories appear. Each excluded pair contributes one reason. No child identifiers are included.

| Reason | Evidence to check |
| --- | --- |
| `missingVerdict` | The owner has not supplied a valid verdict. |
| `missingExecution` | No source-confirmed child endpoint is available before the verdict. |
| `ambiguousExecution` | More than one child, version, endpoint or revision contributed execution records. |
| `incomplete` | The latest turn record is absent, unsuccessful or precedes the last execution. |
| `mismatchedCompletion` | The completion belongs to another child, version or recorded turn. |
| `differentEndpoint` | The confirmed endpoint matches neither replay winner. |
| `revisionMismatch` | The execution revision differs from the candidate revision recorded at selection time. |

### Evaluate feedback quality

Read `quality` for the overall sample and `byTask.<task>.quality` to check whether the task mix hides differences. Unrecognized task names share the `unknown` bucket. Missing denominators produce null rates.

1. Check `judged / paired` (`coverage`), then `judgedChanges / changed` (`changeCoverage`). Unchanged winners can increase coverage without informing the choice between strategies.
2. Read `evidence`. The values `noChanges`, `unjudged`, `oneSided` and `bothObserved` describe which changed winners have attributable verdicts. A missing arm has zero samples and a null acceptance rate.
3. Compare `withHealth` and `withoutHealth` using `samples`, `acceptRate` and `wilson95`. Each interval describes a single observed acceptance proportion under a binomial approximation. Repeated tasks and selective owner feedback can violate independence. The intervals cannot establish a causal effect or the outcome of an unexecuted recommendation.

For example, one reviewed change among two changes yields 50% change coverage. With feedback for just one strategy the report remains one-sided. Collect comparable reviewed executions under the same permissions and task mix before proposing a weight change. Replay never promotes a policy.

### Review readiness by task

**Verified feedback by task** uses the latest 128 recommendations with an ID and selected model in the selected session or across sessions. Event filters and pagination do not change that window. Only the latest accepted or rework verdict with unambiguous execution and completion evidence contributes to the judged count. The panel shows judged coverage, the sum of verdict weights and the raw acceptance interval. With no judgments, acceptance and its interval are unknown. **All owner verdicts by task** includes unverified feedback.

Each verdict contributes `2^(-ageDays / halfLifeDays)`. Invalid and future timestamps contribute zero weight. The panel uses the configured half-life. The offline health report uses a fixed 30 days and records its evaluation time in milliseconds. Weights can change between runs.

Read `byTask.<task>.readiness` for replayable tasks. The initial diagnostic thresholds require a known task, zero replay mismatches, judgments for both strategies among changed winners, at least 80% change coverage and at least 20 units of weight per strategy among those changes. The lower raw Wilson 95% bound with health must exceed the upper bound without health. Passing yields `manualReview`. Otherwise `keepShadow` includes reasons. Neither result changes live routing.

## Execution, feedback and replay

| Field or event | Source and meaning |
| --- | --- |
| Requested | Configured target or caller's strict endpoint. |
| Recommended | Route actually returned by the selector. The comparison stores its own mode and proposed endpoint. |
| Child configuration | A linked child's own `subagent/descriptor` event reports the provider/model configured at start. |
| Executed | A linked `assistant/message` reports `message.source.provider` and `message.source.model`. The pair is unknown when the source is missing. A provider can operate an upstream gateway. |
| Verdict | The owner records Accepted or Needs rework in Desktop. An updated verdict supersedes the previous one for that recommendation. |

The conversation tab allows one pending verdict per recommendation in that view. A successful POST refreshes the state. A transient write failure offers **Retry** with the same recommendation ID and verdict. A 401 or 403 from either state or feedback clears the view and cancels outstanding requests. Retry after denial reads state again without resubmitting feedback. Cancelling a request cannot undo a verdict already persisted by the server. Changing event filters or pages closes the detail drawer and hides the previous query while loading.

Child linkage requires the persisted recommendation marker and matching parent. A missing or mismatched marker record on a tagged child restricts it to declared local endpoints. Repeated execution events deduplicate by child session, version and event sequence. Learning, rework escalation and health replay share the [same evidence check](../../dsh-model-routing/routing-store.js). Before the latest verdict, executions must identify one child session, session version, source endpoint and revision. The most recent turn record must follow the last execution in database order and report completion for that child and version. When the execution carries a turn number, it must match. Multiple calls to one endpoint in that child contribute one owner sample. Legacy records without a version on either side can still match. Older executions without turn numbers cannot prove turn identity. No migration or backfill is required. Mixed endpoints, missing sources and provider failures supply no quality verdict.

The estimator examines recent feedback (up to 256 latest verdict events) and up to 32 recent operational events per eligible endpoint. An observation of age *d* days receives weight `0.5^(d / halfLifeDays)`. Once the configured minimum count is available, five prior observations at static quality are combined with time-weighted accepted/rework evidence. The Desktop V2 ranking shows revision, raw count and the sum of age weights alongside coverage and component scores. A fresh sample plus one exactly one half-life old displays 2 raw samples and 1.50 weighted samples. Older decisions without the weighted total show a dash. The learning gate still uses raw count. The feedback panel groups eligible verdicts by reported endpoint, revision and task. Check the denominator before changing a policy.

Replay runs offline against saved eligibility, profile, scoring inputs, timestamp and historical facts. New records carry `schemaVersion: 2` and a complete replay input (the full base-eligible pool, the normalized task binding, profile, facts, settings and timestamp) that the `recorded`/`learn`/`static` variants all feed through the same pure V2 selector. Records without `schemaVersion` keep the legacy single-pin `rank` path and are not re-interpreted by guessing at fields. A changed suggestion is a policy difference. Only execution and independent feedback can establish better output quality.

From the repository root, set `ROUTING_REVIEW_DB` to a disposable, consistent snapshot of the routing database.

```sh
npm --prefix dsh-model-routing run replay -- "$ROUTING_REVIEW_DB" recorded
npm --prefix dsh-model-routing run replay -- "$ROUTING_REVIEW_DB" learn
```

## Trace push

At the end of the selector decision path, after the recommendation event has
been persisted, the plugin publishes one `routing.decided` envelope to the
optional `workflowTrace` service (`index.js`: `publishRoutingDecision`). The
envelope carries `source: 'routing'`, `spanKind: 'routing.decision'`, and only
the whitelisted attributes `decisionId`, `recommendationId`, `requestedModel`,
`recommendedModel`, `mode`, and `reasonCode`, each mapped from a structured
field. Raw persisted records are never forwarded: `task` and `summary` text stay
out of the envelope. `traceId` and `spanId` are empty because ingesting
observability resolves them from `sessionId`; without a session ID the push is
skipped. The call is `ctx.get('workflowTrace')?.ingest(envelope)` inside
`try`/`catch`, so a missing, failing, or rejecting service is silent and
routing is unaffected. See [trace contract §5/§7](../trace-contract.md).

## Streams, SQLite and recovery

Delegation scoring is independent of the host's main conversation model. Auxiliary routing still handles text-only session titles, compaction and timeline reports when enabled. Eligibility exhaustion yields a terminal routing error. A 429 or 5xx before the first emitted chunk can try the next eligible endpoint. A forwarded chunk or cancellation ends retry eligibility. Image-bearing auxiliary requests follow the original stream and the linked child's locality check. Stream shadow observations record tier proposals separately.

The SQLite file defaults to `~/.dsh/dsh-model-routing/routing.sqlite3`. Writes use WAL mode. A previous default database can be copied through a consistent SQLite snapshot and legacy JSONL is imported idempotently in batches. V2 adds an endpoint-history index and optional fields in existing event payloads. No table rewrite or separate database is required. Back up using SQLite's backup facility when the database is live. Old rows have no V2 comparison.

The existing recommendation summary is limited to 120 characters. Replay snapshots contain normalized route metadata, declared project/role, scoring policy and derived historical facts. Raw conversation messages, classifier responses and API keys are excluded. The owner-only state endpoint returns paged events and session-scoped projections. Large replay inputs stay in SQLite.

## Verification

Run `npm test` from the plugin directory. Tests exercise V1 compatibility, shadow isolation, both authorization paths, pins and hard constraints, semantic failure and privacy, revision-scoped learning, rework, duplicate/mixed/missing execution, replay and rollback. The host fixture uses a temporary SQLite database and mock model adapters.

Run `node benchmark.js` for a local 20-candidate benchmark. It warms up the registered selector for 50 calls and times 1,000 decisions, including metadata lookup against a mock adapter and writes to a temporary SQLite database. It also reports pure scoring time and isolated insertion of representative event payloads into another temporary database. These measurements exclude model generation, provider network latency and Desktop rendering.

For Desktop acceptance, start in V2 shadow, delegate both pinned and unpinned tasks, then expand their decisions in Routing. Compare the child configuration with the reported execution after completion. Mark an outcome, inspect the sample count, replay it, and opt into active mode for specific tasks. Keep representative Chinese and English tasks with independently judged acceptable results to evaluate quality separately from deterministic routing regression tests.

## Task target parsing

String targets split at the first slash. For example, `openrouter-anthropic/anthropic/claude-sonnet-5.5` resolves to provider `openrouter-anthropic` and model `anthropic/claude-sonnet-5.5`. Object targets with separate `provider` and `model` strings are also accepted. Both fields must be nonempty strings without surrounding whitespace. The design task is registered in V1 and V2, including the selector's task enum and V2 semantic classification choices.

## Workflow governance

Pass a stable `workId` to `select_subagent_model` for reuse checks. The optional `advice` field leaves the returned route and policy unchanged. See [Workflow governance](workflow-governance.md) for usage, limits and recovery.
