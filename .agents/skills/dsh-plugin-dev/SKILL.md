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

## Deliver primary flows first

Use the [personal-use delivery defaults](../../../docs/development.md#personal-use-delivery-defaults) throughout authorized development.

- For each authorized initiative, identify the normal entry point, essential operations and integrations, observable end result, and mandatory acceptance. Use the simplest sufficient implementation and existing Harness capabilities. Deliver and verify working slices in dependency order until the primary flow passes.
- Preserve existing public contracts and narrow extension seams needed by named follow-ups. Do not build speculative frameworks or let optional features delay the primary flow.
- Verify and integrate each package before dependent work. Once the primary flow passes its required acceptance, move to the next eligible major initiative in the authorized program. Continue without interim confirmation while the roadmap order, dependencies and authorization allow it. Keep deferred enhancements and HOLD items out of implementation.
- Apply [minimum necessary system design](../../../docs/development.md#build-the-smallest-sufficient-solution) as a design and diff-review gate. These principles do not authorize refactoring. Keep documentation concise, progressively disclosed and synchronized with implementation.

## Use minimum necessary system design

Choose the first option that satisfies the authorized primary flow and its mandatory acceptance:

1. Reuse native Harness capabilities.
2. Reuse existing plugins and their public interfaces.
3. Make the smallest sufficient extension to an existing component.
4. Add an independent component only after recording the concrete unmet need and why the preceding options cannot meet it.

Apply KISS, YAGNI and reuse-first. Keep one authoritative owner for each fact, policy and operation; avoid duplicate storage, state, APIs and synchronization. Minimize third-party dependencies, runtime components, abstraction layers, changed files/interfaces, configuration knobs, deployment steps and maintenance work. Prefer direct composition over a speculative framework.

Preserve required authorization, data integrity, functional correctness, cancellation, failure handling, regression tests and acceptance evidence. Record non-blocking simplification opportunities under main-flow triage instead of executing unrelated cleanup.

## Triage problems by main-flow impact

Apply the [main-flow issue procedure](../../../docs/development.md#triage-issues-by-main-flow-impact) to findings from design, implementation, review, verification and integration.

- **Non-blocking issue.** The primary flow and mandatory acceptance remain intact. Record the symptom, available evidence, affected scope and why it can wait in the handoff. Finish the flow and close the package when its required checks pass. If the owner later encounters the issue in normal use, use the reported steps and impact to evaluate a separate repair. Optional polish, performance and cost improvements follow the same admission process.
- **Main-flow blocker.** The primary path is unusable, a required dependency or authorization is missing, or mandatory acceptance fails or remains unverified after diagnosis. Record the affected step and gate, evidence, options with trade-offs, and a recommendation. Pause the affected work and its dependents. Obtain explicit owner confirmation before applying a repair, workaround or scope change. Continue independent eligible work.
- Use bounded read-only diagnosis to establish impact. Keep findings in task evidence or the handoff. Record the owner's decision before resuming and rerun the affected acceptance checks after the approved correction.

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

Use the [workflow signals](../../../docs/plugins/operations.md#inspect-a-run) at phase boundaries when available. Reuse a current result. If calls repeat or a child stalls, the lead can refresh `workflow_status({})`. Check coverage before drawing conclusions. With missing telemetry, use the current command results and working tree. Recover from call or setup errors when the retry stays within the authorized verification path. Apply main-flow triage before any retry that would implement a blocker correction or change a required gate.

- On `inspectLoops`, inspect the failing operation. Stop identical invalid calls. Retry only after a relevant correction or new evidence. For an unknown reason, inspect the exit status and a bounded, sanitized diagnostic. A successful tool return alone cannot confirm a command or write succeeded.
- For a failed read or search, verify the root, path and current line range. For a missing or ambiguous edit anchor, reread the affected region and select a unique match. For an unavailable service, check the registered Host or client surface. Check the active compression contract before retrying and respect breaker or no-gain results.
- Before redispatch after a timeout or interrupted stream, check child state, existing edits and completed checks. Resume only unfinished work. On `pauseDelegation`, review the exhausted budget before launching more children. Use `editScope` only for `edit` or `unknown`. Keep unknown outcomes open until verified.

## Verify and integrate each task

Run [applicable checks](../../../docs/development.md#choose-the-checks) from the repository root, including applicable package gates. Use focused checks during implementation and the mandatory default `api` gate at integration boundaries. For skill changes run `node .agents/skills/dsh-plugin-dev/scripts/verify.mjs docs` and exercise affected workflows. For helper changes also run `node --test .agents/skills/dsh-plugin-dev/scripts/*.test.mjs`.

For authorized development, [commit and merge into local `main`](../../../docs/development.md#integrate-completed-tasks) once the task passes its required checks and reviews. Apply the repository's standing authorization without asking again. Respect requests to stop before committing or merging. Read-only work ends with findings.

After required checks pass on `main`, remove the completed task worktree using the [integration checklist](../../../docs/development.md#integrate-completed-tasks). Honor requests to keep it. Preserve it if verification failed, an active process still needs it, or files need to be kept.

On resume, check what is already committed and reachable from `main`. Continue from the first incomplete step. Verify the integrated result before starting dependent work. Report any pending checks or cleanup blockers.

[Record results](../../../docs/development.md#record-verification-evidence) within authorized files. Report changed behavior, checks, failures, skips and remaining acceptance. Keep source, installed SDK and live results separate. Identify which path the probe exercised, especially when a missing service selects a fallback. When failures affected delivery, summarize the corrective action, verified recovery and remaining uncertainty.
