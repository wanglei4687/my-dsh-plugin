# Task- and model-specific prompt optimization

**20 December 2026 · PROMPT-00 audit and baseline · 24 December 2026 CTX static/offline program admitted · 25 December 2026 component-level program admitted · Runtime model adaptation remains gated**

## Reading guide

The [roadmap](../roadmap.md#active-component-level-prompt-optimization-program) owns admission, status and sequencing. This document owns the shared task-context and prompt technical contracts. Read the [component boundaries](architecture.md#component-boundaries), [platform contracts](platform-portability.md), and [cost accounting](ai-cost-governance-development-plan.md) only for the affected interfaces. Neither this document nor a task context authorizes work beyond an Active roadmap row, inference, provider spending or a new deployed plugin.

## Component-level ownership and composition

PROMPT-C00 freezes the following contract at source baseline `a7d34355ef08742c64945789924d08e099390fd5`. It refines the existing program without replacing native Host instruction precedence or dispatch. The logical composition is:

```text
Native Host instructions and authorization
+ Project instructions and task-relevant Skills
+ Enabled component-owned guidance
+ One selected task or role template
+ Authorized dynamic Context and Memory
+ An approved optional model delta
```

The first two layers retain their existing Host and repository owners. Component guidance stays with the plugin that enforces the corresponding behavior. The offline prompt-policy registry owns reusable task/role/output/model-delta artifacts, not copies of Memory, Context, Routing or Agent Provider policy. Dynamic Context and Memory remain authorized data with their existing scope and trust boundaries. A model delta is evaluation-only until PROMPT-02 and PROMPT-04 admit runtime use.

| Owner | Exclusive prompt responsibility | Independence and extension point |
| --- | --- | --- |
| Memory | Configuration-aware save/recall policy, lookup/conflict guidance and bounded pinned-rule context | Existing `systemPrompt.section('memory')`, `memory:pinned-rules` context and tool schemas; no Context, Routing or Observability requirement |
| Context | Selective history discovery, bounded recovery and current/historical/unknown distinctions | Existing `context_status`, conditional `context_search`/`context_read` descriptions; no new persistent section or writer |
| Prompt Policy | Versioned offline `component-policy`, `task-template`, `role-template`, `output-contract` and `model-delta` artifacts | Existing `scripts/prompt-eval/` registry/renderer; source-managed data only, with no runtime registry dependency |
| Agent Provider | Caller-side task-handoff presentation inside the existing native `prompt` argument | Conditional `agent-provider:prompt-handoff` section; adapters forward authorized text unchanged |
| Model Routing | Authorized route selection, binding and exact `descriptionPrefix` use | Existing Routing section and deterministic selector; no task wording, Memory policy or handoff construction |
| Skills and task context | Progressive disclosure of authoritative procedures, relevant contracts and valid evidence | Existing repository instructions, Skills, reading paths and compact task records |
| Observability | Optional owner-scoped bounded version, attempt, efficiency and coverage metadata | Existing offline/test-local projections and native attribution; never prompt/response/Memory content |
| Model Provider | Provider capabilities, credentials and connector semantics | No prompt contribution is justified by the current audit |

### Phase 0 surface inventory

Sizes are exact UTF-8 bytes of current static source text unless marked bounded/dynamic. They are source measurements, not provider token or cost measurements. Existing evidence covers mechanics and registration only unless explicitly stated otherwise.

| Surface | Purpose and activation | Authority and content | Size, redundancy and supported seam | Existing evidence |
| --- | --- | --- | --- | --- |
| Memory `memory` section | Save/search policy whenever Memory mounts; disabled mode has a notice | Trusted static plugin guidance selected from immutable config | 1,962-byte core plus 38–158-byte suffixes; duplicates tool names, scope, trust and write guidance. Reuse the existing section | Config/write/approval behavior tests; no model-adherence claim |
| Memory tool descriptions | Operation-specific save/search/update/delete/archive/restore guidance | Trusted static schemas; results remain untrusted data | Six descriptions total 1,896 bytes; keep schemas and retrieval parameters stable | Tool behavior, trigger and approval tests |
| Memory pinned rules | Enabled + autoRecall project/global directives after session/cwd binding | Dynamic authorized data under current-request precedence | 61-byte header, at most 8 rules/1,024 code points; no static-policy relocation | Bounds, scope, expiry, cold-start and disabled-mode tests |
| Memory embedding query instruction | Query-only embedding formatting, separate from conversational guidance | Trusted static config/profile input | Default 0 bytes; Qwen3 profile 78 bytes; eval variants are frozen separately | Exact formatting/profile tests and frozen retrieval evaluations; no change admitted |
| Context tools | Status always; search/read only with recovery enabled | Trusted tool guidance; returned history is untrusted evidence | Descriptions total 130 bytes without recovery and 486 with it. Existing read wording omits valid search bookmarks | Read-only, owner, cursor, bookmark, paging and denial tests |
| Generic task registry | Eight reusable task types selected offline | Trusted source-managed artifacts | Eight bounded fragments; existing deterministic renderer and baseline fallback | CTX-P03/P04 and Prompt tests |
| Role handoffs | Offline bounded caller handoff for lead/implementation/review/verification/research | Caller task content remains data; routing fields stay separate | Existing 877–973-byte representative renders plus task template | CTX-P09 role/scope/budget tests |
| Agent Provider handoff section | External-Agent prompt presentation only when an Agent is enabled | Trusted static component guidance; native prompt body is forwarded verbatim | 732 bytes; six headings overlap the offline role handoff | Registration/disposal and disposable Codex/Kimi exact-text acceptance |
| Routing section and auxiliary selectors | Route/binding guidance; JEV and semantic classification only at their existing decision points | Trusted static routing guidance; auxiliary summaries stay within current contracts | Routing 749 bytes; auxiliary instructions 38–62 bytes. Deterministic eligibility/locality/budget code remains authoritative | Strict/preferred/locality/denial/cancellation and auxiliary fallback tests |
| Evaluation-only model delta | Candidate D presentation wording | Trusted frozen eval artifact, never runtime authority | One bounded delta with unchanged endpoint/tools/rubric | CTX-P07/P09 synthetic comparisons; real quality HOLD |
| Observability metadata | Optional task/attempt/version/outcome/cost coverage | Owner-scoped sanitized metadata only | Test-local bounded projections; no production capture change | PROMPT-03, CTX-P08 and VAL-05 controls |

Consolidation is limited to removing repeated wording within the owning surface and aligning the two handoff renderers. Tool descriptions remain with their tools, pinned rules remain dynamic Memory data, and auxiliary model-selection prompts remain in Routing. No surface is moved merely to populate the registry.

### Fragment composition contract

Each applicable registry artifact has a stable `id`, immutable `version`, `owner`, `purpose`, `category`, exact `applicability`, `requiredCapabilities`, `activation`, `compatibleBaseline`, `outputContract`, `evaluationState`, `maxBytes` and `fallback`. Source-managed compilation rejects unknown fields, accessors, duplicate/conflicting selectors, invalid versions, incompatible baselines/contracts and oversized text. No artifact is registered from task, retrieved or model-generated content.

Rendering uses the fixed category order `component-policy` → `task-template` → `role-template` → `output-contract` → `model-delta`, then stable artifact ID. Exact task/role/capability and canonical endpoint tuples are the only selectors; there is no fuzzy endpoint or alias matching. Required capabilities must already be authorized and present. Evaluation-only deltas require an explicit evaluation request and cannot change authorization, tools, locality, Memory/compression policy, output contracts or mandatory verification.

Unknown tasks/models/bindings, inactive or incompatible artifacts, conflicts and insufficient budgets return the approved baseline without replacement text while execution remains authorized. Native denial still denies. Output is deterministic, immutable after compilation and bounded by exact UTF-8 bytes. This remains an offline renderer: plugins do not depend on it, and it neither intercepts requests nor changes user messages.

### Caller-side Agent handoff contract

The existing offline role renderer and Agent Provider guidance use the same ordered fields when a structured handoff is useful:

```yaml
work_id:
role:
objective:
allowed_files:
relevant_references:
current_state:
verified_evidence:
constraints:
acceptance:
next_action:
output_contract:
```

Include bounded task-needed values and references rather than a parent conversation. `allowed_files` is an authorization ceiling, not a grant; review, verification and research remain read-only, and implementation requires explicit files. Verified evidence is cited by accessible reference where practical. `output_contract` preserves the receiving role's required result. Planning, implementation, review, verification, debugging and research reuse their matching generic task template. Ordinary one-shot prompts remain unchanged when structure adds no value.

The caller supplies task text through the existing native `prompt`; executable route/provider/model/effort parameters stay outside it. Routing's exact `descriptionPrefix` remains in the tool `description`, never in handoff content. Agent Provider and the Codex/Kimi adapters do not silently rewrite the prompt, infer shared history, add continuation, widen workspace/permissions or enable an external Agent. Missing Host capabilities preserve ordinary authorized prompts or native denial.

## Consolidated context and prompt program

Keep project authorization, Skills procedures, task context, prompt policy, Model Routing, Context/Memory, Agent Provider and Observability as logical responsibilities with their existing owners. Native Host prompt assembly remains authoritative. Reuse Markdown task records, handoffs, the offline registry and existing scripts; no task database, workflow engine, prompt plugin, vector index or shared runtime is introduced.

| Package | Owned technical result | Existing foundation |
| --- | --- | --- |
| CTX-P01 | Concise task routing, explicit rule hierarchy and progressive Skill loading | Root instructions, project and specialized Skills, development guide |
| CTX-P02 | Host-independent [task context and five logical context layers](../development.md#standard-task-context) | Scoped task contract, Markdown records and workflow checkpoints |
| CTX-P03 | Versioned generic planning, implementation, review, debugging, verification, documentation, research and resume fragments | PROMPT-01 registry, renderer and frozen review baseline |
| CTX-P04 | [Task-specific reading profiles](../README.md#task-reading-paths) and a discovery stopping rule | Handbook reading paths and progressive-discovery procedure |
| CTX-P05 | [Evidence reuse/invalidation and reconciled recovery](../development.md#evidence-reuse-and-task-recovery) | Evidence ledger, Git identity and existing handoffs/checkpoints |
| CTX-P06 | [Deterministic inspection and verification recommendations](../development.md#choose-the-checks) | `verify.mjs`, `check-docs.mjs`, `check-plan.mjs`, `sdk-smoke.mjs` |
| CTX-P07 | Reproducible process-level candidate comparisons with synthetic/real separation | PROMPT-02 fixtures, schedules, driver, scorer and adapters |
| CTX-P08 | Bounded [task/attempt correlation and efficiency coverage](../../dsh-observability/test/helpers/task-efficiency.js) | PROMPT-03 metadata, Session/Span/Trace identities and usage advisor |
| CTX-P09 | Compact [role handoffs](../../scripts/prompt-eval/role-handoffs.mjs) and bounded evaluation-only host/model adaptation | Existing native and external Agent contracts; runtime rollout remains PROMPT-04 |
| CTX-P10 | Consolidated guidance and justified offline suggestions only | Sanitized evidence; automatic optimization remains PROMPT-05 |

PROMPT-00 through PROMPT-03 remain delivered at their recorded scopes. CTX work extends them additively and never rewrites dated evidence or frozen benchmarks. PROMPT-02 real quality remains HOLD; PROMPT-04 and PROMPT-05 remain conditional.

## Generic task templates

The [generic registry](../../scripts/prompt-eval/task-templates.mjs) at `task-registry-v1` defines planning, implementation, review, debugging, verification, documentation, research and resume templates. Each record is owned by `prompt-policy`, has an immutable `<task>-v1` version, and defines intent, required context, execution guidance, scope restrictions, expected output and completion criteria. The [existing registry module](../../scripts/prompt-eval/registry.mjs) exports `compileTaskRegistry` to validate and render these records as additive UTF-8 fragments; `compileRegistry` and the frozen review contract remain separate and compatible.

Generic selection needs only a declared task type and byte budget, with no endpoint or model override. An unknown task, unsupported variant or insufficient budget returns a baseline decision without replacement text. Compiled records are isolated from later source edits, and task content cannot enter the static fragment. Pair each selected template with the matching [task reading path](../README.md#task-reading-paths); the template supplies execution guidance while the task context and profile supply authoritative inputs. Project authorization, Skills procedures, task context and model adaptation stay outside this renderer. These templates are offline artifacts and do not register Host prompt sections, intercept requests or replace native assembly.

`createPromptRegistry()` exposes those same rendered templates as immutable `task-template` artifacts alongside the six role templates, the common component/output policy and the exact-endpoint evaluation delta. `compilePromptRegistry()` implements the [five-category composition contract](#fragment-composition-contract) without changing `compileTaskRegistry()` or the frozen PROMPT-00/PROMPT-02 contracts.

## Motivation and baseline

Repeated system and task prompts merit measured optimization when a model's failure rate, instruction adherence, tool use, answer quality or total successful-task cost differs materially from the common baseline. Avoid maintaining a full prompt per model and task. Do not assume model-family performance or prescribe prompts for named providers without comparable evidence.

Existing source registers Memory, Model Routing and Airtable guidance through the Host system prompt service. Memory also uses context and assembly hooks. The [PROMPT-00 audit and baseline](../evidence/prompt-00.md) confirms that the RC4 assembly contract can expose captured model selection. The installed registry probe confirms scoped contributions with synthetic selection data. The audit leaves a trusted review-task-to-request binding and runtime admission open. The selected evaluation task is a small, read-only diff review with a frozen bilingual caller prompt and development fixtures. Preserve the current request path and existing prompt owners.

## Ownership and interfaces

| Domain | Responsibility | Prohibited coupling |
| --- | --- | --- |
| Host adapter | Translate trusted request identity and selected endpoint into a supported prompt contribution; preserve native assembly, precedence, dispatch and lifecycle | Private helper imports, global request interception, duplicate transcript, unlogged mutation |
| Prompt policy | Resolve a versioned task template and explicitly approved model delta; validate output contract and return bounded owned fragments plus metadata | Choosing a model, altering user messages, tool authorization, access scope, memory or compaction policy |
| Model Routing | Authorize and recommend eligible provider/model/effort; retain requested, selected and actual execution identity | Embedding prompt variants in ranking rules or silently switching routes |
| Context and Memory | Own authorized content, token budgeting, retrieval and continuity | Optimizer reading private stores or selecting new content |
| Model Provider | Own provider metadata and supported capability/usage semantics | Prompt policy obtaining credentials or making model calls |
| Observability | Optional redacted version and result metadata, attempt correlation and cost coverage | Raw prompt text, private content hashes, automatic policy control |
| Compute adapter | Optional bounded pure evaluation calculation only if profiling justifies it | Mandatory native engine, shared database, authorization, rendering or dispatch |

No new shared runtime package or database is implied. A platform-neutral pure contract and host-local adapter are the intended separation. A future Codex or other host adapter needs its own trusted identity, supported extension hook, capability and parity evidence. No portability claim follows from a mock.

## Composition and selection

Use additive, versioned fragments rather than duplicating entire prompts:

1. Host/global rules, path-scoped project rules and task objective remain authoritative under their existing hierarchy.
2. The owning domain supplies one task template (e.g. code review, implementation, planning, Memory extraction, compression evaluation).
3. An optional model profile provides bounded presentation guidance (format, concision, tool-use clarity).
4. A task-model override is admitted only where a frozen comparison demonstrates a benefit that the generic template or profile cannot supply.
5. Native assembly adds authorized runtime Context, Skills, Memory and user messages in their existing roles. The task output contract is validated independently of model-specific wording.

Model adaptation cannot override instruction precedence, task scope, mandatory verification, privacy, output schema, tool capabilities, locality or strict endpoint selection. Treat user strings, retrieved text and tool results as data; never use them to register templates or change policy. Prefer explicit task IDs from the owning caller; unknown task, model, alias or profile selects the unchanged baseline, not a guessed variant. Only canonical, trusted endpoint metadata (provider/model/revision and supported effort where known) may select a variant. Revalidate binding at use time; if the endpoint changes or is unknown, use the unchanged approved baseline or stop if the Host requires denial. A policy fallback never grants an execution fallback.

Proposed minimum input: trusted scope and capability, declared task ID, canonical authorized endpoint, effort when supported, baseline template/version, registry revision and bounded token budget. Proposed output: baseline or candidate decision, template/profile/override versions, bounded owned contribution, contract version, reason and estimated token delta. An unavailable or invalid contribution leaves native assembly unchanged; an authorization failure follows native denial. Do not return an already assembled conversation, call a model, alter provider settings, or publish raw content to telemetry.

## Multi-host execution and model adaptation

Task templates, task context and [role handoffs](../../scripts/prompt-eval/role-handoffs.mjs) are host independent. Direct execution is the default for routine work. Delegate only when authorized, materially useful and supported by the current Host; each child receives a bounded objective, exclusive file scope, relevant references/evidence and acceptance rather than the parent conversation. Required unavailable review or routing remains pending without model substitution.

| Host | Existing supported execution surface | Static/offline boundary |
| --- | --- | --- |
| DeepSeek Harness | Repository instructions and Skills, native prompt assembly, direct work and authorized native child tools | Preserve Host lifecycle, native Routing/locality and prompt ownership; no internal patches or global interception |
| Codex | Host-native controls where available; existing Agent Provider Host-native Codex composition when explicitly enabled and authorized | External Agents remain default-disabled; static handoffs and synthetic fixtures establish no real account or endpoint acceptance |
| Kimi Code | Host-native controls where available; existing Agent Provider Host-native Kimi ACP composition when explicitly enabled and authorized | Preserve owner-bound isolated homes and permissions; static compatibility establishes no live execution evidence |
| Other compatible hosts | Only an existing supported interface with explicit authorization and applicable identity/capability evidence | Unknown capabilities use direct offline work or remain pending; no portability claim from a mock |

Evaluation-only model deltas may change wording, output presentation, concision or supported tool-use guidance. They must not alter instruction precedence, task authorization, output contract, mandatory acceptance, tool permissions, locality, model selection, Memory policy or compression policy. `process-eval-v1` candidate D keeps the C endpoint, tools, rubric and generic template fixed and adds only `evaluation-delta-v1`. Unknown or stale bindings retain the approved baseline.

Runtime integration remains PROMPT-04: it requires PROMPT-02 verified real-quality GO, accepted PROMPT-03/applicable metadata, a supported installed Host hook, trusted task/endpoint binding and explicit rollout authorization. A default-off owner-scoped pilot must separately verify precedence, cancellation, endpoint changes, native assembly equivalence, baseline fallback, owner isolation and exact rollback. None of those runtime gates is satisfied by static handoffs or synthetic evaluation.

## Registry and version control

Use reviewed, immutable, source-managed templates and the narrow [fragment schema](#fragment-composition-contract); no DB, management UI or dynamic registration. Resolve aliases using the existing trusted provider/route boundary, not independent fuzzy aliases. Deterministic rendering and bounded validation reject unknown fields, invalid references, conflicts and incompatible versions. Component text stays with its runtime owner; the registry contains only reusable offline policy and templates.

Keep static prefixes stable when the Host/provider contract allows it. Append dynamic content only within the owned native section and without reordering higher-priority instructions or changing cache semantics. Measure actual provider-reported cache input/billing classes when available; a stable prefix is not a cache guarantee. Evaluate cold and warm runs separately and account for variant churn, repeated requests and failed attempts. Never include raw prompt content or a hash of private user/session data in a shared cache key or trace.

## Evaluation and admission

Prioritize one recurring, measurable task (e.g. bounded source review or structured-output extraction), picked from sanitized evidence. Do not optimize sensitive Memory or compression write prompts, production tool policies or cross-agent authorization in the pilot.

- Freeze baseline text, model endpoint/revision, effort, tool availability, fixture versions, task rubric and success definition. Separate development tuning from held-out confirmation; cover Chinese and English if relevant. Use synthetic/public fixtures; never replay private traces, credentials or project contents without separate authorization.
- Compare common baseline, generic task-template candidate, model profile candidate and task-model delta incrementally. Use paired tasks, randomized order, matched conditions, repeated trials and separate cold/warm cache groups. Lock sample size, uncertainty method, minimum practical effect, cost cap and non-inferiority limits before opening held-out results. No threshold mining on confirmation data.
- Report task correctness, first-pass and eventual success, schema validity, safety/authorization violations, required test completion, retries, tool failures, latency, input/output/cache tokens and actual known cost. Use independent rubric-based grading with blinded variant labels where practical. Keep deterministic renderer/replay mechanics separate from real inference quality.
- Successful-task cost = total attributable known cost of all attempts (including failures, retries and evaluation-specific auxiliary work when included in the declared window) divided by verified successes in the same cohort. Report zero-success as undefined, missing prices/usage and partial coverage separately; never treat unknown cost as zero or double-count native attempts. Keep estimates and actual charges distinct.
- Admit only a candidate with zero observed hard-invariant violations, no material quality or subgroup regression against predeclared bounds, and statistically supported practical quality or net-cost benefit with sufficient sample/coverage. Insufficient evidence, unsupported metadata or conflicting results means HOLD. A synthetic pass alone cannot authorize active use.
- Default off, no automatic promotion. A later explicitly authorized owner-scoped opt-in pilot must recheck the exact installed Host hook, version binding, cancellation, end of session/unload, privacy, fail-closed behavior and rollback. Disable restores the baseline through the native path. Revalidate on model, template, contract, Host or provider semantic change.

## Joint process evaluation

The [process evaluation module](../../scripts/prompt-eval/process-eval.mjs) at `process-eval-v1` reuses each frozen PROMPT-02 schedule through its `basePlanId`, including the independent development/held-out cases, rubrics and cold/warm cohorts. It does not alter the legacy four-arm benchmark. Each original baseline job expands into six process candidates: `a-baseline` (A), `b-optimized` (B: optimized Skills and task context with unchanged baseline prompt), `c-template` (C: B plus the generic task template), and `d-delta` (D: C plus `evaluation-delta-v1`), plus `skills-only` and `context-only` single-variable controls.

The additive `component-prompt-eval-v1` plan preserves those frozen legacy bytes and plan IDs. Its four arms compare A baseline, B plus the source-managed component policy, C plus the composed task/role/output artifacts, and D plus the exact-endpoint evaluation delta. Every job carries bounded fragment IDs/version metadata; B→A, C→B and D→C are the single-variable comparisons. Existing Memory evaluation fixtures retain bilingual/cross-language retrieval coverage, Context suites cover selective history/recovery, role tests cover all task types, and the disposable Agent probe covers handoff delivery. Synthetic replay establishes mechanics only.

The synthetic driver and scorer require a complete, uniquely identified replay and permit only the declared schema-invalid retry. Reports separate first-pass success, final verified success, instruction adherence and required verification completion; count attempts, retries, tool calls/failures and repeated reads; and report latency, input/output/reasoning/cached-token coverage, known total cost and known cost per verified successful task. Unknown usage or prices remain unknown, zero-success cost per success is undefined, duplicate or conflicting attempts fail closed, and output contains no prompt or response bodies. Cold and warm cohorts and all paired single-variable comparisons remain separate.

Synthetic mechanics always return HOLD and establish no quality, token or cost improvement. A real process evaluation additionally requires the prospective PROMPT-02 real-quality gates and a frozen protocol declaring sample size, rubric, practical-effect threshold, non-inferiority limits, cost cap and uncertainty method before held-out outcomes are opened. No real adapter, inference or spending is introduced by this package.

## Evidence contract and rollout

For supported attempt identities publish only bounded, owner-scoped metadata: task ID, template/profile/override and registry revisions, selection reason, requested/selected/actual endpoint (where trusted), output contract version and outcome; use existing Observability attempt/correlation/usage semantics. No credentials, prompt bytes, raw responses, retrieved text, tool arguments or private hashes. Missing telemetry stays unknown and does not interrupt execution. Use existing schemas where possible; any new metadata requires a separate contract and tests.

### Task efficiency correlation

The [test-local task-efficiency projection](../../dsh-observability/test/helpers/task-efficiency.js) calls the PROMPT-03 owner-scoped projection before reading task records. It correlates stable work IDs to canonical Session attempt sequence identities and carries bounded task type, component identity, context profile, supported effort, template/profile/override versions, requested/selected/reported endpoints, final task outcome, first-pass success, acceptance, retries, tool calls/failures, repeated reads, handoff size, latency, token coverage and price coverage. Final task outcome and acceptance remain separate from attempt outcomes. Unsupported component, handoff, tool, repeated-read and latency measurements remain `null`.

Identical duplicate deliveries count once. Conflicting task values, attempt links or usage withhold the affected measurement; an attempt linked to multiple work IDs is attributed to neither. Unknown token fields have explicit unknown-attempt counts and unpriced attempts remain unpriced. Missing optional tasks or links return an empty nonblocking projection. The schema excludes raw prompts, responses, retrieved Memory, credentials, tool arguments and private content hashes by construction. Production capture, persistence and runtime routes remain separately gated.

The first audit must distinguish supported native prompt registration, model-aware binding, missing capability, and internal-only implementation. If no supported hook exists for a selected task, leave runtime adoption blocked; continue host-free evaluation only. Never patch Harness internals to manufacture compatibility. No production route, provider call, model profile change, write compression, Memory write, or automatic feedback loop follows from this document.

## Continuous optimization and final consolidation

The adopted development flow is: classify authorization → establish compact task context → select the task reading profile → optionally render a generic task fragment or role handoff → execute the smallest authorized primary flow → record evidence → use deterministic `inspect` recommendations → run the applicable risk-based Fast, Affected Integration or Full checks → integrate and reverify or reuse valid equivalent evidence. Resume reconciles the existing handoff and continues from the first incomplete step.

Sanitized evidence may suggest eliminating repeated reads, reusing valid work, revising a task template, proposing an evaluation-only model delta, improving verification focus or avoiding delegation with excessive overhead. A suggestion needs repeated observed evidence in a comparable scope, explicit token/cost/quality coverage and a quality guardrail. Implement only an offline candidate with its own version and reproducible comparison; missing or conflicting coverage produces HOLD. Do not automatically promote prompts, change production policy, switch models, write Memory or rewrite Skills from runtime feedback.

The delivered synthetic process fixtures verify comparison mechanics but provide no representative real feedback and no measured efficiency benefit. They therefore justify no prompt or routing candidate at this time. PROMPT-05 still requires sustained measured benefit, representative feedback coverage and separate admission. Final reports distinguish delivered static/offline capabilities from conditional runtime work, deferred findings, blockers and unverified benefits while preserving dated evidence.

Work packages and hard dependencies are tracked in the [roadmap](../roadmap.md#active-component-level-prompt-optimization-program). Isolate each admitted task in its own worktree, assign shared documentation to the lead, and use fresh independent review when required by the current roadmap policy. Record actual checks and decisions in the implementation register only when performed.
