# DSH plugin handbook

Use these guides for the six local DSH plugins in this checkout. Start with the installed profile's effective settings and the running DSH version. A bundle defines defaults, and an already running Desktop process can still have an earlier build loaded.

## Authoritative documents

| Document | Owns | Use it for |
| --- | --- | --- |
| [Development roadmap](roadmap.md) | Sole executable backlog | Work IDs, dependencies, exclusive file ownership, model assignments, and acceptance criteria |
| [Component architecture](plugins/architecture.md) | Current boundaries and capability evidence | Native Host reuse, plugin independence, duplication decisions, risks, and unsupported assumptions |
| [Development and verification](development.md) | Contributor procedures | Task intake, source checks, SDK/package/Desktop evidence, delegation, release, and rollback |
| [Implementation register](plugins/implementation.md) | Dated implementation and verification evidence | Current baseline plus immutable historical results; not a work queue |
| [Future-capability register](plugins/future-capabilities.md) | Unavailable host contracts | N3–N5b custom write requirements and re-entry conditions; never an execution queue |

Only the roadmap schedules work. Architecture records decisions, operations guides describe behavior, and the implementation register records what was observed. A design proposal or acceptance matrix does not establish that a capability exists.

## Current behavior

| I want to… | Guide |
| --- | --- |
| Save a decision, pin a rule, search memory, or inspect checkpoints | [Memory](plugins/memory.md) |
| Pick a child model or inspect selection versus execution | [Model Routing](plugins/model-routing.md) |
| Inspect latency, retries, costs, and agent activity | [Observability](plugins/observability.md) |
| Budget or resume a long development run | [Workflow governance](plugins/workflow-governance.md) |
| Check Context pressure, preview savings, search, or recover an original | [Context operations](../dsh-context/README.md) and [read-only deliveries](plugins/context-read-only-deliveries.md) |
| Understand trace identity, privacy, and pagination | [Trace contract](trace-contract.md) |
| Review Desktop states and acceptance | [Desktop UI design](plugins/ui-design.md) and [Context conversation tab](plugins/context-ui.md) |
| Use Airtable or provider account/catalog tools | [Airtable](../dsh-airtable/README.md) and [Model Provider](../dsh-model-provider/README.md) |
| Develop, test, diagnose, or prepare a release | [Development and verification](development.md) |

## Design and evidence references

- [Native Compression Engine](plugins/native-compression-engine.md) owns the E01–E18 future acceptance matrix. It does not schedule a writer.
- [Long-session Context design](plugins/context-capability-plan.md) and [Context redesign](plugins/context-redesign.md) record the current read-only design and its safety rationale.
- [Four-plugin review](plugins/review-plan.md), [tool-call reliability](plugins/tool-call-reliability.md), and [RC1 pointer](plugins/rc1-implementation.md) preserve historical findings and verification logs.
- [Progress reconciliation](plugins/progress-alignment.md) maps superseded proposal IDs to the canonical documents without creating another backlog.
- The architecture consolidation, adaptive Memory, Observability improvement, unified UI, and native roadmap/delegation documents are retained as short historical records. Their accepted decisions have been merged into the authoritative documents above.

## Evidence vocabulary

- **Current** describes source behavior in this checkout, not necessarily the bundle loaded by Desktop.
- **Source**, **isolated package**, **installed SDK**, and **live Desktop** are separate evidence layers.
- **Historical** records a dated observation or superseded design; it is not a current target or remaining-work list.
- **Future** names a missing host capability and its re-entry conditions. It is not permission to build mocks or adapters.
- **Unknown** remains unknown when model identity, provider usage, price, delivery, persistence, or coverage is unavailable.

## First run

1. Use the [repository setup guide](../README.md#plugin-management) to inspect plugin sources and bundle configuration before enabling anything.
2. In a disposable project, save a short project fact and confirm it in a fresh session. Keep automatic writes off unless explicitly testing them.
3. For delegated work, compare the Routing recommendation with the child endpoint reported in Observability. A null route stops dispatch.
4. Inspect Context and Memory continuity through their existing read-only interfaces. Revalidate checkpoints against the current tree before resuming work.

## Data boundaries

Memory, Routing, and Observability each own their SQLite database. Context reads the Host session log and keeps only derived state; DSH remains the transcript authority. Do not join another plugin's tables or make telemetry a functional dependency.

Native prompt sections, agent injection, tools, subagents, session persistence/query, and Desktop slots are Host extension points. They are not automatically available through the out-of-process SDK. Memory and embeddings do not become local-only merely because storage is local: recalled text, queries, and embeddings can still reach a remote endpoint. Keep private material out of tool summaries, diagnostics, and unauthorized prompts.
