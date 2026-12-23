---
name: dsh-plugin-dev
description: Plan, implement, debug, review, verify and integrate my-dsh-plugin code, Desktop UI, documentation and project skills. Use for continuing the roadmap, selecting the next batch or checking delivery evidence.
---

# DSH plugin development

## Route the request

Apply [AGENTS.md](../../../AGENTS.md) and narrower instructions. Check Git status, affected untracked files and both staged and unstaged diffs. Preserve existing edits. Use the [task contract](../../../docs/development.md#scope-the-task) to separate analysis, implementation and acceptance.

- For a specific request, follow its scope. A review or plan alone authorizes no fixes.
- For a Harness release comparison or upgrade, load [dsh-harness-upgrade](../dsh-harness-upgrade/SKILL.md) once. For read-only usage analysis, use [dsh-usage-advisor](../dsh-usage-advisor/SKILL.md).
- For a general request to continue development, select work below. A named task or component limits the selection.

## Apply personal-use defaults

Use the [personal-use delivery defaults](../../../docs/development.md#personal-use-delivery-defaults) throughout authorized development.

- Define the primary end-to-end flow and make it work before optional enhancements. Use the simplest sufficient implementation and existing Harness capabilities before custom infrastructure.
- Preserve existing public contracts and narrow extension seams needed by named follow-ups. Do not build speculative frameworks or let optional features delay the primary flow.
- Continue eligible packages in an authorized program without interim confirmation, except for the owner-confirmation rule for main-flow blockers below. Verify and integrate each package before dependent work; keep unrelated blockers, optional unsupported capabilities, unrelated proposals and HOLD items from stopping independent eligible work.
- Require a demonstrated functional need for new plugins, services, databases or shared frameworks. Keep documentation concise, progressively disclosed and synchronized with implementation.

## Triage problems by main-flow impact

Follow the [main-flow issue procedure](../../../docs/development.md#triage-issues-by-main-flow-impact) during both design and implementation.

- **Non-blocking issue:** the primary flow and its acceptance remain intact. Record the observation, evidence, affected scope and possible follow-up in the task evidence or handoff, then continue the primary flow. Evaluate and admit the follow-up separately before repairing, refactoring or extending anything for it.
- **Main-flow blocker:** the primary path cannot work, its required contract/authorization changes, or its acceptance fails. Record the evidence, impact, options and a recommendation; pause the affected design/development and obtain explicit owner confirmation before implementing a repair, workaround or scope change.
- Use bounded read-only diagnosis to establish impact. Keep records task-scoped; add roadmap work only after separate evaluation and admission. Resume the blocked work only after the owner's decision is recorded.

## Continue scheduled work

1. Read [selection rules and queue](../../../docs/roadmap.md#select-work) and the relevant [baseline row](../../../docs/plugins/implementation.md#current-baseline). Check the first open candidate's dependencies, file ownership and exit criteria against the latest linked evidence and working tree.
2. Distinguish delivered source from outstanding review, SDK and live Host API checks. GUI observations are optional. If status conflicts with evidence, verify the disputed point before editing. Preserve unmet dependencies. Skip blocked or unavailable steps and continue with independent authorized work. Leave proposals outside the queue.
3. State the selected ID, intended change and verification scope. If only acceptance remains, run the permitted checks. If nothing qualifies, report the exact missing prerequisite and what would resolve it.

## Isolate changes

Before the first edit for a new task, [create or resume its dedicated Git worktree](../../../docs/development.md#isolate-development-tasks). Create every new task worktree at the repository-root path `.worktrees/<task-id>/`; resume an existing task in its original checkout without migrating it. Read-only reviews need no new checkout. Verify the base, task path and prerequisites. Run edits, tests and authorized children from that root. If isolation fails, preserve the original checkout and report the blocker.

## Implement and verify

Start with the affected registrations, contracts and tests. Use [reading paths](../../../docs/README.md#task-reading-paths) for discovery and [budgets](../../../docs/development.md#progressive-discovery-and-budget) for batches. Reuse evidence while its inputs remain valid.

Work directly on the current host. Follow [delegation and independent review](../../../docs/development.md#delegate-and-review) for review requirements, routing and locality. Keep required unavailable reviews pending.

## Recover from failed or repeated work

Use the [workflow signals](../../../docs/plugins/operations.md#inspect-a-run) at phase boundaries when available. Reuse a current result. If calls repeat or a child stalls, the lead can refresh `workflow_status({})`. Check coverage before drawing conclusions. With missing telemetry, use the current command results and working tree. Keep unrelated authorized work moving.

- On `inspectLoops`, inspect the failing operation. Stop identical invalid calls. Retry only after a relevant correction or new evidence. For an unknown reason, inspect the exit status and a bounded, sanitized diagnostic. A successful tool return alone cannot confirm a command or write succeeded.
- For a failed read or search, verify the root, path and current line range. For a missing or ambiguous edit anchor, reread the affected region and select a unique match. For an unavailable service, check the registered Host or client surface. Check the active compression contract before retrying and respect breaker or no-gain results.
- Before redispatch after a timeout or interrupted stream, check child state, existing edits and completed checks. Resume only unfinished work. On `pauseDelegation`, review the exhausted budget before launching more children. Use `editScope` only for `edit` or `unknown`. Keep unknown outcomes open until verified.

## Verify and integrate each task

Run [applicable checks](../../../docs/development.md#choose-the-checks) from the repository root, including applicable package gates. Use focused checks during implementation and the mandatory default `api` gate at integration boundaries. For skill changes run `node .agents/skills/dsh-plugin-dev/scripts/verify.mjs docs` and exercise affected workflows. For helper changes also run `node --test .agents/skills/dsh-plugin-dev/scripts/*.test.mjs`.

For authorized development, [commit and merge into local `main`](../../../docs/development.md#integrate-completed-tasks) once the task passes its required checks and reviews. Apply the repository's standing authorization without asking again. Respect requests to stop before committing or merging. Read-only work ends with findings.

After required checks pass on `main`, remove the completed task worktree using the [integration checklist](../../../docs/development.md#integrate-completed-tasks). Honor requests to keep it. Preserve it if verification failed, an active process still needs it, or files need to be kept.

On resume, check what is already committed and reachable from `main`. Continue from the first incomplete step. Verify the integrated result before starting dependent work. Report any pending checks or cleanup blockers.

[Record results](../../../docs/development.md#record-verification-evidence) within authorized files. Report changed behavior, checks, failures, skips and remaining acceptance. Keep source, installed SDK and live results separate. Identify which path the probe exercised, especially when a missing service selects a fallback. When failures affected delivery, summarize the corrective action, verified recovery and remaining uncertainty.
