# Development and verification

Start at the repository root with [AGENTS.md](../AGENTS.md) and the [project skill](../.agents/skills/dsh-plugin-dev/SKILL.md). Use the skill to classify the task and select the relevant sections below.

## Documentation ownership

Use the [ownership map](README.md#authoritative-documents) to update the normative owner, not its consumers. Repository instructions own authorization and safety; the project skill classifies and routes work; specialized Skills own their task procedures; this guide owns shared development procedures; the roadmap alone schedules work; and the implementation register records evidence. Load specialized Skills and detailed sections only when the task needs them. Task context, handoffs and prompt fragments inherit these rules and cannot expand authorization, waive a gate or create a new work item. Keep work IDs and section URLs stable where practical; when moving evidence, keep the original headings, update inbound links, and register the new location without rewriting the observations.

## Scope the task

Record the objective, allowed files, prerequisites, exclusions, deliverable and acceptance. Planning, review, reporting and documentation do not authorize production changes. Implementation is one bounded package with a baseline or reproduction and focused regression where applicable. Debugging starts with the failure and scoped reproduction; repair only when authorized. Research requires an authorized disposable experiment with a decision to make. Use supported public contracts and the affected [architectural boundaries](plugins/architecture.md#component-boundaries); keep credentials, private remote data, live profiles/processes, publishing and production routing policy out of tests.

Stop the affected item on missing authorization/prerequisites, a failed safety gate, conflicting ownership, or repeated attempts without new evidence. Continue independent authorized work. Do not weaken access controls or checks to pass verification.

## Standard task context

Use a compact Markdown task record plus links to authoritative references. Existing roadmap entries, component documents, session context and handoffs are the storage; do not create a task database or duplicate source material. A task record summarizes authorization but never creates it: the owner's request and Active roadmap row remain controlling, and read-only tasks stay read-only.

### Context layers

| Layer | Reusable content | Task-specific boundary |
| --- | --- | --- |
| Project | Repository instructions, ownership map and shared development policy | Load once per session and reload only when the applicable files change |
| Component | Public contracts, architecture, registrations and component acceptance | Select only components named by the task and their direct dependencies |
| Task | Work ID, type, objective, file scope, exclusions, dependencies and acceptance | Keep separate from other work IDs even for the same component |
| Execution | Current Git state, observed failure, runtime facts, commands and incomplete steps | Reconcile with the actual checkout; never copy another task's execution state |
| Evidence and handoff | Valid dated observations, changed files, verification, deferred findings and next action | Link evidence and record invalidation conditions rather than copying large results |

Project and component knowledge is reusable while its inputs remain applicable. Task, execution and handoff state is specific to one work ID. Additional information remains available whenever correctness, safety or mandatory acceptance requires it.

### Compact task record

Use the following fields in Markdown headings, a list or a table. Omit only fields that are genuinely not applicable and say why when omission could affect acceptance.

```text
work: <stable work ID> · type: <planning|implementation|review|debugging|verification|documentation|research|resume>
component: <owner> · objective: <observable result>
authorization: <owner request and Active roadmap row>
allowed files: <exclusive paths or hunks> · exclusions: <explicit non-goals>
dependencies: <integrated work, contracts and runtime prerequisites>
references: <authoritative contract, source, test and evidence links>
baseline: <source revision; runtime/SDK/dependency/fixture identity where required>
acceptance: <required behavior, checks and evidence layer>
existing evidence: <valid linked observations and their scope>
status: <current execution state and first incomplete step>
deferred: <non-blocking findings> · blockers/decisions: <evidence and owner decision>
next action: <one authorized executable step>
```

A reader should be able to establish what to do, what not to touch, which inputs are authoritative and how completion is proved without reading the full repository or prior conversation. Scope and acceptance stay explicit even when the record links to their normative owner.

### Handoff record

At an interruption or phase boundary, record `work`, `base revision`, `completed`, `changed files`, `verification`, `remaining acceptance`, `deferred`, `blockers/decisions` and `next action`. Use the existing [workflow checkpoint](plugins/operations.md#resume-a-task) only when its authorization and write settings permit; otherwise keep the handoff in the task evidence. On resume, compare it with the actual worktree, reachable commits, dependency/runtime versions and command outcomes before continuing from the first incomplete step.

## Evidence reuse and task recovery

Reuse an observation only while every input material to its conclusion remains applicable. Bind evidence to the narrowest relevant inputs so one change invalidates only affected rows. An unchanged Git HEAD does not validate a dirty tree, installed dependency, runtime, fixture or external capability.

| Evidence | Identity and inputs to retain | Invalidate and refresh when |
| --- | --- | --- |
| Project instructions | Applicable instruction paths, revisions and authorization assumptions | An applicable instruction, owner request, authorization or acceptance rule changes |
| Component architecture | Component source revision, public contracts and direct dependency identities | An owned contract, registration, lifecycle or relevant dependency changes |
| Host and SDK contracts | Checkout/tag, installed Desktop and SDK versions, consumed interface and runtime evidence layer | Any relevant Host/SDK/runtime version, configuration or supported capability changes |
| Source analysis | Base revision plus dirty-tree identity, paths, symbols and direct dependencies | An affected path, dependency or contract changes; unrelated paths may retain their analysis |
| Test evidence | Exact command, source/dirty-tree identity, runtime/SDK/dependency versions, fixture and environment | Any input material to the command changes, or the result is partial, timed out, contradictory or unverified |
| Task summaries and handoffs | Stable work ID, base revision, completed steps, changed files and remaining acceptance | The work ID, actual tree, reachable commits, dependencies or pending outcomes disagree with the record |
| Prompt templates | Registry/template/profile/override and contract versions, baseline identity and frozen bytes | Any selected version, baseline, output contract or authorized binding changes |
| Child-agent results | Child work ID, objective, file scope, base, authorized endpoint where applicable and evidence | The scope/base changes, integration materially alters the result, or evidence is incomplete; an implementation verdict never substitutes for independent review |

### Resume without repeated work

1. Confirm the work ID, task root, base and integration target. Inspect Git status, staged/unstaged changes, untracked files and commits reachable from `main`; never merge two work IDs because they share a component or Git common directory.
2. Match the handoff's completed steps and changed files to actual commits and the working tree. Preserve valid completed work and mark disagreements or unknown outcomes open.
3. Revalidate only evidence whose inputs changed. For a clean fast-forward integration, valid task evidence may satisfy the same checks after integration only when the committed content, relevant contracts/dependencies, fixtures/configuration and runtime environment are equivalent. Otherwise rerun the affected checks. Task-specific requirements for fresh integration evidence always remain mandatory.
4. Continue from the first incomplete step. Do not restart planning, discovery, implementation or completed checks solely because the session, model or context window changed. Retry a failed operation only after a relevant correction or new evidence.

Use the existing task evidence or authorized checkpoint for this state. No additional persistent task-state service is required.

## Personal-use delivery defaults

Apply **feature-first delivery** as the default for authorized personal-use development. Maximize the number of major initiatives with a usable end-to-end primary flow before polishing individual components. These defaults preserve roadmap admission, explicit HOLD/NO-GO decisions, task-specific authorization and spending gates, and all existing worktree, Git, routing, privacy, locality, cancellation, data-isolation and safety requirements. They do not reduce mandatory acceptance.

Use this priority order:

1. Implement the usable primary flow.
2. Complete essential functional integrations.
3. Resolve confirmed functional blockers and mandatory safety issues.
4. Continue to the next eligible major feature.
5. Improve non-critical reliability and code quality.
6. Optimize performance, token consumption, latency and cost.
7. Improve optional UX and architectural elegance.

Do not automatically optimize an already usable component while another authorized major feature lacks its primary flow. Later priorities require eligibility under the roadmap; this order does not admit them automatically.

### Build the smallest sufficient solution

- Start from actual requirements and a usable end-to-end result. For each major initiative, identify its primary flow (entry point, essential operations and integrations, observable result), required dependencies and minimum acceptance from the authorized contract. Deliver working vertical slices in dependency order until that flow is complete. Choose the simplest maintainable implementation that meets those requirements. Reuse supported Harness APIs, providers, tools, storage, and workflow capabilities before introducing custom implementations. Do not redefine an existing required acceptance criterion as optional to accelerate delivery.
- Preserve existing public contracts and the narrow extension seams needed by named follow-ups. Do not build speculative frameworks or implement optional features ahead of the primary flow. Use the following delivery order across the authorized initiatives: primary functionality and integration first; then evaluate non-blocking quality and reliability, performance and efficiency (including token use, latency, storage and cost), and optional UX or architectural improvements. These later categories are candidates for separate admission, not automatically authorized phases or prerequisites for primary delivery.
- Apply **minimum necessary system design** (KISS, YAGNI and reuse-first): satisfy the primary flow with the fewest moving parts, dependencies, persistent states and operational steps that preserve required contracts and safety. Prefer native Harness capabilities, then existing plugin interfaces, then a small local extension; introduce an independent component only when those options demonstrably cannot meet an authorized requirement.
- Keep one authoritative owner for each fact, policy and operation. Reuse established storage, lifecycle, configuration and authorization boundaries rather than adding parallel state, duplicate APIs, orchestration layers or synchronization mechanisms. Prefer direct composition and narrow interfaces over speculative abstractions; preserve necessary isolation and named extension seams.
- Avoid enterprise-grade abstractions, unnecessary infrastructure, premature scalability work, and complex multi-tenant administration. Before adding a plugin, service, database, background worker, dependency, shared framework or configuration layer, identify the concrete unmet requirement, why reuse is insufficient, and the minimum justified addition. Prefer fewer runtime dependencies, configuration knobs and deployment steps. Do not automatically develop new UI features.
- Minimize the change surface as well as the system surface: modify only the authorized paths and essential behavior, retain compatible defaults, and remove obsolete code only when necessary for the authorized change and verified safe. Record non-blocking simplifications as candidates instead of undertaking unrelated cleanup or refactoring. Minimality is not a reason to omit required authorization, cancellation, data integrity, failure handling, regression tests or acceptance evidence.
- When sufficient evidence already exists, implement and verify instead of repeating planning or research. Keep documentation concise and progressively disclosed, update the normative owner as implementation changes, and link to existing guidance instead of duplicating it.

### Select the development mode

The main Agent selects one mode from the current task requirements and actual risk. Reassess only when material evidence changes that risk. These are development-policy choices, not production runtime configuration.

| Mode | Application | Execution and verification |
| --- | --- | --- |
| **A — Rapid Development** | Default for ordinary personal-use features: new functional entry points, localized implementation, routine integrations, non-critical behavior changes, documentation, configuration and development tooling | Implement the smallest usable flow and essential integrations; run minimum sufficient Smoke or Fast verification; defer non-critical test expansion and optional polish; avoid routine independent reviews; consolidate compatible authorized packages and continue through eligible work without unnecessary confirmation. |
| **B — Balanced Development** | Public interfaces, cross-component contracts, execution state machines, concurrency or lifecycle, storage or persistence, authorization or data isolation, cancellation and recovery | Run focused functional and risk-specific regression checks, normally through Affected Integration. Expand only enough to prove the affected behavior; bounded cross-component work does not automatically require Full verification. |
| **C — Release Hardening** | Release preparation, major architecture changes, Harness upgrades, significant dependency changes, broad or uncertain integration risk and explicitly requested quality-consolidation programs | Apply the existing comprehensive `api` and `release` procedures and all task-specific release gates. |

An explicit task gate always overrides the mode default. Mandatory authorization, safety, data-integrity and acceptance checks apply in every mode.

### Triage issues by main-flow impact

Apply this procedure to design, implementation, debugging, review, verification, integration and recovery. Classify findings by actual impact on the authorized primary flow and mandatory acceptance, not by severity labels alone. Use bounded read-only diagnosis when the impact is not yet established. Do not assume a finding is non-blocking when required acceptance or safety is uncertain.

- **Functional Blocker — the requested primary functionality cannot work or mandatory acceptance fails:** This includes an unusable primary path, unmet required dependency, failed mandatory check, or unresolved safety, authorization or data-integrity concern. Resolve an already authorized in-scope blocker directly and verify the correction. For a newly discovered out-of-scope blocker, record evidence, impact, options and a recommendation; pause only the affected work and its dependents and request an owner decision before implementing a repair, workaround or scope expansion. Do not automatically retry or weaken a gate.
- **Non-Blocking Issue — the primary flow and mandatory acceptance remain intact:** Record the finding, evidence, affected scope, impact and potential follow-up in the task evidence or handoff. Continue development without immediately repairing, refactoring, benchmarking or expanding tests solely for that issue. Evaluate the recorded issue later and obtain separate roadmap admission before executing its follow-up.
- **Optional Optimization — improvement is useful but not required for the authorized flow:** Performance, token reduction, code cleanup, additional coverage, better abstraction, optional UX and extended compatibility normally belong here. Defer until the relevant functional initiative is complete and the owner admits the follow-up. Do not turn every review finding into an immediate implementation task.
- Keep issue records task-scoped and separate from authorization: work ID, finding, evidence reference, impact on the primary flow or required gate, disposition, options or suggested follow-up, and any owner decision. Independent eligible work may continue when it does not execute an out-of-scope blocked correction or weaken the primary flow's gates. If bounded diagnosis cannot establish that required acceptance remains intact, keep the affected work pending rather than declaring it passed. Apply this policy also to pre-existing findings; discovery does not authorize their repair.

### Continue authorized programs

- Automatically continue through eligible work packages in an authorized development program without requesting confirmation between tasks, except when an out-of-scope blocker requires the owner decision above. Prefer packages that advance or complete an initiative's primary flow over optional refinement. When one primary flow is delivered, move to the next eligible major initiative within the authorized program instead of automatically starting its deferred improvements. The roadmap and explicit requests determine eligibility; do not reorder required dependencies, admit unrelated features, bypass HOLD/NO-GO decisions or silently expand the authorized program.
- Combine closely related authorized changes into bounded functional batches under the procedure below. Parallelize independent work in separate worktrees and serialize shared ownership.
- Use authorized subagents when useful without imposing a specific model requirement unless explicitly assigned. Existing delegation, routing and locality procedures still apply.
- When a task is blocked, record the blocker, pause an affected out-of-scope main-flow correction pending its required owner decision, and continue only independent eligible work. Do not treat an optional unsupported capability as a blocker for otherwise usable functionality; record its limitation and any separate acceptance instead.

### Deliver bounded functional batches

Consolidate closely related authorized packages when they share a coherent functional boundary. Implement in dependency order, use lightweight checks while iterating, reuse shared fixtures and valid evidence, and avoid repetitive documentation updates after every small modification. Run targeted verification when risk-sensitive behavior changes and broader integration verification at the completed functional boundary. Prefer one meaningful integration and review boundary for the coherent feature over repetitive micro-package gates.

Preserve worktree isolation, exclusive file ownership, required dependency order and every mandatory integration gate. Do not consolidate unrelated changes or tasks with incompatible ownership. A roadmap row that explicitly requires per-package integration keeps that requirement.

### Record functional maturity separately

Functional maturity describes delivered scope; verification outcomes describe observations. Never equate implementation with complete acceptance.

| Maturity | Meaning |
| --- | --- |
| **L1 — Functional** | The essential primary flow is implemented and demonstrated at the recorded scope. |
| **L2 — Integrated** | Required components collaborate successfully and the requested functional flow is complete. |
| **L3 — Reliable** | Applicable recovery, robustness, failure-handling and risk-sensitive requirements are verified. |
| **L4 — Optimized** | Relevant performance, efficiency, quality and cost targets are evaluated and achieved. |

Prioritize L2 across major authorized initiatives before substantial optional L3/L4 work. Mandatory safety, authorization, data-integrity and task-specific reliability requirements still apply at every maturity level.

Record actual verification independently as **PASS**, **FAIL**, **DEFERRED**, **SKIPPED**, **UNVERIFIED** or **NOT APPLICABLE**, with scope and evidence. A maturity claim cannot convert a deferred, skipped, unknown or failed check into a pass. Keep roadmap admission and acceptance semantics unchanged; maturity labels are evidence metadata, not another task-management system.

### Evidence-driven validation programs

- Map each validation package to delivered work IDs and reuse their source, fixtures and valid dated evidence. Validation does not recreate a delivered implementation or reopen a completed optimization program. Add task-local fixtures only for a demonstrated current contract gap.
- Keep static/offline validation Active only within its roadmap scope. Real inference, scoring authorization, provider spending, live profiles, runtime rollout and existing HOLD/NO-GO items retain their separate gates.
- Record observed behavior and its evidence layer in the program's existing evidence document. For every conditional item, give the owner a concise request naming the missing information, the available options and a recommendation; continue independent offline work while awaiting the decision.
- A green validation result establishes only the exercised contract and fixture scope. It does not establish real model quality, production rollout readiness or unobserved provider behavior.

## Isolate development tasks

Use one linked Git worktree per new change task, including fixes, upgrades and documentation edits. Use the roadmap ID or a short unique slug for an ad hoc request. Read-only discovery, reviews and diagnostics can run in the checkout being inspected. Resume existing work in its original checkout, including work already underway when this rule was introduced.

1. Inspect `git worktree list --porcelain`, current status, staged and unstaged diffs, affected untracked files and the last task handoff. Reuse a matching worktree only after verifying its repository, task, base and ownership. An already isolated checkout supplied by the host is sufficient. Keep independent tasks in separate directories. Shared file ownership rules still apply.
2. Resolve the requested base or use the source checkout's current commit. Record its full SHA and intended integration target. A linked checkout starts from committed content. Check for dependencies on uncommitted code, instructions, tests and roadmap changes. Keep the originating instructions in effect. If a required change is missing, use an authorized base containing it or defer dependent edits until it is integrated. Never sweep unrelated changes into a new task by copying the tree, stashing, resetting or switching the source checkout.
3. Choose an unused absolute path under the repository-root `worktrees/` directory: `<repository-root>/worktrees/<task-id>`. Create the parent directory when needed. Existing tasks resume in their original checkout without migration. Use a detached checkout by default to preserve the explicit branch policy. With explicit branch authorization, use a new unique task branch or an approved existing branch at the intended base. Never force an occupied branch, reuse a path based on its name alone or bypass a host denial.

For a new detached checkout, set `task_dir` to the checked path and run from the source root. Use the agreed commit instead of `HEAD` if specified.

```sh
base=$(git rev-parse --verify 'HEAD^{commit}') &&
git worktree add --detach "${task_dir:?Set an unused absolute task path}" "$base" &&
git -C "$task_dir" rev-parse --show-toplevel HEAD &&
git -C "$task_dir" status --short --branch
```

4. Verify the reported root and SHA before writing. Use that root as the working directory for every edit, child dispatch, verification command and evidence entry. Give each child the absolute root, task ID, base and exclusive file scope. A reviewer inspects the actual task diff read-only. Verify the child can operate in the intended root before dispatch. For concurrent independent tasks use disjoint files or serialize conflicting work.
5. Check local dependencies, ignored fixtures and the read-only Harness reference in the task environment. Never point generated outputs, writable databases or test profiles at another checkout. Worktrees share Git metadata and may resolve to the same Memory project via Git common directory. Keep disposable data and temporary paths task-specific. If worktree creation or access fails, report the exact constraint and continue only safe independent work. Do not silently edit the shared checkout.

## Integrate completed tasks

[Repository instructions](../AGENTS.md) authorize local commits, integration and cleanup of the verified task worktree for requested development. Complete the following steps per task in dependency order unless the user narrows the scope. A review, plan or verification request alone leaves Git unchanged.

1. **Confirm acceptance.** Check the final diff against task ownership and the required checks and reviews. Apply [main-flow issue triage](#triage-issues-by-main-flow-impact) to findings and failures: resolve authorized in-scope blockers directly, obtain owner confirmation before out-of-scope repairs, then rerun affected checks after authorized corrections. A missing or failed required result blocks integration. Record deferred findings, optional exclusions and separately scheduled live acceptance without claiming they passed.
2. **Commit only the verified change.** Recheck both worktree roots, tips, staged and unstaged changes, and untracked files. Inspect all task commits since the recorded base. Stage only task paths or hunks, inspect the staged diff and run `git diff --cached --check`. Stop if unrelated staged changes would enter the commit. Reuse existing task commits on resume.
3. **Integrate locally.** Locate the checkout of `main` with `git worktree list --porcelain`. Confirm the branch and a clean target. Record its tip as `<main-sha>`. If the task tip is already reachable, skip the merge. Inspect every incoming commit with `git log <main-sha>..<task-sha>` and the incoming changes with `git diff <main-sha>...<task-sha>`, including any commits inherited from the task base. Stop if the range includes unrelated or unverified work. Recheck both tips before merging and repeat the inspection if either changed. Prefer `git merge --ff-only <task-sha>`. If histories diverged, inspect both sides and use a normal merge only for compatible changes. Stop on ambiguous ownership or conflicts. Preserve local work without stashing, resetting or rewriting history.
4. **Verify the result.** Run `git merge-base --is-ancestor <task-sha> main`, inspect the target diff from its previous tip, confirm the integrated content and clean working tree, and check for unexpected integration differences. For a clean fast-forward, reuse complete pre-integration evidence when relevant committed content, contracts/dependencies, fixtures/configuration and runtime requirements are equivalent. Rerun affected verification after conflict resolution, new interacting changes, dependency/runtime changes, incomplete or stale evidence, or when a task-specific gate requires a fresh run. Repeat required review for material integration changes. Do not repeat the complete API suite after every small integration. If verification fails, report the merge and the failure separately and pause dependent tasks. Resume from the failed step after correction.
5. **Remove the task worktree.** After required checks pass on `main`, work from the main checkout and recheck the registered task path, current task tip and its reachability from `main`. If cleanup already removed the task path, verify the recorded tip is reachable and the path is absent from the worktree list before marking cleanup complete. Check `git status --porcelain=v1 --untracked-files=all --ignored=matching` in the task worktree. Remove only when staged, unstaged and untracked work is clear, any ignored files are confirmed disposable, and no active task or process still needs the directory. Inspect ignored directories before treating their contents as disposable. Honor any request to keep it. Use `git worktree remove <task-path>` without force and confirm removal with `git worktree list`. If a check is inconclusive or removal fails, keep the worktree and report the blocker.

Report the task ID, worktree path and cleanup status, base and task SHAs, local main SHA, checks, review and remaining acceptance. Distinguish pending, committed, merged and verified states. Pushing, branch operations and cleanup of unrelated worktrees require separate authorization.

## Establish the runtime and source baseline

Use Node 26 with `node:sqlite`, npm, and pnpm. Check the installed Desktop runtime separately from the shell and the [recorded release baseline](plugins/implementation.md#current-baseline). Use `DSH_EXPECTED_VERSION` when verification requires an exact runtime version.

```sh
git status --short
git diff --stat
git diff --cached --stat
node --version
pnpm --dir dsh-memory install --frozen-lockfile
```

Install dependencies only when needed. Memory requires the matching native sqlite-vec package for the current operating system and CPU. Use disposable directories, synthetic sessions, and mock providers. Keep credentials, profile databases, and private traces out of fixtures.

Distinguish three extension surfaces:

1. **Public in-process Host contracts** such as `ctx.tools`, `ctx.sessionQuery`, `ctx.tokenMeter`, `ctx.compaction`, prompt services, and subagent services. Plugins can use these through their declared Cordis context.
2. **Out-of-process SDK protocol methods**, which do not automatically expose those Host services. Verify the protocol instead of inferring parity from an exported Host class.
3. **Internal implementation helpers**, which are read-only design evidence and not supported extension contracts.

Runtime Inspect establishes mounted public contracts. Source establishes behavior and limitations. Even matching checkout and installed versions do not prove that the running profile loaded this checkout.

### Inspect Harness instructions and session behavior

Use the local Harness checkout for the specific integration question and record its revision and version separately from the installed Desktop and SDK package versions. Classify the capability as a supported public contract verified in the target runtime, public but runtime-unverified, internal, experimental, or unavailable. Use supported public contracts for implementation. Keep the Harness session event log authoritative and check the [session lifecycle](../deepseek-harness/docs/subsystems/session.md) and [session query surface](../deepseek-harness/docs/subsystems/session-query.md) before adding recovery or history infrastructure.

- **Skill discovery and loading.** Keep project skills in `.agents/skills/<name>/SKILL.md` at the nearest Git root, with `name` and a short `description` in YAML frontmatter. Keep scripts and references alongside their entry and link to them by relative path. The [filesystem skill provider](../deepseek-harness/docs/subsystems/skills.md#local-discovery-priority) discovers this root without extra configuration when mounted. Do not keep duplicate entries in `.dsh/skills`: the provider gives that root priority. The model-facing catalog shows only the name and description; `skill({ name })` loads the selected body for the calling agent's cwd and host. Load linked resources only when needed. The [skill tool](../deepseek-harness/packages/skill/tool-skill/src/index.ts) also accepts `/<name>` for user-invocable skills. If invocation is unavailable, open the entry directly.
- **Instruction precedence.** The [workspace instruction loader](../deepseek-harness/packages/context/agent-instructions/src/index.ts) and its [renderer](../deepseek-harness/packages/context/agent-instructions/src/render.ts) apply path-scoped instructions, with narrower applicable guidance taking precedence subject to the instruction hierarchy. Check [instruction discovery](../deepseek-harness/packages/context/agent-instructions/src/files.ts) for cwd or host questions. Read narrower files before editing their paths even when the host only surfaced the root instructions.
- **Delegation and lifecycle.** The [native child tool](../deepseek-harness/packages/subagent/tool-subagent/README.md) documents a fresh child's separate conversation and a fork's exclusion of the in-flight turn. Tool exposure and model selection depend on the provider, preset, and host settings. The native tool performs live route authorization and owns child startup and outcome delivery. Check actual tool availability and child execution evidence in the target host. A fork without explicit model fields cannot carry a selected endpoint.

## Progressive discovery and budget

Assign each source domain one primary owner. Use the [task paths](README.md#task-reading-paths) when the work item does not already link the relevant sections. Start at the public interface, manifest/registration and affected tests; locate headings, symbols or matching work IDs before reading exact ranges. Read whole files when needed to establish behavior. **Stop expanding context once the objective and authorization, allowed file scope, relevant contracts and dependencies, material risks, acceptance and verification method are established.** Record the established context and remaining unknowns. Do not scan the full repository or all documentation to fill an unspecified information gap. Reopen discovery only for a named missing input, contradictory evidence, changed dependency, safety concern or failed mandatory check. Additional targeted reading remains available whenever correctness or safety requires it, and no context-saving rule may omit required evidence or verification.

Reuse valid evidence, relevant session context, task summaries, compact handoffs, and existing artifacts before new discovery. Avoid redundant source reads, unnecessary full-repository scans, repeated tests of unchanged work, and duplicated documentation. Revalidate only observations and checks whose inputs changed. Keep handoffs and final reports compact. Preserve the soft token budgets and reassessment mechanisms below without introducing new hard limits.

Estimate child input and reserved output separately before selection. These are starting ranges for the combined child budget.

| Work | Estimated tokens |
| --- | --- |
| Focused documentation | 4,000–8,000 |
| Routine implementation or focused review | 8,000–16,000 |
| Complex implementation or architecture review | 16,000–32,000 |
| Large consolidation | Set a budget per phase and for the whole task |

For an ordinary development batch, use a soft budget of 80,000 cumulative tokens and reassess at 120,000. For large consolidation, use a soft budget of 200,000 cumulative tokens and reassess at 300,000 unless the owner specifies different limits. At reassessment, review coverage and prune duplicate reads and requests. Never weaken mandatory verification to meet a budget.

Track actual cumulative provider usage across lead and child calls, including retries, where available. Report provider input, output, cache, and reasoning where available, with gaps identified. Keep estimates separate from actual usage. The selector's context estimate checks route fit and cannot enforce cumulative spend. See the [child budget contract](plugins/operations.md#child-context-budget).

## Delegate and review

The lead owns architecture, development scope, task decomposition, dependencies, Agent selection, integration and acceptance and can implement and verify authorized work directly. Inspect the executing host's available native Agent types, registered models, reasoning modes, capability metadata, execution permissions and routing requirements. Decide whether each responsibility needs direct execution, an implementation Agent, a specialized investigation or debugging Agent, an independent reviewer, or deterministic tooling. Choose by actual task requirements and available capabilities. Honor explicit user assignments and host restrictions. Historical execution records do not assign future work.

Delegate only when authorized and useful, with expected benefit greater than handoff and integration cost. Combine compatible responsibilities when that reduces context and coordination overhead. Do not hardcode model names, Agent counts, reasoning efforts or role-to-model mappings, and do not require separate architecture, implementation, review and verification Agents for every ordinary feature. On hosts without a required routing service (for example, a Codex or other compatible host), use the host's native delegation controls and enforce applicable authorization, locality, tool, and model restrictions. If a required constraint cannot be enforced, stop that dispatch. An unavailable required selector never permits switching to an unrouted child. Direct work needs no specific selector or model.

Give the child a self-contained objective, allowed files, constraints, verified references, and acceptance criteria. Request a compact report with a task-specific format and length target within the reserved output. Ask for changed files and check outcomes for implementation, evidence and conclusions for investigation, or findings for review. Include blockers and unresolved checks when applicable. Keep the complete parent conversation, private payloads, and recovery IDs out of the handoff. Assign disjoint file scopes for parallel edits.

### Compact role handoffs

The [offline role-handoff renderer](../scripts/prompt-eval/role-handoffs.mjs) accepts only `role`, `work`, `objective`, `allowedFiles`, `references`, `currentState`, `evidence`, `constraints`, `acceptance`, `nextAction`, `outputContract` and `maxBytes`. It renders the eleven contracted snake_case fields, reuses the matching generic task template and rejects model/host/routing assignments, parent conversations, accessors and invalid scopes. The caller derives file scope from the authorized task context; rendering a handoff grants no authorization.

| Role | Generic task | Required result |
| --- | --- | --- |
| Lead | Planning | Integration decision, dependencies, acceptance and next action |
| Implementation | Implementation | Bounded changed files, behavior and actual checks |
| Review | Review | Read-only findings with evidence or an explicit review result |
| Verification | Verification | Actual command outcomes, coverage and remaining acceptance |
| Debugging | Debugging | Reproduction, confirmed cause or hypotheses and the authorized next step |
| Research | Research | Evidence-based findings, limitations and a decision recommendation |

Review, verification and research handoffs require an empty edit scope; implementation requires explicit allowed files. Use direct execution for routine work when delegation adds overhead. Model selection remains with the authorized Host and Routing procedures below, never with the reusable handoff.

For every DSH child or other dispatch governed by project routing, use the [selector contract](plugins/operations.md#from-delegation-to-recommendation) and apply these additional checks.

1. Resolve effective Model Routing, `llm-pi-ai`, and host `allowedModels` configuration to canonical provider/model IDs without editing production configuration.
2. Set the combined input/output budget and, when known, the `handoff` breakdown for system, tools, task, evidence, images, and reserved output.
3. Call `select_subagent_model` with the actual task, effective locality requirements, tools/images, stable non-sensitive work ID, and `strictModel` for an assigned endpoint. Use `editScope: routine` or `complex` only for `edit` or `unknown`. Configured and inherited locality still apply when a caller permits remote inference. For a strict request, resolve any alias and check the returned endpoint against the assignment.
4. Bind the returned provider and model through the native child tool and start its description with the exact `descriptionPrefix`, then a space and the task label. A missing selector, unavailable binding, null or mismatched route, or host rejection stops the dispatch. Record the concrete blocker and preserve the assigned model.
5. Verify requested, selected, and actual execution evidence through read-only Routing or Observability records. Treat unavailable execution evidence as pending.

Reuse child context for related follow-up work only when the host supports it, the reuse is authorized, and the context remains relevant. Apply the same routing checks on reuse and keep independent reviews isolated from implementation child context.

Use focused diff review and existing checks for routine work. Under the [current roadmap policy](roadmap.md#select-work), external independent review is optional for the current queue and newly admitted work and does not gate admission, integration or acceptance unless the owner explicitly makes it a current task requirement. This supersedes older forward-looking review requirements without changing dated delivery evidence. When review is used or required, use a fresh, independent, read-only reviewer with fresh context, particularly for complex implementation, security or authorization, storage or migration, concurrency, native SDK integration, cross-plugin contracts, or significant architecture changes. For routed reviews use `task: review` and enforce any explicit endpoint assignment. If a required reviewer is unavailable, record the outstanding review and keep acceptance pending. The reviewer checks changed files, high-risk source ranges, acceptance criteria, and actual test evidence. Each finding gives severity, path and symbol or line range, evidence, impact on the primary flow and mandatory acceptance, and a proposed correction. Apply [main-flow issue triage](#triage-issues-by-main-flow-impact) rather than automatically repairing findings based on severity. Do not waive unresolved mandatory safety or acceptance requirements; resolve authorized in-scope blockers, obtain owner confirmation for out-of-scope corrections and repeat applicable focused review after material authorized corrections.

### Use available workflow tools

Use project-scoped Memory recall for verified decisions and constraints when authorized. Respect autoRecall and autoSave. Keep temporary analysis, unverified conclusions, and duplicate documents out of durable Memory. Use Context for pressure estimates and authorized history reads when available. Custom write compression follows its own admission gates. Use Model Provider account and usage metadata only when relevant and authorized.

Consult Observability workflow signals at phase boundaries when available. Inspect repeated failures and prior work before retrying. Use checkpoints only within the existing authorization and settings. Otherwise, keep a short handoff with work ID, completed steps, changed files, checks, blockers, and next action. On resume compare it with the current tree and revalidate pending work. See [workflow governance](plugins/operations.md#workflow-governance). Optional services can be absent during ordinary development.

## Choose the checks

Select the smallest verification level that proves the affected primary flow and mandatory acceptance. Change impact and task-specific gates control the level; changed-file count alone does not. Every level includes relevant functional regressions, applicable syntax/schema/configuration checks, and staged/unstaged whitespace checks. Missing, unavailable, skipped and unverified results remain visible and never count as passes. Do not add optional benchmark, quality or UX campaigns merely because an improvement is possible, and do not require Desktop GUI verification unless explicitly requested.

### Verification levels

| Level | Default application | Required verification |
| --- | --- | --- |
| **Level 0 — Smoke** | Low-risk Rapid Development with a demonstrable representative primary flow | The smallest applicable syntax/compilation, loading/registration, entry-point, configuration/interface checks and one representative primary-flow execution. Require only categories relevant to the change. Use `smoke --test <representative-test>` for code; documentation-only changes need no test fixture. Risk-sensitive paths automatically escalate. |
| **Level 1 — Fast** | Documentation and Skills, simple configuration, routine fixes, small features, localized code, development helpers and example synchronization | Relevant focused tests and primary-flow regression; applicable docs/schema/configuration and Git checks. Unrelated plugin suites, SDK checks, complete API verification and independent Agent review are not required. Integration may proceed when the applicable Fast checks pass. |
| **Level 2 — Affected Integration** | Cross-plugin or public/tool contracts, complex features, shared dependencies, storage/migration, concurrency/lifecycle, routing and authorization | Affected component suites, direct dependents/interfaces, required contract/integration checks, applicable SDK/Host verification, and risk-specific failure/recovery checks. Expand only enough to bound and prove the affected primary flow. |
| **Level 3 — Full** | Harness upgrades, major architecture, broad or uncertain impact, release preparation, significant dependency upgrades, integrated major-batch regression and explicit full-verification requests | Preserve the complete `api` and `release` procedures below. Full verification is never the automatic default for an ordinary localized task or development package. |

Use `api` when impact cannot be reliably bounded. An explicit work-package acceptance gate always wins over the default level. Automated inspection and recommendations create no authorization and cannot waive that gate.

| Change type | Minimum verification |
| --- | --- |
| README and examples | Relevant docs and example checks |
| Skills and development documentation | Docs checks and the affected workflow exercise |
| Development helpers | Focused helper tests |
| Model configuration | Schema, model-reference and affected configuration tests |
| Routine bug fix | Reproduction and relevant regression |
| Localized function | Relevant unit or contract tests |
| Ordinary feature | Functional primary-flow and focused regression tests |
| Cross-plugin contract | Affected component and interface integration tests |
| Host API | Relevant SDK and Host contract verification |
| Database migration | Migration, recovery and data-integrity verification |
| Security or authorization | Relevant denial, isolation and authorization tests |
| Harness upgrade | Full API, SDK and release verification |
| Major release | Complete required release verification |

Retain checks that prove primary functionality, existing mandatory task gates, relevant compilation and registration, confirmed primary-flow defect regressions, necessary authorization/isolation/cancellation/state integrity, and existing public contracts. Prefer existing tests or deterministic executable examples over extensive new fixtures.

Where non-critical, defer extensive edge cases, large compatibility matrices, exhaustive mocks, optional UI/Desktop validation, performance and stress benchmarks, multi-model quality evaluation, coverage-driven expansion, repeated validation of unchanged components, and non-blocking robustness or code-quality refinement. Do not delete useful existing tests for speed or introduce arbitrary test-count/coverage targets. Do not repeat successful verification while relevant source, contracts, dependencies, environment and fixtures remain equivalent; preserve valid evidence across compatible development and integration steps.

For a failed mandatory focused check, establish whether it is caused by the current change, an environment limitation or a pre-existing problem. Keep uncertain outcomes open and follow [main-flow issue triage](#triage-issues-by-main-flow-impact). An unrelated failure may be deferred only with evidence that it does not invalidate this task's required acceptance; never weaken a required gate because it fails.

### Change-aware selection

```sh
verify=.agents/skills/dsh-plugin-dev/scripts/verify.mjs
node "$verify" smoke --test .agents/skills/dsh-plugin-dev/scripts/verify.test.mjs
node "$verify" fast
node "$verify" affected
node "$verify" inspect
node "$verify" inspect --base HEAD~1
node "$verify" fast --base HEAD~1
node "$verify" affected --component agent-provider
node "$verify" fast --component memory
node "$verify" fast --test .agents/skills/dsh-plugin-dev/scripts/verify.test.mjs
node "$verify" prompt
node "$verify" helpers
```

`smoke`, `fast` and `affected` inspect staged and unstaged paths relative to `HEAD`, relevant untracked files, and renamed/deleted paths. `--base <revision>` adds the explicit ancestor-to-current committed range, so a clean working tree with committed task changes still receives verification. Without changed paths, these scopes stop and require `--base`, `--component` or `--test`; a clean tree alone proves nothing. Repeat `--component` or use a comma-separated list. Explicit `--component`/`--test` selection overrides automatic file mapping when that mapping is insufficient, but does not reduce mandatory task acceptance.

`smoke` runs only representative `--test` paths plus applicable documentation/plan and Git checks. Low-risk runtime changes require an explicit representative test instead of silently running a whole component; use `fast --component` for focused regression. Smoke accepts only `docs`/`plan` component selection. Risk-sensitive or unknown paths escalate to Affected Integration or complete API even when a representative test is explicit, and the requested test is retained during Affected Integration.

The selector reuses component ownership and a deliberately small direct-dependent map: Observability changes add Context, Routing and Agent Graph consumers; Agent Provider changes add Routing and Agent Graph; shared Platform Contracts changes add all eight plugins and the contract suite. Routing, storage/migration, authorization and public contract paths select Affected Integration. Multiple affected components select Affected Integration even when `fast` was requested. Unknown or ambiguous paths select complete `api`. Explicit `affected` expands direct dependents; explicit `fast` stays within the named scope unless automatic risk escalation applies. No source dependency graph or persistent orchestration state is built.

`smoke` provides minimum primary-flow selection; `fast` runs only selected component/helper/Prompt suites and applicable docs/plan checks. `affected` adds direct dependents and SDK checks for mapped Host/tool contract paths. `prompt` runs `scripts/prompt-eval/*.test.mjs`; `helpers` runs deterministic Skill and root development-helper tests. Existing explicit component commands retain their behavior. Bare `verify.mjs` and explicit `api` remain the same comprehensive gate; neither is redefined as a reduced scope.

### Existing explicit scopes and comprehensive gates

```sh
node "$verify"
node "$verify" api
node "$verify" context
node "$verify" airtable
node "$verify" model-provider
node "$verify" docs
node "$verify" memory
node "$verify" routing
node "$verify" observability
node "$verify" plan
node "$verify" all
node "$verify" sdk
node "$verify" release
node scripts/acceptance/core-api.mjs
node scripts/acceptance/core-model-switch.mjs
node --test .agents/skills/dsh-plugin-dev/scripts/*.test.mjs
```

| Scope | Coverage | Additional requirement |
| --- | --- | --- |
| Single plugin | Its source tests, including relevant tools and owner routes | Reproduce the old failure where practical and test the public tool or handler |
| `docs` | Local links, anchors, JSON examples, fences, and whitespace | Review commands, external references, and diagrams manually |
| `plan` | `docs` plus roadmap/work-package/acceptance/artifact consistency | Review prose safety, dependencies, ownership, review requirements, and evidence manually |
| `inspect` | Read-only Git changed-file/component detection, Active/Waiting work and dependency status, linked-evidence consistency and risk-based recommendations | JSON evidence remains `unverified`; recommendations create no authorization and never waive mandatory acceptance |
| `all` | Eight source suites, deterministic platform contracts and Memory evaluations, and E1 when present | Inspect skips and untracked dependencies |
| `sdk` | Installed validators, checkout modules, synthetic services | Runs with Electron in Node mode using disposable fixtures |
| `api` (default) | `all`, `plan`, and `sdk` | A missing installed SDK fails the gate. Record live Host API evidence separately where the work package requires it. |
| `release` | Default `api` checks plus eight isolated packages | Record every skip, exclusion, and remaining API acceptance check |

Successful test execution uses Node's native spec reporter with captured output and prints only scope, selected suites, total/passed/failed/skipped/unverified counts, duration and final outcome. Failed commands retain their complete test names, assertions, source references, stacks and diagnostics, and preserve nonzero exit status.

The two ACC-CORE-01 probes run separately from the verifier. `core-api.mjs` exercises the native child runtime, route authorization and matching Runtime, Session and Trace attempts. `core-model-switch.mjs` uses the public in-process Typert Gateway and installed Session Controller to verify a same-Session model change, an unaffected peer Session and guest denial. Both use disposable SDK profiles and scripted local adapters; neither verifies the running Desktop profile.

Run the applicable source suite first for each implementation package and use focused checks during iteration. Focused `memory` runs both production Memory tests and every deterministic `dsh-memory/eval/*.test.mjs` suite; live Ollama/provider evaluations remain separate. Use `sdk` for tool schema, registration or endpoint changes or where the work package requires it. Use `plan` for roadmap or plan changes and `docs` for documentation-only changes where no structural plan changes apply. Use the release procedure for release acceptance.

Run `DSH_EXPECTED_VERSION=0.4.0-rc.1 node "$verify" release` for the current release target. Set `DSH_APP` for an alternate application and `DSH_VERIFY_TIMEOUT_MS` for a longer subprocess timeout. Missing SDK or optional Harness links are unverified, not passes. The helper checks staged and unstaged whitespace; inspect new files separately.

```sh
node scripts/release-matrix.mjs
node dsh-memory/eval/eval-bilingual.mjs
node --test dsh-memory/eval/compare-recall.test.mjs dsh-memory/eval/benchmark-profiles.test.mjs dsh-memory/eval/chinese-recall.test.mjs
node dsh-memory/eval/compare-recall.mjs
node dsh-memory/eval/chinese-recall.mjs
node dsh-memory/eval/challenge-recall.mjs --sweep
node dsh-memory/eval/fact-recall.mjs
node --test experiments/e1/test/*.test.mjs
```

The release matrix checks each copied plugin without siblings and validates pack metadata. The Context V2 sibling envelope case and Context `retrieval-memory-integration.test.js`, Routing `agent-execution.test.js`, Routing's shipped external-Agent composition case, and Agent Graph `integration.test.js` plus the cross-plugin `intelligence-integration.test.js` are excluded in isolation, and the Observability lifecycle case skips there; every excluded repository case must pass in the repository. Agent Provider installs its locked dependencies for isolated source tests; ordinary packed installation and the disposable Host probe are separate checks. Agent Graph's isolated context tests copy their three pure Prompt-renderer development assets without exposing a sibling plugin. Memory evaluations use deterministic embeddings unless an explicit local Ollama run is requested. Label simulated and real provider evidence separately and do not infer live quality from them.

The `all` and `release` scopes run the pure `platform-contracts/test/*.test.mjs` suites and every deterministic `dsh-memory/eval/*.test.mjs` suite (loopback vectors are mocked). Live Ollama runs (`--ollama`, `chinese-recall.mjs`, `benchmark-profiles.mjs`, `compare-recall.mjs --ollama`) and live provider testing remain separate and are never part of the default deterministic suite. Use the focused evaluation commands above when changing their scripts or fixtures.

## Compute profiling

Use the CMP-00 profiler only with its bounded synthetic fixtures. It calls the current Context planner, Memory search, Observability overview and Routing scorer without provider, Desktop or live-profile access. Run a fast smoke check before recording a baseline; write each accepted baseline to a new dated evidence file rather than overwriting history.

```sh
node scripts/compute-profile.mjs --scale smoke
node scripts/compute-profile.mjs --scale baseline
```

The example prints JSON to stdout. The profiler overwrites the destination supplied to `--output`. Choose an unused path before recording a run. Use `node scripts/compute-profile.mjs --compare-memory --scale smoke` for the [CMP-00A comparison](plugins/compute-engine-proposal.md#controlled-comparison). This mode refuses an existing output file. It measures current SQL on two fixture schemas. To measure current search without the experimental index, run `node scripts/compute-profile.mjs --workloads memory --scale baseline`.

For the [Memory scale probe](../scripts/compute-memory-scale.mjs), run `node scripts/compute-memory-scale.mjs` first (100 rows). The separate `--100k` option runs only the approved 100,000-row, 1,024-dimensional synthetic fixture. Reserve 2 GiB of free temporary space and eight minutes per invocation. The process checks file sizes periodically and elapsed time between synchronous operations. These are cooperative budgets. Each mode uses five warmups and 100 measured calls in the large run. Capture stdout to a fresh file. The output includes one untimed diagnostic search per mode with branch timings and static SQLite cosine function locations. These locations cannot count runtime invocations. Run `node --test scripts/compute-memory-scale.test.mjs scripts/compute-profile.test.mjs` to check the small paths.

The baseline is a moderate source-measurement workload, not a proposal-scale capacity test. Keep the seed and reported dataset shapes fixed for comparisons. Use `--workloads context,memory,observability,routing` to select a subset and `--iterations` or `--warmup` only to change sampling, not dataset scale. Setup is separate from operation loops. Wall time and throughput exclude timer yields; process CPU and filesystem counters cover the whole measurement interval, including yields. `fsRead` and `fsWrite` are operation counters, not bytes. Node 26 reports raw maximum RSS in KiB as a whole-process high-water mark. These operations are synchronous, so event-loop delay tracks their blocking wall time and is not a background-work SLO measurement. The baseline Routing pool replicates one capability profile rather than exercising diverse capability-resolution branches. Do not compare latencies across unlike workloads or infer Rust benefit from these measurements alone.

Worker and recall probes stay development-only until admitted. `scripts/compute-async-eval.mjs` and `scripts/compute-async-worker.mjs` evaluate bounded asynchronous offload; `scripts/compute-normalized-eval.mjs` compares the rejected pre-normalized dot-product storage; `scripts/compute-recall-eval.mjs` and `scripts/compute-quantize-eval.mjs` run the int8 recall-quality protocol. Each has a focused `.test.mjs`. They run on disposable fixtures and change no production search path or default.

## Native compression characterization

Stock `/compact` and automatic Host compaction are native capabilities. Custom N3–N5b write execution is not active because the reviewed Host lacks the required public pre-commit and exact-plan authorization contracts. The [future-capability register](plugins/future-capabilities.md) owns re-entry conditions and the [native specification](plugins/native-compression-engine.md#acceptance-matrix) owns E01–E18.

Existing N0 commands are explicit stock-characterization probes using installed Electron, synthetic data, no provider, and no live profile. They are outside `release`. A zero exit means the characterization assertions ran; it does not make cancellation safe or admit a candidate.

```sh
ELECTRON_RUN_AS_NODE=1 '/Applications/DeepSeek Harness.app/Contents/MacOS/DeepSeek Harness' dsh-context/test/native-engine-sdk.mjs
ELECTRON_RUN_AS_NODE=1 '/Applications/DeepSeek Harness.app/Contents/MacOS/DeepSeek Harness' dsh-context/eval/long-session.mjs
ELECTRON_RUN_AS_NODE=1 '/Applications/DeepSeek Harness.app/Contents/MacOS/DeepSeek Harness' dsh-context/test/native-ownership-sdk.mjs
ELECTRON_RUN_AS_NODE=1 '/Applications/DeepSeek Harness.app/Contents/MacOS/DeepSeek Harness' dsh-context/test/native-persistence-sdk.mjs
```

- Preserve the stock return-microtask cancellation report as a negative control outside the release suite. Capture the ordered surface, protected sources, durable replay, and next model input independently when characterizing a candidate.
- Treat ownership/module fixtures as probe helpers, not production admission guards. A single resolved service does not prove exclusive ownership.
- Use the active SessionStore flush for persistence checks and verify reopen independently. Committed, Durable, and Delivered are separate.
- Optional image-offload, summary-error recovery ownership, and flush-fault injection remain not-exercised without a supported public seam.
- Do not add mock transaction cores, adapter-only backends, simulated automatic policies, or raw session appends to prepare for unavailable contracts.

When a future public capability arrives, re-inspect the installed contract, invalidate the old finding, and create a fresh roadmap item with the full candidate acceptance matrix. Never weaken a gate to make a fixture pass.

## Record verification evidence

Keep a temporary, task-scoped evidence ledger, not a second database. Each material row should name **revision or relevant dirty-tree identity · path and symbol/heading/range · observed fact · method and outcome · applicable scope (including runtime/SDK/config) · limitation · invalidation condition**. Link reproducible commands and existing evidence rather than pasting large payloads. A prior agent conclusion without material evidence is a lead, not a verified fact.

Record the selected development mode and [functional maturity](#record-functional-maturity-separately) separately from each actual **PASS**, **FAIL**, **DEFERRED**, **SKIPPED**, **UNVERIFIED** or **NOT APPLICABLE** result. Name explicitly deferred non-critical checks and their follow-up admission boundary. A mandatory unavailable or failed check retains its actual result and cannot be marked passed.

Reuse loaded instructions and observations only while source, runtime/SDK, configuration, authorization assumptions and acceptance criteria remain applicable. Invalidate affected rows on any change to those inputs or on contradictory evidence; refresh only the impacted observations. Give reviewers the changed ranges and evidence references so they can inspect current material independently; never reuse an implementation verdict as an independent review.

For each run record date, commit and dirty-tree identifier, exact command and scope, Node and DSH/SDK versions, fixture/model identity, pass/fail/skip counts, exclusions, and remaining host checks. Keep synthetic fixture, source, isolated package, installed SDK, actual runtime/Host API, live Desktop, and live provider/service evidence in separate fields. Identify simulated adapters and fallback paths explicitly. Do not add counts from overlapping scopes.

Treat dated entries as immutable history. Append a new entry and current baseline for a rerun instead of rewriting old counts. For documentation-only changes use `docs` or `plan`, inspect changed commands/examples, and run `git diff --check -- docs`; no plugin suite or complete API gate is required unless the task explicitly adds one. Reuse existing handoffs, Git identities and verification rows without creating a persistent test-result cache or evidence database. A valid link does not prove the referenced command or behavior.

For delegated work record work ID, terminal outcome and evidence source. Include requested, selected and actual endpoints and recommendation ID for routed work. Mark unavailable host evidence explicitly. Include the [budget estimates and usage records](#progressive-discovery-and-budget).

## Integration checks

- **Memory:** Exercise two projects and a fresh session. Test offline duplicate reuse, global/project pins, exact facts, deletion, expiry, checkpoint revisions, stale scope, and read-before-write. Keep service-dependent evaluations separate.
- **Routing:** Exercise strict and ordinary selection, disabled/unauthorized candidates, locality, no-route handling, and actual child evidence. Ensure discarded auxiliary calls are absent where strict semantics make them irrelevant.
- **Context:** Compare native and previous read results where CTX-QUERY-01 applies. Test nested replacements, >4,096 events, CJK/emoji, cancellation, stale references, owner denial, and no writes in every mode.
- **Observability:** Test duplicate/late events, decision/model-cost overlap, missing siblings, unknown usage/prices, separate currencies, and bounded queries. Telemetry failure cannot change functional results.
- **Connectors:** Verify one configured Airtable owner and native Model Provider credential selection, anonymous public catalog behavior, redaction, and synthetic authenticated reads.

## Release and rollback

1. Review changed guides, links, modules, and package file lists. Run the appropriate release scope and inspect every failure and skip.
2. Before a migration, create a consistent SQLite backup including committed WAL data. Rehearse upgrade, close, reopen, and rollback on disposable copies; compare IDs, lineage, indexes, evidence, and project boundaries.
3. Verify packages independently before the combined profile. Preserve configured write, learning, and recall defaults. Do not modify a running installation during local verification.
4. Roll back optional producers or new read paths first. Restore compatible builds and rehearse database restoration separately when an older reader cannot open migrated data. Disabling a plugin cannot undo committed Host compaction or provider calls.
