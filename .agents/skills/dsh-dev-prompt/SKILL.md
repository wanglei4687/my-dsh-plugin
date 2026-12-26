---
name: dsh-dev-prompt
description: Generate or revise copy-ready English development, continuation, review, debugging, and verification prompts for my-dsh-plugin from current repository evidence and user scope. Use when the user asks for the next development prompt, an execution prompt, or adaptive Agent allocation; do not execute the generated prompt.
---

# DSH development prompt generation

Apply [repository instructions](../../../AGENTS.md) and the [development skill](../dsh-plugin-dev/SKILL.md). Prompt generation is read-only: do not edit the roadmap, source, configuration, Git state or run the proposed work. The generated prompt does not itself admit new work or grant authorization.

## Establish the task

1. Inspect Git status, worktree identity, relevant staged/unstaged diffs and affected untracked files. Distinguish committed baseline, current changes, historical evidence and pending verification.
2. For general continuation, read the [roadmap selection rules](../../../docs/roadmap.md#select-work), the first eligible Active item and its [implementation evidence](../../../docs/plugins/implementation.md#current-baseline). For a named component or issue, narrow discovery to that scope, relevant contracts and actual findings. Follow the [reading paths](../../../docs/README.md#task-reading-paths).
3. Identify the functional objective, minimum usable primary flow, prerequisites, exclusive file ownership, non-goals, main-flow blockers, verification and acceptance. Select [Rapid, Balanced or Release Hardening](../../../docs/development.md#select-the-development-mode) from actual risk, or instruct the executing main Agent to make that selection. Reuse valid evidence; avoid repeating repository-wide review. Do not turn historical, blocked, conditional, HOLD or proposed items into active work. If no authorized task is eligible, return a proposed prompt requiring explicit admission and state the missing decision.
4. Choose the smallest useful next package or a closely related authorized functional batch. A multi-package program is appropriate only when requested or already admitted; make dependencies, exclusive ownership and integration boundaries explicit. Distinguish a requested design/review from implementation, and label proposed work IDs as proposals.

## Adaptive Agent policy

Include the following decision policy in the generated prompt whenever it involves development or substantial review:

- The main Agent owns task decomposition, architecture, scope, dependencies, Agent selection, integration, verification and final acceptance.
- Inspect the executing host's available native Agent types, registered models, capability metadata, reasoning modes, permissions and routing requirements. The main Agent chooses direct work or authorized delegation by complexity, specialization, tool ability, risk, context, latency, cost and concurrency.
- Do not hardcode Agent counts, model names, reasoning effort, or fixed role-to-model assignments unless explicitly required by the user or applicable host policy. Roles such as research, architecture, implementation, debugging, security, review and verification are candidates, not mandatory stages.
- Combine compatible responsibilities and delegate only when useful. Parallelize independent tasks with disjoint file ownership; serialize shared contracts, mutable state and integration. Use a fresh independent reviewer when required.
- Each child receives a compact task objective, allowed files, verified references, constraints and acceptance. Request concise evidence, actual outcomes and unresolved blockers. Do not share the full parent conversation or private payloads. Reuse evidence and authorized child context where supported.
- Follow [delegation and review](../../../docs/development.md#delegate-and-review). Preserve authorization, locality, required selectors and host denial. If a required constraint cannot be enforced, stop that dispatch; do not substitute an unauthorized Agent. Direct work remains available only when allowed.

## Compose the execution prompt

Use English for the copy-ready prompt and the user's language for surrounding explanation; default to Chinese for the executing Agent's final report. Use a compact, task-specific structure rather than copying the entire repository rules:

- **Authorization, objective and scope:** exact requested deliverable, explicit work-package authorization and Active roadmap admission when applicable, current baseline, findings, admitted work IDs and relevant references. Name the minimum usable primary flow.
- **Execution plan:** selected or adaptive development mode, ordered packages with dependencies, exclusive files, smallest primary-flow outcome and acceptance. Select direct work or delegate adaptively using the policy above. Continue through eligible authorized work without unnecessary confirmation and use one meaningful integration boundary for a coherent functional batch.
- **Development constraints:** load the current project skill; follow [feature-first priorities](../../../docs/development.md#personal-use-delivery-defaults); reuse existing public contracts and components; preserve optional service boundaries; keep Context read-only, Memory writes opt-in and disposable verification isolated. Follow [main-flow triage](../../../docs/development.md#triage-issues-by-main-flow-impact): resolve authorized in-scope blockers, defer non-blockers and optional optimizations, and request an owner decision before expanding scope for an out-of-scope blocker.
- **Verification:** choose [Smoke, Fast, Affected Integration or Full](../../../docs/development.md#choose-the-checks) from actual impact; include the minimum sufficient functional commands, explicit gates and evidence scopes. Explicitly defer non-critical edge-case matrices, optional UI/Desktop checks, benchmarks, multi-model evaluation, coverage-driven expansion and repetitive unchanged-component validation. Do not generate exhaustive test matrices or routine independent-review requirements for low-risk Rapid work. Never reduce an explicit task gate. No paid inference, live profiles, Desktop changes or external side effects without separate authorization.
- **Documentation, maturity and Git:** identify only affected design, roadmap and implementation-evidence updates. Record [functional maturity](../../../docs/development.md#record-functional-maturity-separately) separately from PASS/FAIL/DEFERRED/SKIPPED/UNVERIFIED/NOT APPLICABLE results. Follow the current repository worktree, local integration and cleanup policy; honor explicit narrower instructions. Do not push, create branches or include unrelated changes.
- **Final report:** use Chinese by default; include completed packages, actual Agent assignments and models when known, reasons for any reassignment/fallback, changes, functional maturity, actual checks and evidence, deferred verification, remaining blockers, pending acceptance and Git/integration status. Unknown values remain unknown.

For a short continuation request, return one executable prompt, not a restatement of all project documentation. For a requested prompt revision, preserve unchanged task requirements and alter only the requested policy or scope. For a proposed or blocked item, include the exact authorization or evidence prerequisite before implementation rather than directing execution.

## Check the generated prompt

Before returning, check that each executable task is actually authorized and admitted, the minimum usable flow and development mode match current evidence, ownership and dependencies are explicit, Agent allocation is adaptive, verification is minimal without reducing mandatory gates, non-critical deferrals and functional maturity are separate from actual acceptance, and continued execution stays within eligible authorized work. Proposed work must be clearly marked, with no unsupported claim or invented task status. Return the prompt without executing it.
