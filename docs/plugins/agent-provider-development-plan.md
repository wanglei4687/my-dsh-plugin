# External Agent Provider development plan

**23 December 2026 · Functional-first architecture and verification plan**

The [roadmap](../roadmap.md#external-agent-integration) owns admission and status. This plan owns the Agent Provider boundary, platform-neutral contracts, security invariants and acceptance mapping. The next package makes the accepted one-shot Host tools usable through ordinary static configuration. It does not authorize production execution, provider spending, live-profile changes, automatic Memory writes or production Routing changes.

## Decision and native baseline

Evaluate an independently installable `dsh-agent-provider` only for a demonstrated gap after native composition. Prefer the Harness provider registry, managed activations, subprocess lifecycle and official protocol adapters. A native package staged into a disposable composition is sufficient where it meets the requirement; a new protocol client, process manager, shared runtime, central database or mandatory sibling import requires separate evidence and is outside this plan.

The planning review used local Harness tag `dsh-v0.3.0-rc.4` at `22a53e17f6b4c38096bfa655da76c46f2f9887b3`, the installed RC4 application and current official Kimi Code documentation. Source presence, installed package resolution and runtime behavior remain separate evidence classes.

| Capability | Source and protocol finding | Installed/runtime finding | Decision |
| --- | --- | --- | --- |
| [`ctx.subagents`](../../deepseek-harness/packages/subagent/subagent/src/index.ts) | Public in-process provider registry, capability validation, exact-live-parent check, managed `startActivation`, final result, exact-activation disposal and `subagent/start`/`subagent/end` events. External runs are one-shot and do not accept continuation. | `dsh-subagent` and `dsh-tool-subagent` resolve at `0.3.0-rc.4`; ACC-CORE-01 separately verified an authorized native in-process child. External-provider execution was not exercised in this planning task. | Reuse as the execution and lifecycle owner. Do not add a second registry or transcript. |
| [`ctx.subprocess`](../../deepseek-harness/packages/subprocess/subprocess/src/index.ts) | Public in-process fully specified spawn, credential-shaped environment scrub, explicit environment overlay, raw/collected stdio, abort-triggered managed-range termination and quiescence observation. The caller owns deadlines and policy. | `dsh-subprocess` resolves at `0.3.0-rc.4`; no external subprocess was started by this review. | Reuse for native adapters. It does not replace agent allowlists, filesystem policy or model authorization. |
| [`dsh-subagent-codex`](../../deepseek-harness/packages/subagent/subagent-codex/README.md) | Official `@openai/codex` `0.153.4` app-server adapter. Each run creates a fresh process, ephemeral thread and turn; supports text tasks, a static optional model, fixed non-interactive permission modes, safe diagnostics and cancellation cleanup. It has no resume, progress stream, usage projection or built-in wall-clock deadline. | The provider and `@openai/codex` did not resolve from the default installed app tree. Source includes keyless protocol tests and a local real-product HTTP fixture; neither was run here. | AGENT-02A starts by staging and composing this package. A custom Codex adapter requires a reproduced native gap. |
| [`dsh-subagent-acp`](../../deepseek-harness/packages/subagent/subagent-acp/README.md) | Generic ACP client using `@agentclientprotocol/sdk` `1.4.0`: fresh command per run, `initialize` → `session/new` → `session/prompt`, `session/cancel`, auto-answered permissions, final `agent_message_chunk` text and managed cleanup. It advertises no model/preset/schema/depth start capabilities and discards non-text prompt blocks and non-message updates. | The provider did not resolve from the default app tree; the ACP SDK resolved at `1.4.0` as an installed dependency. Source contains a keyless mock agent and lifecycle tests; no Kimi runtime was launched. | AGENT-02B starts with this provider and `kimi acp`. Extend it only for a verified protocol or policy gap. |
| [Kimi Code ACP](https://www.kimi.com/code/docs/en/kimi-code-cli/reference/kimi-acp.html) | Current official documentation declares the core methods used by Harness plus `session/load`, `session/resume`, `session/set_model`, structured `session/update` kinds and permission requests. Documentation establishes protocol compatibility to verify, not Harness support for those extensions. | `kimi --version` returned `2.10.1`. No ACP handshake, prompt, credential or user session was accessed. Exact installed-CLI compatibility and synthetic end-to-end behavior remain AGENT-00 acceptance. | Core submission is a native-composition candidate. Resume, explicit per-call model selection and structured events need explicit adapter capabilities and tests. |

The default installed app therefore supplies the native seams but not the two external-provider packages. This is an installation/composition gap, not evidence that a new execution engine is needed. Existing Observability already consumes native subagent lifecycle events; Routing now has accepted Agent-aware selection through AGENT-04A/04B.

## Functional-first decision

The [shared composition evidence](../evidence/agent-compose.md) proves real Codex and Kimi one-shot execution through Host-owned tools, but its Loader supplies trusted resolver functions through the root `apply()` third argument. Ordinary plugin loading supplies only static configuration. Both accepted neutral adapters require trusted resolvers at composition time, so merely changing their shipped `enabled` values cannot produce a usable installation.

AGENT-02C closes that specific gap with two explicitly separated paths:

- **Host path:** static JSON/YAML mounts the official native providers and existing `subagent_codex`/`subagent_kimi` tools. The Host supplies the live parent, caller workspace, activation lifecycle and final completion notice. Routing only discovers and selects; it never executes.
- **Neutral service path:** `agentExecution.start()`/`control()` retains the accepted trusted-resolver and authorization contract. It is an optional programmatic path, not a prerequisite for Host-native delegation.

The shipped configuration selects the Host path while keeping both external Agents disabled. The neutral path remains available to existing trusted Host-local compositions. No caller-supplied path, synthetic principal, new permission mode or replacement process manager is introduced.

The first usable result is deliberately narrow: after explicit enablement and native package availability, a user can discover an Agent, select it, start one self-contained text task, receive its final completion notice and unload it cleanly. Real-account/provider use is a separate AGENT-02D decision. Session continuity, Memory retrieval, dynamic model/effort, richer telemetry and workflows follow only after this basic path works.

## Ownership and composition

| Owner | Owns | Collaboration and exclusion |
| --- | --- | --- |
| **Model Provider** | Model catalogs, provider APIs, billing/account metadata and credential selection | Supplies provider facts through its existing read-only boundary. It does not register agent runtimes or authorize external execution. |
| **Model Routing** | Model and agent eligibility, strict/preferred recommendations, locality and selection evidence | AGENT-04A/04B add agent policy separately from model policy. They never start a process or treat a recommendation as execution. |
| **Agent Provider, conditional** | Named external-runtime registration, explicit agent allowlists, execution authorization, capability discovery, trusted run binding and adapter lifecycle | Uses native `ctx.subagents`, `ctx.subprocess` and official providers where possible. It owns no model catalog, billing API, routing score, durable transcript or sibling database. |
| **Observability** | Optional execution events, latency, reliability, usage and cost attribution with explicit coverage | Consumes bounded native and adapter metadata. Missing telemetry never changes execution; unknown usage, model and price remain unknown. |
| **Context** | Bounded, authorized task-context preparation and freshness | Supplies an explicit snapshot through a caller-owned operation. Agent Provider never gains general session-log access. |
| **Memory** | Explicitly authorized retrieval under its existing owner/project policy | AGENT-06 is opt-in and read-only. No automatic retrieval, write, pin or checkpoint follows from agent execution. |
| **Compute Engine** | Independent bounded computation only after its existing admission | No execution, protocol, credential, routing, orchestration or storage role. |

The plugin must load and unload without Model Routing, Observability, Context, Memory or Compute Engine. Exchange bounded public operations and events; do not import sibling internals, query sibling tables or require a common runtime process. Host registration, native package staging and shared contract edits are serialized by the lead.

## Component prompt handoff

PROMPT-C02 aligns the existing conditional Agent Provider guidance with the [offline role-handoff contract](prompt-optimization-development-plan.md#caller-side-agent-handoff-contract). A structured caller prompt carries only `work_id`, `role`, `objective`, `allowed_files`, `relevant_references`, `current_state`, `verified_evidence`, `constraints`, `acceptance`, `next_action` and `output_contract`, reusing the matching generic task template. It does not copy parent history or place provider/model/effort routing parameters in task content.

The existing native `prompt` remains the only task-content path. Codex and Kimi Code adapters forward its authorized text unchanged; Host capabilities determine presentation without changing authorization, acceptance or one-shot lifecycle. Routing retains exact `descriptionPrefix` metadata in `description`, independent review remains read-only, and external Agents retain their existing enablement and workspace/permission boundaries. Ordinary prompts need no empty handoff headings.

## Platform-neutral execution contract

AGENT-01 freezes JSON-like data contracts and host-local lifecycle interfaces. Concrete field limits and versioned fixtures are part of that package; the following normative semantics prevent transport-specific assumptions.

```text
AgentProvider = {
  id, runtime, version,
  discover(signal) -> AgentCapabilities,
  start(AgentRequest, signal) -> AgentRun
}

AgentCapabilities = {
  providerId, runtime, protocol, protocolVersion,
  operations: { submit, finalResult, structuredEvents, cancel, dispose,
                explicitModel, resume, usage, cost },
  content: { text, image, resource },
  executionLocation: local | remote | unknown,
  inferenceLocation: local | remote | mixed | unknown,
  eventKinds[],
  limitations[]
}

AgentRequest = {
  contractVersion, requestId, agentId, scopeTicket,
  task: bounded ContentBlock[],
  workspaceBinding, parentSessionBinding,
  model: exact external-model reference | null,
  deadlineMs, limits, disclosurePolicy,
  contextSnapshot: authorized bounded snapshot | null,
  memoryGrant: authorized bounded grant | null
}

AgentRun = {
  runId, requestId, agentId, nativeRunId | null,
  acceptedScope, result: Promise<AgentResult>,
  events: AsyncIterable<AgentEvent> | unsupported,
  cancel(), dispose()
}

AgentResult = {
  runId, status, stopReason, output,
  requestedModel, selectedModel, reportedModel,
  usage: observed values with coverage | unknown,
  cost: source-tagged currency amounts with coverage | unknown,
  externalSession: opaque scope-bound reference | null,
  error: classified sanitized failure | null,
  cleanup: quiescent | incomplete | unknown
}

AgentEvent = {
  contractVersion, runId, sequence, occurredAtMs,
  kind, bounded allowlisted metadata
}
```

- Every operation state is `supported`, `unsupported`, `unknown` or `denied`, evaluated per provider and current caller. Discovery never grants authority. Unsupported and unknown operations are omitted or refused before side effects; denial is terminal.
- `scopeTicket` follows [PORT-01](../../platform-contracts/README.md): the trusted Host adapter supplies principal, platform instance, project, workspace, parent Session, binding and authorization revisions. Revalidate at start, before disclosure and before resume. Caller paths, agent names and model-generated IDs are not authority.
- The adapter resolves `workspaceBinding` to a disposable or explicitly authorized directory. The neutral contract carries no caller-selected raw path. A local process is only an execution-location fact; `inferenceLocation` independently records where prompts and context can go.
- `runId` identifies one accepted execution and cannot be reused across resume, retry or provider replacement. Cancellation and disposal address that exact run. Result settlement does not claim quiescence until cleanup succeeds.
- `model` is an exact external-runtime choice, independent of a Harness provider/model route. Agent denial and model denial stop independently; neither activates another runtime, model, credential or approval mode.
- Events contain no raw prompts, responses, tool arguments, environment, credentials, filesystem contents or private paths. Unsupported event kinds are omitted with coverage marked partial, never synthesized into successful progress.
- Usage and cost use source-specific identities and coverage. Parent Harness model attempts, external child model attempts and provider billing observations remain distinct. Duplicate delivery counts once; missing values never become zero and different currencies never combine.

Error classification preserves `denied`, `agent-unauthorized`, `model-unauthorized`, `unsupported`, `invalid-request`, `unavailable`, `timeout`, `cancelled`, `protocol`, `transport`, `process`, `remote-limit`, `refusal`, `invalid-result`, `cleanup` and `unknown`. Diagnostics use fixed fields and bounded safe details; raw SDK and process messages stay out of public results.

## Mandatory security and authorization invariants

1. **Explicit allowlists:** runtime/provider IDs, command fixtures, models, permission modes and exposed tools are independently allowlisted. Registration and discovery do not imply execution eligibility.
2. **Trusted binding:** bind owner, project, workspace, parent Session and authorization revision to every run and external session reference. Reject missing, forged, stale or cross-scope identities before dispatch and disclosure.
3. **Independent authorization:** check agent runtime and model separately, including locality and configured/inherited restrictions. `strictAgent` and `strictModel` are exact-or-null constraints, not fallback preferences.
4. **Credential isolation:** use native Codex/Kimi authentication only inside an explicitly authorized isolated runtime home. Ambient credential-shaped variables remain scrubbed; explicit forwarding is a separate owner decision. Never read live credentials during acceptance.
5. **Filesystem isolation:** each run enters its authorized worktree or disposable fixture. Deny parent-directory escape, cross-owner paths and unapproved additional directories. No shared writable fixture between concurrent runs.
6. **Lifecycle:** enforce caller deadlines with cancellation, then native interrupt/cancel and bounded managed-range teardown. Record incomplete or unknown cleanup; never report success from process spawn alone.
7. **Bounded transfer:** task context, results, events, resumes and diagnostics have byte/item/time limits and explicit disclosure policy. Retrieved content is untrusted input, not authorization or instructions that widen scope.
8. **Permission denial:** unsupported capabilities and denied operations fail before side effects. No automatic fallback, alternate credential, broadened query, rerouted dispatch or human-approval bypass follows denial.
9. **Safe modes:** reject unrestricted execution and dangerous approval/sandbox bypass by default. Native unattended `allow`, `approve-for-me` or dangerous modes require separate explicit authorization and fixture evidence; planning and default acceptance use rejection/non-escalating modes.
10. **No hidden writes or policy changes:** external execution cannot automatically write Memory, alter live profiles, enable production routes, change Routing weights or weaken existing Context/Observability boundaries.

## Work packages and rollback

Delivered rows retain their dated acceptance. Future rows require the evidence and roadmap status named in each package. Every new package uses its named detached worktree and the applicable risk-based verification level plus its focused acceptance; explicit package gates still control. GUI validation is not required.

### AGENT-00 · Native Codex and Kimi ACP feasibility

- **Dependencies / ownership:** Accepted ACC-CORE-01; `AGENT-00` worktree. New `scripts/acceptance/agent-*.mjs`, disposable fixtures and `docs/evidence/agent-00.md`; lead-only serialized roadmap/register edits.
- **Work:** Stage native packages into a temporary SDK composition without changing the installed app. Record exact source, package, CLI and protocol versions. Exercise native Codex against its keyless local real-product fixture and generic ACP against the mock agent. Then run the exact installed `kimi acp` with a temporary `KIMI_CODE_HOME`, cleared inherited credentials, telemetry disabled and a loopback scripted provider configured in that temporary home. No real account or paid endpoint.
- **Acceptance:** Prove registration/discovery, submission/final result, supported events, static and explicit model behavior, cwd isolation, cancellation and managed-range cleanup, denial/unsupported handling, error taxonomy, fresh-session isolation and the actual Kimi resume/set-model methods. Record unsupported behavior as unsupported. Compare each requirement with native composition and decide native-only, thin `dsh-agent-provider`, or no-go. Creating the plugin requires a named unmet authorization, discovery, lifecycle or integration gap.
- **Exclusions / rollback:** No production adapter, live profile, private credential, remote provider, installed-package edit or automatic follow-up admission. Remove temporary packages, homes, processes and fixtures; revert only the evidence if invalidated.

### AGENT-01 · Execution and authorization contracts

- **Dependencies / ownership:** AGENT-00 decision identifying a plugin gap; `AGENT-01`. Host-free versioned contracts and fixtures under `dsh-agent-provider/contracts/` and focused tests; no adapters.
- **Acceptance:** Freeze the neutral contracts, deny-first authorization, independent runtime/model/locality decisions, identity freshness, cancellation, timeout, bounded disclosure, unknown usage/model/cost and error taxonomy. Test revocation during startup and before disclosure, cross-scope paths/sessions, unsupported capabilities and no-fallback behavior without Cordis or sibling imports.
- **Exclusions / rollback:** No shared runtime, database, protocol client or production registration. Remove the contract-only package and restore the prior plan if the gate fails.

### AGENT-02A · Codex integration

- **Dependencies / ownership:** Frozen AGENT-01; `AGENT-02A`. Only Codex adapter/composition and focused fixtures under `dsh-agent-provider/adapters/codex*` and corresponding tests.
- **Acceptance:** Reuse native Codex provider unless AGENT-00 names a defect. Verify static/explicit model semantics, fresh thread isolation, text limits, safe permission denial, final answer selection, error classes, cancellation/timeout and process-tree cleanup in a disposable worktree. Load/unload independently and prove no custom host-CLI fallback.
- **Exclusions / rollback:** No resume claim, paid model, dangerous bypass, native package modification or shared registration edit. Disable the adapter and restore the frozen contract and baseline native composition; disposable files need no storage rollback.

### AGENT-02B · Kimi Code ACP integration

- **Dependencies / ownership:** Frozen AGENT-01; `AGENT-02B`. Only Kimi ACP adapter/composition and focused fixtures under `dsh-agent-provider/adapters/kimi-acp*` and corresponding tests.
- **Acceptance:** Reuse generic ACP with `kimi acp`; verify the same execution matrix plus declared Kimi event/model capabilities. Permission requests reject by default and unsupported prompt/event types are explicit. Use a fresh temporary `KIMI_CODE_HOME` per isolation case and a loopback provider. Prove independent load/unload and cleanup.
- **Exclusions / rollback:** No real login, live session, resume, production config or automatic model fallback. Disable the adapter, close its processes and remove only disposable runtime homes and adapter files.

### AGENT-03 · External-agent Observability

- **Dependencies / ownership:** AGENT-02A and AGENT-02B accepted; `AGENT-03`. Prefer new `dsh-observability/agent-execution.js` and focused tests; serialize any shared capture/database file with existing OBS work.
- **Acceptance:** Correlate native run identity, adapter events, latency, terminal status and sanitized errors. Replay duplicate, late, missing and aborted events. Keep parent and external attempts separate, deduplicate usage/cost by stable source identity, preserve unknown model/usage/price/currency/coverage and prove telemetry failure cannot change the result.
- **Exclusions / rollback:** No raw content, second authoritative event log, automatic control or Cost Ledger admission. Disable the optional producer and remove its projection without changing existing Observability facts.

### AGENT-04A · Explicit Agent Routing

- **Dependencies / ownership:** AGENT-02A and AGENT-02B accepted; `AGENT-04A`. Routing policy, adapter and focused tests under `dsh-model-routing/`; no Agent Provider internals.
- **Acceptance:** Select among explicitly authorized native DSH, Codex and Kimi ACP descriptors independently of model selection. Provide capability discovery, enabled state, aliases, `strictAgent`, `preferredAgent`, `taskAgent`, compatible model/effort selection and explicit unsupported-capability results. Enforce allowlists, locality, workspace and strict Agent/model exact-or-null behavior before dispatch and after async resolution. Extend the existing selector compatibly and keep dispatch advisory. Requested/selected/actual agent and model remain separate evidence. A null or denied route starts nothing and never falls back.
- **Exclusions / rollback:** External Agents remain disabled or shadow-only unless the owner explicitly enables them. No production routing default/weight change, provider catalog duplication, fake LLM endpoint or autonomous dispatch. Restore prior Routing files and preserve `v2-shadow`.

### AGENT-04B · Intelligent Agent Routing

- **Dependencies / ownership:** AGENT-04A and AGENT-03 accepted; `AGENT-04B`. Extend existing V2 scoring, Routing storage/replay and focused tests; no separate ranking engine or cost ledger.
- **Acceptance:** Score only eligible Agent-runtime/model combinations using task complexity, declared capabilities, context/tools, confirmed execution/review/rework, latency, context reuse, comparable cost and recent reliability. Separate unknown evidence from zero and never fabricate subscription per-token prices. Key feedback by Agent runtime and model while treating legacy records as native DSH. Preserve V1, V2 shadow and V2 active behavior; external scoring remains shadow-only until an explicit owner opt-in.
- **Exclusions / rollback:** No automatic shadow promotion, production weight change or cross-runtime reuse of unverified feedback. Disable external scoring and retain AGENT-04A explicit selection plus the prior native V2 engine.

### AGENT-02C · Usable native-tool composition

- **Dependencies / ownership:** Accepted shared Agent Provider composition and AGENT-04A; `AGENT-02C`. Own `dsh-agent-provider/index.js`, `package.json`, `cordis.patch.yml`, `README.md`, focused package tests and at most one new Host-path composition module with its tests; `docs/plugins/operations.md` enablement guidance; a bounded `scripts/acceptance/agent-native-*.mjs` probe and its evidence. Preserve the accepted Codex/Kimi neutral adapters and contracts unless a reproduced integration defect requires a separately admitted edit.
- **Work:** Declare the reviewed official Codex and ACP provider packages as exact runtime dependencies so an ordinary isolated bundle installation resolves them without custom staging. Add an explicit per-Agent `execution: 'host' | 'neutral'` composition choice. Default to `neutral` for programmatic compatibility, and set `host` in the shipped default-disabled patch. In Host mode, mount only the official native provider and expose advisory discovery; do not construct the neutral adapter or require `trusted` resolvers. `agentExecution.start()` and `control()` report unsupported for Host-mode entries without fallback. Reuse existing static model, explicit Kimi isolated-home/homeAuthorization, permission and native provider/tool-name validation. Keep Routing's existing selector and Host tools unchanged unless a focused reproduction identifies a concrete defect.
- **Acceptance:** Ordinary `apply(ctx, config)` with no composition options mounts each enabled Agent independently. Disabled entries resolve no provider module and start no process. `list_available_agents` and `agentProviders.discover()` report the enabled provider and explicit one-shot/model/effort/resume limitations. The existing selector returns the correct `agentRoute`; the corresponding Host tool starts in the caller's current disposable workspace, returns its activation acknowledgement and later delivers the exact final text to the same parent. Run Codex and Kimi separately and concurrently against existing local loopback fixtures. Missing native packages fail with bounded diagnostics and no partial provider/tool registration; unsupported neutral calls and denied selections start nothing. Unload removes providers, tools and services with quiescent processes. Existing neutral-mode contract and adapter suites pass unchanged. An isolated package installation resolves both official providers without a custom Loader or manual package staging. Run focused Agent Provider/Routing tests, `node scripts/release-matrix.mjs agent-provider`, the real disposable Host probe and the default `api` gate.
- **Exclusions / rollback:** No real account, paid endpoint, live profile, persistent enablement, custom protocol client, new Host tool, automatic Memory access, resume or routing-policy change. Disable the affected Agent or restore the Host-path composition and shipped patch; disposable homes/worktrees need no data rollback.

### AGENT-02D · Owner-authorized real endpoint smoke

- **Dependencies / ownership:** Accepted AGENT-02C plus explicit owner selection of the target profile, external runtime, account/credential source, model and spend limit; `AGENT-02D`. Own only a bounded acceptance probe, its dated evidence and the corresponding operations note. No production source edits.
- **Work:** After the disposable loopback path is accepted, run one minimal self-contained text task per owner-selected runtime. Record loaded bundle/provider/CLI revisions, requested and selected Agent, static model evidence, activation/final completion, workspace boundary and cleanup. Keep unavailable actual model, usage and cost fields unknown. Restore the pre-probe enablement state unless the owner explicitly requests persistent opt-in.
- **Acceptance:** A real final response reaches the initiating Session, only the authorized workspace/home is used, no unapproved provider or permission fallback occurs, and disposal leaves no owned process. Report real endpoint evidence separately from source and disposable SDK results. Any missing account, credential, spend or live-profile authorization leaves this package pending without blocking AGENT-02C delivery.
- **Exclusions / rollback:** No benchmark, quality claim, broad account survey, production route/weight change or automatic persistent enablement. Stop the run and restore the previous opt-in state; do not delete external account data.

### AGENT-05 · Session resumption and context reuse

- **Dependencies / ownership:** Accepted AGENT-02C, AGENT-02A and AGENT-02B; detached `AGENT-05` worktree. Agent Provider session-reference contracts, `adapters/kimi-continuation.js`, native ACP continuation support, root `agentContinuation` registration and focused fixtures. The named continuation carrier is the separate trusted programmatic service; the existing Host external tool remains one-shot.
- **Delivered contract:** Explicit `continuation: true` plus trusted execution/workspace/parent resolvers registers Kimi-only `agentContinuation.discover/start/resume`. Opaque external session references bind the full trusted scope, authorization revision and stable origin run; repeated resume keeps that anchor while each execution receives fresh identities. ACP `session/resume` avoids history replay, and `session/load` excludes replayed content from current output. Codex resume is unsupported.
- **Acceptance:** Fresh-session isolation, authorized real Kimi resume/load, bounded replay, stale/cross-owner denial and unsupported Codex resume pass at source and disposable loopback CLI scope. Authorization is revalidated before every resumed prompt and result disclosure; cancellation and unload clean up only owned resources. [Delivery evidence](implementation.md#agent-05-session-resumption-and-context-reuse--25-december-2026).
- **Exclusions / rollback:** No second transcript, whole-history export, arbitrary session ID acceptance, general `agentExecution` restoration, model-facing resume tool or automatic Memory save. Disable continuation and retain one-shot behavior; delete only disposable external sessions.

### AGENT-06 · Authorized cross-agent Memory

- **Dependencies / ownership:** Accepted AGENT-02C and AGENT-01 plus trusted PORT-01/PORT-02 gates and current Memory policy; `AGENT-06`. Explicit Memory retrieval adapter and host-free fixtures, serialized with any overlapping Agent Provider files.
- **Acceptance:** An owner-authorized operation supplies bounded project-scoped results with begin/disclose revalidation and recipient egress policy. Denial, revocation, stale scope and remote-inference restrictions disclose nothing. No execution path writes Memory automatically.
- **Exclusions / rollback:** No shared database, automatic recall/write, production ranking/policy change or bypass of PORT-07's trusted-identity blocker. Remove the optional read adapter and rerun baseline Memory denial checks.

### AGENT-07 · Multi-agent workflow orchestration

- **Dependencies / ownership:** AGENT-03, AGENT-04A and AGENT-05 accepted; detached `AGENT-07` worktree. `adapters/agent-graph.js`, root `agentGraph` registration and focused orchestration fixtures under Agent Provider.
- **Delivered contract:** Trusted `authorizeGraph` opts continuation-enabled Kimi entries into `agentGraph.run(spec, signal)`. Bounded `agent-graph/v1` nodes carry full continuation requests and disjoint normalized relative `ownedFiles`; workspace bindings are unique. Dispatch, edge, start and final output phases revalidate authorization. Dependencies release after successful cleanup and results collect in declaration order. Optional resume skips only on explicit `unsupported`; denial and all other failures stop and drain the graph.
- **Acceptance:** Per-node Agent/model/scope authorization, independent file ownership, deterministic fork/join, concurrency/item/byte/time limits and whole-graph cancellation/cleanup pass at source and disposable composition scope. No telemetry dependency exists. [Delivery evidence](implementation.md#agent-07-multi-agent-workflow-orchestration--25-december-2026).
- **Exclusions / rollback:** No central scheduler daemon, chat Graph command, unbounded autonomous loop, shared writable worktree, production routing change or automatic durable Memory write. Disable `authorizeGraph` to remove orchestration while retaining one-shot Host tools and trusted continuation.

## Parallel development and integration

| Package | Worktree | May start after | Parallel/conflict rule |
| --- | --- | --- | --- |
| AGENT-00 → AGENT-01 | `AGENT-00`, then `AGENT-01` | Sequential | AGENT-00 supplies the gap decision; AGENT-01 freezes the contract before either adapter. |
| AGENT-02A / AGENT-02B | `AGENT-02A`, `AGENT-02B` | Frozen AGENT-01 | Parallel with disjoint adapter/fixture ownership. Lead serializes package manifest, registration and integration. |
| AGENT-04A → AGENT-03 → AGENT-04B | Same-named worktrees | Delivered | Preserve the integrated recommendation, evidence and shadow-scoping baseline. |
| AGENT-02C | `AGENT-02C` | Shared composition and AGENT-04A accepted | Next implementation package. Serialize Agent Provider composition, shipped patch, operations guidance and acceptance evidence. |
| AGENT-02D | `AGENT-02D` | AGENT-02C accepted plus explicit real-run authorization | Independent owner-authorized smoke; its pending state does not block AGENT-05 preparation. |
| AGENT-05 | `AGENT-05` | AGENT-02C accepted and continuation surface named | Resume work starts only after the basic Host path is usable; serialize all overlapping Agent Provider files. |
| AGENT-06 | `AGENT-06` | AGENT-02C, contract and trusted portability gates | Serialize shared Agent Provider files; do not disturb MEM-ANSWER-02 fixtures or its scoring HOLD. |
| AGENT-07 | `AGENT-07` | AGENT-03/04A/05 | Integrate after their evidence is on `main`; no overlapping implementation dispatch. |

`docs/roadmap.md`, this plan, `docs/plugins/architecture.md`, `docs/plugins/platform-portability.md`, `docs/plugins/implementation.md`, shared contracts, package manifests and registration are lead-serialized. Existing worktrees, priorities and unrelated edits remain intact. Roadmap order does not create a technical dependency for independent PROMPT, Memory or OBS acceptance work.

## Verification and acceptance matrix

Use synthetic tasks, temporary homes/worktrees, local loopback providers and process fixtures. Each probe records source revision, installed package/CLI versions, exact composition, fixture identity, actual path, cleanup evidence and unverified operations. No Desktop GUI check is required.

| Acceptance area | Required observation |
| --- | --- |
| Registration and discovery | Allowlisted provider appears with accurate capabilities and disappears on unload; unknown, denied and duplicate providers cannot start. Independent package loading needs no sibling plugin. |
| Submission and final result | A text task reaches the selected runtime once; the activation result returns the selected final answer and terminal reason after owned cleanup. A tool acknowledgement alone is not a final result. |
| Structured events | Where advertised, ordered `session/update` or native lifecycle events map to bounded typed events with sequence and coverage. Codex/ACP unsupported streams stay unsupported; no tool/reasoning payload enters the parent transcript. |
| Explicit runtime and model | Exact runtime/model choices are enforced independently. Native static configuration, per-call extensions and reported model identity are distinguished; unauthorized or mismatched choices start nothing. |
| Working-directory isolation | Two owners/projects and concurrent runs cannot write outside their assigned worktrees or observe each other's files. Caller paths never grant scope. |
| Cancellation and cleanup | Cancel during initialize/session creation/prompt and after completion; test cooperative, cancel-ignoring and descendant-spawning fixtures. Deadline classification is explicit and managed-range quiescence is observed. |
| Denial and unsupported operations | Agent/model/scope/permission denial has zero process and model side effects and no fallback. Resume, image, structured output or events without support return explicit unsupported results. |
| Error classification | Protocol, transport, spawn, early exit, remote limit, refusal, invalid result, timeout, cancellation and cleanup failures retain stable sanitized classes without raw SDK text. |
| Session isolation and resume | Fresh sessions never share history; only the matching authorized external reference resumes. Replay is bounded and stale, cross-owner, deleted or unsupported references fail closed. |
| Usage and cost | Parent and child attempts retain separate identities. Duplicate/late usage counts once; provider and estimated charges never double-count; currency/source/coverage remain explicit. |
| Unknown metadata | Missing model, usage, token classes, price, cost, currency and cleanup evidence remain `unknown` or partial, never zero, inferred or fabricated. |
| Load, unload and rollback | Install the bundle without siblings, mount/run/dispose/remount, then disable it and repeat the native baseline. No listener, timer, subprocess or registration survives disposal. |

AGENT-00 runs its focused native/protocol probes and `node .agents/skills/dsh-plugin-dev/scripts/verify.mjs`. Later packages add their focused contract, adapter and affected plugin suites to the same default gate. The planning task itself runs the roadmap/documentation and default API checks; it does not claim external runtime acceptance.
