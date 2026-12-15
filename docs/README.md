# DSH plugin handbook

Use these guides for the local DSH plugins in this checkout. Start with the installed profile's effective settings. A bundle defines shipped defaults, and an already running Desktop process can still have an earlier build loaded.

## Design and progress

Start with the [development roadmap](roadmap.md) for the next batch, dependencies and remaining Desktop checks.

Start with the [component architecture and collaboration guide](plugins/architecture.md) for ownership, service contracts and request flows. See the [RC2 progress and acceptance record](plugins/implementation.md). It tracks implementation, verification and open release decisions. Use the [four-plugin review and remediation plan](plugins/review-plan.md) for the seven fixes under verification, five implemented improvements and acceptance criteria. Each design below uses its own phase numbers.

- [Desktop UI design](plugins/ui-design.md) maps the four plugins to screens, interaction states and acceptance scenarios.
- [Tool call reliability](plugins/tool-call-reliability.md) covers the incident baseline, counting rules and prevention tests.
- [Context conversation tab](plugins/context-ui.md) documents the read-only view of input budget, preview and recovery using the shared Desktop components.
- [Native Compression Engine](plugins/native-compression-engine.md) defines RC2 transaction boundaries, failure cases and rollout gates.
- [Long-session Context implementation plan](plugins/context-capability-plan.md) maps compression, search, recovery and cache accounting to rollout gates.
- [Context redesign](plugins/context-redesign.md) covers recovery, selective replacement and evaluation criteria.
- [Context read-only deliveries](plugins/context-read-only-deliveries.md) summarizes the N0 probes, N1 scoped planning and N2 search/recovery findings, verification and boundaries.

For compression work, start with the [current and target architecture](plugins/architecture.md#native-compression-architecture). Use the [native work packages](plugins/native-compression-engine.md#work-packages-and-interfaces) for implementation, the [acceptance matrix](plugins/native-compression-engine.md#acceptance-matrix) for test oracles and the [progress register](plugins/implementation.md#native-engine-progress) for actual results. The shipped Context tab remains read-only.

See the [reconciled work register](plugins/progress-alignment.md) for proposed-plan IDs, delivered overlap and remaining acceptance.

## Status and evidence

- **Current** or **Implemented** describes code in this checkout, not necessarily the bundle loaded by Desktop.
- **Target**, **Proposed**, **Layout** and **Acceptance** describe a design or release gate. They do not describe shipped behavior or authorize executing every phase.
- **Incident baseline**, **local run** and dated verification entries are historical observations, not current service-level objectives.
- Keep source tests, isolated package checks, installed SDK probes and live Desktop observations separate. A green suite cannot establish which build a running profile loaded.

The [RC2 register](plugins/implementation.md) owns integration-phase status and remaining gates. The [review plan](plugins/review-plan.md) preserves the original findings and a reverse-chronological run log. Operations guides own detailed behavior. When new evidence arrives, update the current summary and link the dated run instead of copying totals into several guides. Counts from overlapping scopes are not additive.

## Current behavior

| I want to… | Guide |
| --- | --- |
| Save a decision, pin a rule or search older evidence | [Memory](plugins/memory.md) |
| Pick a child model or explain a blocked edit | [Model Routing](plugins/model-routing.md) |
| Inspect latency, retries, costs and agent activity | [Observability](plugins/observability.md) |
| Budget a long run or resume a checkpoint | [Workflow governance](plugins/workflow-governance.md) |
| Check pressure, preview savings or recover an original | [Context operations](../dsh-context/README.md) |
| Change events, correlation or trace readers | [Trace contract](trace-contract.md) |
| Develop, test, diagnose a 404 or prepare a release | [Development and verification](development.md) |

## First run

1. Use the [repository setup guide](../README.md#plugin-management) to check the profile and plugin sources. Review each plugin's bundle before enabling it.
2. In a disposable project, ask the agent to save a short project fact. Open **Memory** and look for the successful call. Start a fresh session in that repository and search for the fact.
3. For delegated work, compare the recommendation in **Routing** with the child model reported in **Observability**. An empty route stops that dispatch.
4. Open **Observability → Sessions** and select the lead. Review the retained workload and any missing coverage. Use **Traces** for individual runs when trace capture is enabled.

## Data boundaries

See [ownership and storage](plugins/architecture.md#ownership-and-storage) for the component diagram and [optional service contracts](plugins/architecture.md#optional-service-contracts) for data exchanged between plugins.

Memory, Routing and Observability each own their database. Context reads the host session log. Memory and Routing remain usable without Observability. Local storage does not prevent a remote model from receiving recalled text. Keep private material out of tool summaries, diagnostics and remote prompts.

Other plugins have their own documentation in [Airtable](../dsh-airtable/README.md) and [Model Provider](../dsh-model-provider/README.md). See the [repository overview](../README.md) for the local Context package and other integrations.
