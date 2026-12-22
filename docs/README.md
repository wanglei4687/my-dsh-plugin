# DSH plugin handbook

Navigation for the six local plugins. Start with [repository instructions](../AGENTS.md) and the [development skill](../.agents/skills/dsh-plugin-dev/SKILL.md). Follow only the links needed for the task, not every guide below.

## Authoritative documents

| Document | Owns | Use it for |
| --- | --- | --- |
| [Development roadmap](roadmap.md) | Sole executable backlog | Work IDs, dependencies, exclusive file ownership, model assignments, and acceptance criteria |
| [Component architecture](plugins/architecture.md) | Current boundaries and capability evidence | Native Host reuse, plugin independence, duplication decisions, risks, and unsupported assumptions |
| [Development and verification](development.md) | Contributor procedures | Task intake, source checks, SDK/package/Desktop evidence, delegation, release, and rollback |
| [Implementation register](plugins/implementation.md) | Current implementation and evidence entry point | Component baseline, verification gaps and links to dated evidence; not a work queue |
| [Future-capability register](plugins/future-capabilities.md) | Unavailable host contracts | N3–N5b custom write requirements and re-entry conditions; never an execution queue |
| [Operations](plugins/operations.md) and [UI design](plugins/ui-design.md) | Operational and interaction contracts respectively | Read the affected behavior/interaction and its test fixtures |
| [Domain specifications](#design-and-acceptance-references) | Detailed technical contracts and domain acceptance | Apply relevant sections and their normative dependencies; proposals cannot schedule work |
| [Evidence](plugins/implementation.md#detailed-evidence) | Reproducible, dated results | Retrieve a specific observation/report when needed; never use it to authorize work |

Only the roadmap schedules work. Architecture records decisions, operations guides describe behavior, and the implementation register records what was observed. A design proposal or acceptance matrix does not establish that a capability exists.

## Task reading paths

**L0**: applicable instructions, skill and the matching row below. **L1**: exact work ID, relevant component row and blocker, when applicable. **L2**: named contract, source/tests and acceptance sections. **L3**: dated evidence only where needed to verify acceptance, explain a decision or reproduce a result. Search by work ID or heading; fetch sections/table rows, not whole linked files by default.

| Task | Read after applicable instructions |
| --- | --- |
| Ordinary implementation | [Roadmap](roadmap.md#select-work) exact item and exit; [component baseline](plugins/implementation.md#current-baseline) row; linked contract, affected source/tests, [checks](development.md#choose-the-checks) and [independent review](development.md#delegate-and-review) when required. |
| Bug investigation | Observed error, [affected operation](#current-behavior), source/reproduction and tests; [known gaps or specific evidence](plugins/implementation.md#current-baseline) only if relevant. No default roadmap read. |
| UI development | [Shared layout](plugins/ui-design.md#shared-layout-and-interaction), affected component, its backend contract, [matching fixtures](plugins/ui-design.md#acceptance-record) and [Desktop checks](development.md#desktop-and-ui-acceptance). |
| Proposed Memory recall improvements | [Query instructions and logical memory layers](plugins/memory-recall-development-plan.md) and [proposed roadmap items](roadmap.md#proposed-memory-recall-direction). |
| Proposed prompt optimization | [Prompt design and evaluation](plugins/prompt-optimization-development-plan.md) and [proposed roadmap items](roadmap.md#proposed-prompt-optimization-direction). |
| Platform integration | [Host boundaries and first search contract](plugins/platform-portability.md), [work packages](roadmap.md#platform-portability) and [current Host evidence](plugins/architecture.md#capability-evidence-ledger). |
| External agent integration | [Native baseline, execution contracts and acceptance](plugins/agent-provider-development-plan.md), [conditional work packages](roadmap.md#external-agent-integration), and [runtime portability](plugins/platform-portability.md#external-agent-runtimes). |
| Architecture review | [Component boundaries](plugins/architecture.md#component-boundaries), current implementation row, relevant [blocker or capability](plugins/future-capabilities.md), domain contract, source and targeted evidence. |
| Performance | Current [targets and admission](plugins/compute-engine-proposal.md#reading-guide), [profiling protocol](development.md#compute-profiling), latest relevant evidence and implementation. Repeat an experiment only for a changed baseline, invalid evidence or a concrete verification need. |
| Storage, migration or security | Affected [ownership boundary](plugins/architecture.md#component-boundaries) and domain contract; schema/migrations, authority, failure/recovery and [rollback](development.md#release-and-rollback); [fresh independent review](development.md#delegate-and-review). |
| Release verification | [Baseline](plugins/implementation.md#current-baseline), applicable roadmap/domain acceptance and [delivery evidence](plugins/implementation.md#detailed-evidence), then [runtime/SDK baseline](development.md#establish-the-runtime-and-source-baseline) and [release checks](development.md#release-and-rollback). |

## Current behavior

| I want to… | Guide |
| --- | --- |
| Save a decision, pin a rule, search memory, or inspect checkpoints | [Memory](plugins/operations.md#memory) |
| Pick a child model or inspect selection versus execution | [Model Routing](plugins/operations.md#model-routing) |
| Inspect latency, retries, costs, and agent activity | [Observability](plugins/operations.md#observability) |
| Budget or resume a long development run | [Workflow governance](plugins/operations.md#workflow-governance) |
| Check Context pressure, preview savings, search, or recover an original | [Context operations](../dsh-context/README.md) and [read-only deliveries](plugins/native-compression-engine.md#read-only-deliveries) |
| Understand trace identity, privacy, and pagination | [Trace contract](trace-contract.md) |
| Review Desktop states and acceptance | [Desktop UI design](plugins/ui-design.md) and [Context conversation tab](plugins/ui-design.md#context-conversation-tab) |
| Use Airtable or provider account/catalog tools | [Airtable](../dsh-airtable/README.md) and [Model Provider](../dsh-model-provider/README.md) |
| Develop, test, diagnose, or prepare a release | [Development and verification](development.md) |

## Design and acceptance references

| Topic | Start here |
| --- | --- |
| Context measurement, preview, and recovery | [Context redesign](plugins/native-compression-engine.md#context-redesign) for runtime behavior and safety, [long-session Context design](plugins/native-compression-engine.md#long-session-context-design) for the agent contract and benchmark criteria |
| Native compression | [Read-only deliveries](plugins/native-compression-engine.md#read-only-deliveries) for stock characterization, [native acceptance matrix](plugins/native-compression-engine.md#acceptance-matrix) for E01–E18, and [future capabilities](plugins/future-capabilities.md#blocked-custom-write-capabilities) for writer prerequisites |
| Compute profiling and optional Rust | [Compute architecture and limits](plugins/compute-engine-proposal.md) for domain boundaries and admission gates; the [roadmap](roadmap.md#compute-engine-delivery-order) for executable packages |
| Task/model prompt optimization | [Prompt plan](plugins/prompt-optimization-development-plan.md#reading-guide) for versioning, native Host boundaries, benchmark, and rollout gates |
| AI cost governance | [Cost governance reading guide](plugins/ai-cost-governance-development-plan.md#reading-guide) for proposed ledger, reconciliation and diagnosis |
| Cross-conversation Artifact reuse | [Artifact reading guide](plugins/artifact-reuse-engine.md#reading-guide) for proposed producers, validation, registry and acceptance |
| Codex, Kimi Code and external agents | [Agent Provider development plan](plugins/agent-provider-development-plan.md) for native reuse, ownership, execution contracts, security and verification; the roadmap controls conditional admission |
| Memory vector retrieval and quantization | [Recall-quality protocol](plugins/compute-engine-proposal.md#recall-quality-protocol-for-int8-quantization) and [dated quantization evidence](evidence/compute-memory.md#memory-int8-quantization-recall-evaluation) |
| Harness release upgrade | [Harness upgrade skill](../.agents/skills/dsh-harness-upgrade/SKILL.md) compares release contracts, aligns version pins and verifies affected plugins. |
| Usage advice | [DSH usage advisor](../.agents/skills/dsh-usage-advisor/SKILL.md) reviews scoped Memory, Routing, Context and Observability evidence. Run `/dsh-usage-advisor` for the last seven days. |
| Tool and model failures | [Weekly reliability follow-up](plugins/operations.md#weekly-follow-up) for the 8–15 December sample and design constraints, and the [roadmap](roadmap.md#next-development-batch) for its work packages |
| API and UI checks | [API verification and optional GUI observations](development.md#desktop-and-ui-acceptance) and [implementation baseline](plugins/implementation.md#current-baseline) |

## Historical references

Dated observations, superseded IDs and verification logs are indexed in the [implementation register](plugins/implementation.md#detailed-evidence). The [incident sample](plugins/operations.md#evidence-and-counting-rules) and [UI milestone](plugins/ui-design.md#supported-ui-delivery--15-december-2026) retain their limitations beside the relevant contracts.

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
