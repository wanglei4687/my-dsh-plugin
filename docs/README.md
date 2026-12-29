# DSH plugin handbook

Navigation for the eight local plugins. Start with [repository instructions](../AGENTS.md) and the [development skill](../.agents/skills/dsh-plugin-dev/SKILL.md). Follow only the links needed for the task, not every guide below. For authorized development, establish [compact task context](development.md#standard-task-context), select a reading path, optionally use the existing offline task template or role handoff, then follow deterministic inspection and required verification.

## Authoritative documents

| Document | Owns | Use it for |
| --- | --- | --- |
| [Development roadmap](roadmap.md) | Sole executable backlog | Work IDs, dependencies, exclusive file ownership, model assignments, and acceptance criteria |
| [Component architecture](plugins/architecture.md) | Current boundaries, intercomponent contracts, runtime flows, and capability evidence | Native Host reuse, public service and owner-route contracts, plugin independence, storage ownership, risks, and unsupported assumptions |
| [Development and verification](development.md) | Contributor procedures | Feature-first priorities, development modes, task intake, Smoke/Fast/Affected/Full checks, functional maturity, evidence, delegation, release, and rollback |
| [Implementation register](plugins/implementation.md) | Current implementation and evidence entry point | Component baseline, verification gaps and links to dated evidence; not a work queue |
| [Future-capability register](plugins/future-capabilities.md) | Unavailable host contracts | N3–N5b custom write requirements and re-entry conditions; never an execution queue |
| [Operations](plugins/operations.md) | Operational contracts | Read the affected behavior and its test fixtures |
| [Domain specifications](#design-and-acceptance-references) | Detailed technical contracts and domain acceptance | Apply relevant sections and their normative dependencies; proposals cannot schedule work |
| [Evidence](plugins/implementation.md#detailed-evidence) | Reproducible, dated results | Retrieve a specific observation/report when needed; never use it to authorize work |

Only the roadmap schedules work. Architecture records decisions, operations guides describe behavior, and the implementation register records what was observed. A design proposal or acceptance matrix does not establish that a capability exists.

## Task reading paths

**L0**: applicable instructions, skill and the matching row below. **L1**: exact work ID, relevant component row and blocker, when applicable. **L2**: named contract, source/tests and acceptance sections. **L3**: dated evidence only where needed to verify acceptance, explain a decision or reproduce a result. Search by work ID or heading; fetch sections/table rows, not whole linked files by default. Select the primary task row and add another only for a direct dependency; apply the [discovery stopping rule](development.md#progressive-discovery-and-budget).

| Task | Read after applicable instructions |
| --- | --- |
| Planning | Exact Active roadmap item and task context; relevant public contracts, dependencies, valid evidence and acceptance. Read source only to resolve a named feasibility or ownership question; planning does not authorize edits. |
| Development prompt generation | [Development prompt skill](../.agents/skills/dsh-dev-prompt/SKILL.md); explicit admission, minimum usable primary flow, development mode, exclusive scope, adaptive Agent allocation and minimum necessary verification. Generates an English prompt only, without executing it; the implementation report defaults to Chinese. |
| Implementation | Exact roadmap item and exit; component baseline; relevant public contracts, affected registrations and source, primary-flow and regression tests, acceptance and [checks](development.md#choose-the-checks). Default ordinary features to Rapid Development; add independent review guidance only when required. |
| Code review | Actual diff and task acceptance; relevant contracts, risk-sensitive affected source ranges and actual verification evidence. Read the roadmap only to recover the work item or scope; remain read-only. |
| Debugging | Observed failure, exact reproduction and affected execution path; targeted source and tests. Consult known gaps or dated evidence only when relevant; no default roadmap or full-component read. |
| Verification | Deliverable identity, acceptance criteria and applicable runtime/SDK baseline; risk-based Smoke, Fast, Affected Integration or Full [checks](development.md#choose-the-checks) plus existing evidence to validate. Keep functional maturity separate from observed results and do not broaden into implementation discovery without a failed check. |
| Documentation | Affected document and [ownership map](#authoritative-documents); authoritative implementation for the changed behavior, necessary inbound links and focused checks. No unrelated guide or full documentation scan. |
| Research | Bounded question and decision to inform; authorized sources, relevant contracts and existing evidence. Use a disposable experiment only when authorized and necessary; no default implementation reading path. |
| Resume | Current Git state and existing handoff; completed steps, changed files, pending verification, invalidated evidence and first incomplete step. Re-read only inputs whose validity changed. |
| Proposed Memory recall improvements | [Query instructions and logical memory layers](plugins/memory-recall-development-plan.md) and [proposed roadmap items](roadmap.md#proposed-memory-recall-direction). |
| Task context and prompt optimization | [Task context and prompt design](plugins/prompt-optimization-development-plan.md) and the [component-level program](roadmap.md#active-component-level-prompt-optimization-program); delivered CTX and historical PROMPT rows retain their original evidence and gates. |
| Model configuration | [Model configuration skill](../.agents/skills/dsh-model-config/SKILL.md) and the Routing checks; profile edits and Desktop restart/profile reload require separate authorization. |
| Platform integration | [Host boundaries and first search contract](plugins/platform-portability.md), [work packages](roadmap.md#platform-portability) and [current Host evidence](plugins/architecture.md#capability-evidence-ledger). |
| External agent integration | [External agent routing and execution](plugins/operations.md#external-agent-routing-and-execution), [Agent Provider README](../dsh-agent-provider/README.md), [architecture boundary](plugins/architecture.md#external-agent-execution), [roadmap status and future gates](roadmap.md#external-agent-integration), and [delivery evidence](plugins/implementation.md#agent-03-external-agent-execution-evidence--23-december-2026). For native baselines and future contracts, use the [development plan](plugins/agent-provider-development-plan.md) and [runtime portability](plugins/platform-portability.md#external-agent-runtimes). |
| Agent Graph | [Design and acceptance](plugins/agent-graph-design.md), [ordered roadmap rows](roadmap.md#active-agent-graph-delivery-program), Host activation and cross-component contracts, then the new plugin's focused tests and dated evidence. |
| Architecture review | [Component boundaries and intercomponent contracts](plugins/architecture.md#intercomponent-contracts), [current runtime flows](plugins/architecture.md#request-and-continuity-flow), current implementation row, relevant [blocker or capability](plugins/future-capabilities.md), domain contract, source and targeted evidence. |
| Performance | Current [targets and admission](plugins/compute-engine-proposal.md#reading-guide), [profiling protocol](development.md#compute-profiling), latest relevant evidence and implementation. Repeat an experiment only for a changed baseline, invalid evidence or a concrete verification need. |
| Storage, migration or security | Affected [ownership boundary](plugins/architecture.md#component-boundaries) and domain contract; schema/migrations, authority, failure/recovery and [rollback](development.md#release-and-rollback); [fresh independent review](development.md#delegate-and-review). |
| Release verification | [Baseline](plugins/implementation.md#current-baseline), applicable roadmap/domain acceptance and [delivery evidence](plugins/implementation.md#detailed-evidence), then [runtime/SDK baseline](development.md#establish-the-runtime-and-source-baseline) and [release checks](development.md#release-and-rollback). |

## Current behavior

| I want to… | Guide |
| --- | --- |
| Start, pause, resume, inspect or recover a managed task; use the Intelligence Desktop page | [Intelligence Platform](plugins/operations.md#intelligence-platform) |
| Save a decision, pin a rule, search memory, or inspect checkpoints | [Memory](plugins/operations.md#memory) |
| Pick a child model or inspect selection versus execution | [Model Routing](plugins/operations.md#model-routing) |
| Delegate to Codex or Kimi Code, configure Agent selection, or inspect external run evidence | [External agent routing and execution](plugins/operations.md#external-agent-routing-and-execution), [Agent Provider](../dsh-agent-provider/README.md), and the [agent model catalog](agent-models.md) |
| Inspect latency, retries, costs, and agent activity | [Observability](plugins/operations.md#observability) |
| Budget or resume a long development run | [Workflow governance](plugins/operations.md#workflow-governance) |
| Check Context pressure, preview savings, search, or recover an original | [Context operations](../dsh-context/README.md) and [read-only deliveries](plugins/native-compression-engine.md#read-only-deliveries) |
| Understand trace identity, privacy, and pagination | [Trace contract](trace-contract.md) |
| Use Airtable or provider account/catalog tools | [Airtable](../dsh-airtable/README.md) and [Model Provider](../dsh-model-provider/README.md) |
| Develop, test, diagnose, or prepare a release | [Development and verification](development.md) |

## Design and acceptance references

| Topic | Start here |
| --- | --- |
| Context measurement, preview, and recovery | [Context redesign](plugins/native-compression-engine.md#context-redesign) for runtime behavior and safety, [long-session Context design](plugins/native-compression-engine.md#long-session-context-design) for the agent contract and benchmark criteria |
| Native compression | [Read-only deliveries](plugins/native-compression-engine.md#read-only-deliveries) for stock characterization, [native acceptance matrix](plugins/native-compression-engine.md#acceptance-matrix) for E01–E18, and [future capabilities](plugins/future-capabilities.md#blocked-custom-write-capabilities) for writer prerequisites |
| Compute profiling and optional Rust | [Compute architecture and limits](plugins/compute-engine-proposal.md) for domain boundaries and admission gates; the [roadmap](roadmap.md#compute-engine-delivery-order) for executable packages |
| Task context and task/model prompt optimization | [Context and prompt plan](plugins/prompt-optimization-development-plan.md#reading-guide) for task contracts, progressive loading, versioning, offline evaluation, native Host boundaries and rollout gates |
| AI cost governance | [Cost governance reading guide](plugins/ai-cost-governance-development-plan.md#reading-guide) for proposed ledger, reconciliation and diagnosis |
| Cross-conversation Artifact reuse | [Artifact reading guide](plugins/artifact-reuse-engine.md#reading-guide) for proposed producers, validation, registry and acceptance |
| Codex, Kimi Code and external agents | [External agent operations](plugins/operations.md#external-agent-routing-and-execution) for delivered configuration, selection and evidence; [Agent Provider](../dsh-agent-provider/README.md) for composition and services; [agent model catalog](agent-models.md) for available models and model switching; [Agent Provider development plan](plugins/agent-provider-development-plan.md) for the native baseline and future contracts. The roadmap controls future admission and production opt-in |
| Agent Graph orchestration | [Design and acceptance](plugins/agent-graph-design.md) for Graph contracts, ownership, state, recovery and evidence boundaries; [plugin guide](../dsh-agent-graph/README.md) for trusted composition and templates |
| Memory vector retrieval and quantization | [Recall-quality protocol](plugins/compute-engine-proposal.md#recall-quality-protocol-for-int8-quantization) and [dated quantization evidence](evidence/compute-memory.md#memory-int8-quantization-recall-evaluation) |
| Harness release upgrade | [Harness upgrade skill](../.agents/skills/dsh-harness-upgrade/SKILL.md) compares release contracts, aligns version pins and verifies affected plugins. |
| Usage advice | [DSH usage advisor](../.agents/skills/dsh-usage-advisor/SKILL.md) reviews scoped Memory, Routing, Context and Observability evidence. Run `/dsh-usage-advisor` for the last seven days. |
| Tool and model failures | [Weekly reliability follow-up](plugins/operations.md#weekly-follow-up) for the 8–15 December sample and design constraints, and the [roadmap](roadmap.md#next-development-batch) for its work packages |
| API checks | [Verification scopes](development.md#choose-the-checks) and [implementation baseline](plugins/implementation.md#current-baseline) |

## Historical references

Dated observations, superseded IDs and verification logs are indexed in the [implementation register](plugins/implementation.md#detailed-evidence). The [incident sample](plugins/operations.md#evidence-and-counting-rules) retains its limitations beside the relevant contracts.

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

Read the [component boundary](plugins/architecture.md#component-boundaries) for storage and authorization and the [runtime procedure](development.md#establish-the-runtime-and-source-baseline) for Host versus SDK surfaces. Local storage alone does not make Memory or embeddings local-only: recalled text, queries and embeddings can reach remote endpoints. Keep private material out of tool summaries, diagnostics and unauthorized prompts.
