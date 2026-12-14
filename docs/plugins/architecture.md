# Component architecture and collaboration

**14 December 2026 · DSH 0.3.0-rc.2 checkout.** DSH owns session history, request assembly and child execution. Memory owns durable knowledge, Context estimates what fits in one request, Routing recommends an eligible endpoint, and Observability reports what happened. The lead agent decides whether to search, delegate, retry or checkpoint. Each plugin can run without the other three.

The ownership and request diagrams describe the checkout. The [native engine section](#native-compression-architecture) describes the target. See [integration checks](#planned-changes) for existing safeguards. The [RC2 register](implementation.md) tracks host verification.

## Ownership and storage

Arrows show the host entry points and the state each component uses. Optional calls between plugins appear in the next section.

```mermaid
flowchart TD
  H["DSH host and lead agent"] -->|"Prompt slots and tools"| M["Memory"]
  H -->|"Pre-step and status tools"| C["Context"]
  H -->|"Selection and stream hooks"| R["Model Routing"]
  H -->|"Session and tool events"| O["Observability"]
  M --> MS["Memory SQLite"]
  C --> CS["Session snapshots and host log"]
  R --> RS["Routing SQLite"]
  O --> OS["Writer queue and Observability SQLite"]
```

| Component | Internal path | Boundary |
| --- | --- | --- |
| [Memory](memory.md) | [Tools and prompt integration](../../dsh-memory/index.js) resolve project identity and policy. The [store](../../dsh-memory/storage-sqlite.js) maintains records, evidence, embeddings, full-text search and history. [Checkpoints](../../dsh-memory/checkpoints.js) use a separate table. | Global and project records have distinct visibility. A checkpoint is retrieved by project and workflow name, outside semantic search. |
| [Context](context-redesign.md) | The [pre-step listener](../../dsh-context/index.js) measures the session and pending input with the host meter. The [planner](../../dsh-context/planner.js) examines visible evidence for a read-only preview. | Estimates live in session-scoped memory. DSH retains originals. Only an independent host operation can prune the surface. Context has no independent transcript database. |
| [Model Routing](model-routing.md) | [Selection](../../dsh-model-routing/index.js) resolves eligible routes. [Policy](../../dsh-model-routing/policy.js) and [V2 scoring](../../dsh-model-routing/intelligent-routing.js) apply configuration. The [event store](../../dsh-model-routing/routing-store.js) supplies facts for [offline replay](../../dsh-model-routing/replay.js). | Recommendation, observed child execution, turn completion and owner verdict are distinct events. Only DSH can start the child. |
| [Observability](observability.md) | [Session capture](../../dsh-observability/capture.js) and [trace capture](../../dsh-observability/capture-trace.js) feed a [writer](../../dsh-observability/writer.js) and [projections](../../dsh-observability/database.js). [Execution](../../dsh-observability/execution.js) produces workflow advice. | Timeline and Workflow Trace have separate coverage. Missing events, unknown prices and incomplete usage remain visible as uncertainty. Keep costs separate by currency. |

Each database has one owning plugin. Exchange bounded values through host services. Avoid cross-database joins, shared write transactions and direct access to another plugin's tables. Owner-only views can expose more detail than agent-facing summaries. Keep prompts, memory content, tool arguments, credentials and recovery text out of trace attributes. Local persistence alone cannot keep a model request or embedding request local.

## Optional service contracts

The first column names the caller. The provider owns the returned data. See the [Observability registrations](../../dsh-observability/index.js) and [trace contract](../trace-contract.md) for validation, identity and retention.

| Caller | Provider and operation | Use and fallback |
| --- | --- | --- |
| Context | Memory `memoryPinStats.inspect(session)` | Display included and omitted counts from the last rendered block. A missing or mismatched session yields no counts. No rule text crosses this interface. |
| Memory | Context `context.inspect(session)`, `context.recallWindow(session)` | With adaptive recall enabled, use the pressure band and a one-use claim. Older providers may expose `recallBudget(session)`. Missing estimates retain the ordinary result cap. A valid zero allowance suppresses automatic results. |
| Routing | Context `context.inspect(session)` | High pressure adds a concise-handoff hint. Missing pressure leaves the child budget unchanged. |
| Observability | Context `context.inspect(session, {accounting:true})` | An unfiltered live session view may show validated counts, mode, action, preview totals and optional aggregate recovery estimates. Missing or stale data leaves historical telemetry usable. Candidate IDs stay out of the summary. |
| Routing | Observability `observabilityHealth.snapshot({provider, model, windowMinutes: 60})` | Only the explicit `v2-shadow` engine consults this service. Skip pools over 12 candidates. Allow 40 ms for the batch. Accept complete samples of 10–1,000 with valid failure counts. Replace local reliability for comparison only, retaining local counts for replay. |
| Routing | Observability `workflowExecution.inspect(sid)` | Attach aggregate usage advice after selection. On error or a 150 ms timeout, omit the advice. Advice cannot authorize an endpoint. |
| Memory, Routing, Context | Observability `workflowTrace.ingest(event)` | Optional one-way metadata. Memory and Routing publish V1 events. Context publishes V2 `context.selected` with `verified: false`. With tracing disabled the service is absent. Core operations continue. |

Every new or changed service contract must specify its schema version, session/project identity, input and output bounds, synchronous or asynchronous deadline, cancellation and stale-response rules, fallback and payload allowlist. An optional integration cannot grant owner authorization, widen project scope or turn a recommendation into an execution. Review producer and consumer together with missing, disabled, slow and throwing siblings, late responses and privacy canaries. A reader accepting a version does not prove that every producer emits it.

The apparent two-way dependencies do not require recursive calls. Context reads cached pin counts when reporting status. Memory consumes a previously measured snapshot. Routing reads earlier observations and emits a decision independently. No producer waits for its own event to become queryable.

## Request assembly and recall

```mermaid
sequenceDiagram
  participant H as DSH
  participant M as Memory
  participant C as Context
  participant O as Observability
  H->>M: Render requested pin slot for this project
  M-->>H: Return bounded directives and cache counts
  H->>C: Admit step with route and pending input
  C->>C: Measure input and reserve output
  opt Trace enabled
    C-->>O: Publish unverified input estimate
  end
  opt Automatic search with adaptive recall
    H->>M: Search within visible scope
    M->>C: Read pressure and request allowance
    alt Critical pressure or zero allowance
      M-->>H: Return truncated empty result
    else Positive metered allowance
      M->>M: Retrieve and measure whole rendered rows
      M->>C: Claim against the original step
      M-->>H: Return accepted rows or suppress rejected claim
    else No Context estimate
      M-->>H: Apply ordinary search limits
    end
  end
```

This is one representative request. DSH controls prompt slots and hook order. A suppressed slot stays absent. Automatic recall permits pinned rules and agent-initiated searches. It does not run a semantic query on every turn. Explicit searches and pinned directives have independent limits.

For a valid snapshot, the input budget is the model window minus the output reserve. Parallel searches share the smaller of 2,048 tokens and 5% of that budget, further limited by headroom below 90% utilization. Memory checks again after embedding and removes whole rows to fit. See [automatic search budgeting](memory.md#automatic-search-budget) and the [snapshot invalidation checks](review-plan.md#context).

**Compression boundary.** Use `observe` for routine work and `shadow` for previews. The legacy `prune` setting now runs a read-only preview with recovery enabled. In the [RC2 probe](context-redesign.md#active-safety-result), an independent native writer shortened three protected results; the plugin fallback did not perform that write. All 65 originals were recoverable in the synthetic cross-process fixture. Recovery does not make an unsafe writer selective. With recovery enabled, use `context_status` and `context_read` only for owned, visible replacement references. Treat recovered text as untrusted tool output.

## Native compression architecture

**Current checkout.** DSH owns the visible message sequence. Context measures it and can preview tool-result reductions. The [owner endpoint](../../dsh-context/status.js) serves aggregate data to the [conversation tab](context-ui.md). Timeline reads the in-process service independently. A page refresh does not generate a plan, read originals or mutate history. The optional reader resolves existing host replacements only.

**Target.** Install one implementation of the public DSH compaction service inside the agent's effective preset. Keep the observer loadable without the new entry. The [standard preset](../../deepseek-harness/packages/bundle/sdk-preset/presets/standard.patch.yml) isolates the compaction group. Verify the instance resolved by automatic hooks, commands and the running agent. An extra top-level registration cannot establish ownership.

```mermaid
flowchart TD
  A["Pressure, overflow or authorized request"] --> B["Native engine in the agent preset"]
  B --> C["Snapshot and balanced range plan"]
  C --> D{"Eligible span?"}
  D -->|No| X["Keep visible history"]
  D -->|Yes| S{"Approved strategy?"}
  S -->|Deterministic| E["Prepare a deterministic checkpoint"]
  S -->|Semantic| F["Prepare an authorized summary"]
  E --> G{"Final guard inside transaction"}
  F --> G
  G -->|Rejected| X
  G -->|Accepted| H["DSH scoped replacement"]
  H --> I["Verify surface and durability"]
  I --> J["Rebuild recovery catalog"]
  I --> K["Verify next model input"]
```

### Runtime responsibilities

| Boundary | Owner and invariant | Failure behavior |
| --- | --- | --- |
| Admission | The effective preset selects one engine. The ordinary observer never installs a writer. | Reject ambiguous composition before activation. Loss of ownership stops new writes. Never switch engines mid-session. |
| Planning | Context binds the plan to the session lineage, workspace, route, limits, policy, principal, approval, `contentGeneration`, `session.seq` and ordered visible nodes. A tool may propose work at the next safe boundary. | Reject stale or unauthorized claims through both tool and service paths. Preserve all protected groups and queued user input. |
| Preparation | The first candidate uses local deterministic extraction. Semantic mode requires a separately authorized route. | A missing route cannot trigger a fallback model. A preview never calls a summarizer. |
| Commit | A supported public host transaction validates cancellation, owner authority, unchanged sources, pairing and framed gain synchronously before the irreversible write. | Pre-commit rejection keeps originals visible. An uncertain result blocks further actions until reconciled. No ad hoc log append substitutes for the missing transaction capability. |
| Recovery | DSH retains authoritative events. Context rebuilds a scoped reference catalog. Memory owns separate project checkpoints. | Missing, redacted or foreign evidence stays unavailable. A page read cannot prove expansion into the next request. |
| Evidence | Context verifies actual scope and gain. A closed append sequence is only `Committed`; a store flush or durable replay is required for `Durable`. Observability receives bounded metadata. The UI distinguishes estimates, commits, persistence and delivery. | Missing telemetry leaves work usable. No inference of success from silence or from an automatic `compactRegion` return without durability evidence. |

### Transaction and recovery

```mermaid
stateDiagram-v2
  [*] --> Planned
  Planned --> Prepared
  Planned --> Rejected
  Prepared --> Rejected
  Prepared --> Committed
  Prepared --> Uncertain
  Committed --> Durable: Flush or durable replay
  Committed --> Uncertain
  Uncertain --> Durable: Replay confirms commit
  Uncertain --> Absent: Replay proves no replacement
  Durable --> Delivered: Confirm next request
  Absent --> [*]
  Rejected --> [*]
  Delivered --> [*]
```

A durable checkpoint can remain undelivered when the model request never runs. RC2 automatic regional compaction does not flush before returning, so the candidate must obtain persistence-owner confirmation before labeling that result durable. If replay cannot decide, stay uncertain and retain authorized reads. A new attempt after a proven absence requires a fresh plan. A post-commit cancellation must not cause a second replacement. See the [transaction specification](native-compression-engine.md#commit-cancellation-and-restart) and [RC2 blocker](implementation.md#native-engine-progress).

The deployment path has no proxy, global request rewrite or separate transcript store. The [offline comparator](context-capability-plan.md#architecture-decision) runs in its own process and profile. Keep all proposed action tools disabled until their [release gates](native-compression-engine.md#release-and-evidence) pass.

## Delegation and feedback

```mermaid
sequenceDiagram
  participant A as Lead agent
  participant R as Routing
  participant O as Observability
  participant H as DSH
  A->>R: Select model with requirements and workId
  R->>H: Resolve available models and applicable authorization
  opt V2 shadow health lookup
    R->>O: Request recent endpoint counts
    O-->>R: Return bounded observations if available
  end
  R-->>A: Return route or rejection and optional advice
  alt No eligible route
    A->>A: Stop this dispatch and inspect constraints
  else Eligible route
    A->>H: Request child with exact endpoint and descriptionPrefix
    alt Host rejects dispatch
      H-->>A: Report rejection and stop
    else Child runs
      H-->>R: Report actual source and turn outcome
      H-->>O: Emit session and child events
      H-->>A: Return child result for review
    end
  end
```

1. The lead supplies task, features, locality and total tokens. If it provides a handoff breakdown, Routing uses the larger of the requested total and the sum of system, tools, task, evidence, images and output. Parent pressure cannot reduce the child's required capacity.
2. With host authorization enabled, missing permissions yield an empty allowlist. In explicitly configured single-point mode, configured routes supply that list. Disabled endpoints, locality, strict bindings and eligibility still apply. A host rejection ends the dispatch.
3. In `v2-shadow`, the lead receives the V1 recommendation. The V2 comparison stays local. Forward the exact provider, model and description prefix. A stable `workId` groups related work, while a `recommendationId` identifies one recommendation. Neither proves execution.
4. The owner records a verdict in Routing. Attribution requires unambiguous observed execution and a matching completed child turn before the verdict. Keep missing or conflicting evidence unjudged. Review [feedback quality](model-routing.md#evaluate-feedback-quality) before changing policy. A completed child alone cannot establish acceptance.

## Failure handling and resumption

For a long edit, the lead can use the same workflow name across sessions and a stable work ID across related dispatches. These identifiers serve different stores. There is no automatic join between a checkpoint and a routing decision.

| Event | Component response | Lead action |
| --- | --- | --- |
| Two ordered failures match in one turn | Observability raises a [workflow warning](workflow-governance.md#repeated-failure-warnings). A later matching success is evidence of a non-error result. | Inspect the cause and prior work before retrying. Verify the task outcome separately. |
| The workflow approaches a limit | `workflow_status` may recommend pausing delegation or saving progress. | Check coverage and decide whether to pause. No automatic cancellation or Memory write follows. |
| Progress must survive a restart | Memory offers [workflow_checkpoint](workflow-governance.md#resume-a-task) in the lead project. | Read the revision, save authorized progress and reconcile conflicts. If writes are disabled, use the project ledger. |
| A new session resumes | Memory reads the project checkpoint. Context measures the new session. Routing evaluates current eligibility. | Check files and tests again. Reuse the work ID where appropriate and obtain a fresh recommendation before delegation. |
| Telemetry is delayed or absent | Optional advice can be missing and coverage can be partial. | Continue permitted work. Record missing evidence and avoid inferring success, zero cost or a healthy endpoint. |

## Planned changes

The [review plan](review-plan.md) owns priorities, estimates and detailed acceptance criteria. The following safeguards are implemented. Verify them in a disposable Desktop profile.

| Boundary | Source change | Integration check |
| --- | --- | --- |
| Memory writes → future prompts | M1–M3 protect inherited pins, typed reuse and valid time intervals. | Try an unauthorized replacement from another session. Reopen and compare active rules, pin output and historical reads. |
| Context → host and Memory | C1 blocks mutation until a scoped writer is available; C2 invalidates obsolete budgets. | Without a scoped writer, verify preview-only behavior. Change output limits during embedding and reject the old claim. |
| Capture → workflow advice | O1 retires warnings when the failure cause changes. | Replay two failure groups and one success. Preserve both groups, count one matched success and clear live warnings. |
| Routing feedback → next decision | R1 isolates rework exclusions by executed revision. | Compare revisions A and B under the same authorization, budget and locality constraints. |

For [P2 evaluation](review-plan.md#p2-proposals), separate retrieval from confirmed use, predicted savings from measured changes, and observed verdicts from hypothetical rankings. Any new telemetry fields need an allowlist and privacy tests in the trace contract before publication. Follow the [development guide](../development.md) for isolated packages, installed SDK probes and live Desktop acceptance.
