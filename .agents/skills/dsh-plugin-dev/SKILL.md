---
name: dsh-plugin-dev
description: Plan, implement, debug, review, verify and integrate my-dsh-plugin code, Desktop UI, documentation and project skills. Use for continuing the roadmap, selecting the next batch or checking delivery evidence.
---

# DSH plugin development

## Route the request

Apply [AGENTS.md](../../../AGENTS.md) and narrower instructions. Check Git status, affected untracked files and both staged and unstaged diffs. Preserve existing edits. Use the [task contract](../../../docs/development.md#scope-the-task) to separate analysis, implementation and acceptance.

- Follow the specific request. Planning, review and reporting alone authorize no fixes.
- Load [dsh-dev-prompt](../dsh-dev-prompt/SKILL.md) when asked to generate or revise a development or execution prompt without executing it.
- Load [dsh-harness-upgrade](../dsh-harness-upgrade/SKILL.md) for a Harness release comparison or upgrade.
- Load [dsh-model-config](../dsh-model-config/SKILL.md) to add, update or remove a DSH profile and Routing model. Configuration edits do not authorize a Desktop restart or profile reload.
- Load [dsh-example-sync](../dsh-example-sync/SKILL.md) to synchronize a delivered feature's verified usage into `examples/`.
- Load [dsh-usage-advisor](../dsh-usage-advisor/SKILL.md) for read-only usage analysis.
- For a general continuation request, select from the Active roadmap queue. A named task or component limits the selection.

## Execute authorized work

1. Read the [selection rules](../../../docs/roadmap.md#select-work), exact Active item and relevant [baseline row](../../../docs/plugins/implementation.md#current-baseline). Verify dependencies, file ownership, evidence and exit criteria. Leave proposed, conditional, blocked, HOLD and historical rows closed until their stated admission is met.
2. Before editing, [create or resume the task worktree](../../../docs/development.md#isolate-development-tasks) at `.worktrees/<task-id>/`. Read-only work needs no checkout. Use that root for every edit, child and check.
3. Follow the task-specific [reading path](../../../docs/README.md#task-reading-paths). Start with contracts, registrations, source and focused tests; stop expanding discovery once scope, risks and verification are established.
4. Select [Rapid, Balanced or Release Hardening](../../../docs/development.md#select-the-development-mode) from actual task risk. Rapid is the ordinary feature default. Deliver the authorized primary flow with the [smallest sufficient solution](../../../docs/development.md#personal-use-delivery-defaults), reuse native Host and existing plugin contracts, preserve mandatory acceptance, and continue through eligible packages without interim confirmation.
5. Apply [main-flow issue triage](../../../docs/development.md#triage-issues-by-main-flow-impact). Resolve authorized in-scope blockers directly, record non-blockers and optional optimizations for later admission, and request an owner decision before expanding scope for a newly discovered out-of-scope blocker.
6. Work directly when delegation adds no material benefit. For authorized children follow [delegation and review](../../../docs/development.md#delegate-and-review), including adaptive Agent selection, routing, locality, disjoint file scope and independent-review isolation. Routine Rapid work needs no separate review Agent.
7. Run the [applicable risk-based checks](../../../docs/development.md#choose-the-checks) and exercise the affected workflow. Use `smoke --test` for a representative low-risk primary flow, `fast` for focused regression and `affected` for bounded cross-component or risk-sensitive work; reserve `api` and `release` for Full verification or explicit task gates. Skill and helper changes select their focused docs/helper checks. Automated recommendations never waive task-specific acceptance.
8. [Record actual evidence and functional maturity](../../../docs/development.md#record-verification-evidence) separately, then [commit, integrate into local `main`, reverify and clean up](../../../docs/development.md#integrate-completed-tasks) under the repository's standing authorization. Keep source, installed SDK, synthetic evaluation, real inference and live Host results separate.

## Recover and resume

Reuse valid evidence and current results instead of repeating discovery or checks. Use [workflow signals](../../../docs/plugins/operations.md#inspect-a-run) when available; optional telemetry absence does not block execution. Stop identical invalid calls and retry only after a relevant correction or new evidence.

On interruption or resume, reconcile the handoff with Git, the working tree, dependencies and command outcomes. Continue from the first incomplete step, preserve unknown outcomes as open, and never replay a command solely because a handoff lists it. See [resume a task](../../../docs/plugins/operations.md#resume-a-task).
