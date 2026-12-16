---
name: dsh-plugin-dev
description: Plan, develop, review, debug, and verify my-dsh-plugin changes across Context, Memory, Model Routing, Observability, Airtable, and Model Provider. Use for project documentation, shared Desktop UI, and Harness compatibility.
---

# DSH plugin development

## Classify and scope the task

Use the owner's request to choose the task type. Record the objective, allowed files, prerequisites, exclusions, deliverable, and acceptance criteria in a short task contract.

| Task | Authorized work |
| --- | --- |
| Review | Inspect and report findings with evidence. |
| Plan | Produce a bounded, executable plan. |
| Documentation | Edit the requested instructions or documentation and check affected examples. |
| Implementation | Deliver one bounded work package with a baseline or reproduction and a focused regression where needed. |
| Debug | Reproduce and diagnose a concrete defect. Apply a repair when the request authorizes it. |
| Verification | Run the relevant existing checks and record their scope and outcome. |
| Research | Run explicitly authorized experiments with disposable fixtures and a concrete decision to make. |

Follow [AGENTS.md](../../../AGENTS.md) and narrower file-scoped instructions. Check status, relevant staged and unstaged changes, and affected untracked files. Apply the [discovery and budget procedure](../../../docs/development.md#progressive-discovery-and-budget) to development batches. Start with manifests, public interfaces, registrations, and targeted source ranges. Read complete files when necessary to establish behavior.

For the next development round, use the [roadmap](../../../docs/roadmap.md) and its selection order. Check the [implementation register](../../../docs/plugins/implementation.md), current source/tests, dependencies, and supported host contracts before selecting an open item. A roadmap reference gives no additional implementation authority. Keep deferred work in the [future-capability register](../../../docs/plugins/future-capabilities.md) and revisit a blocker when relevant source, runtime, or evidence changes.

## Load the references the task needs

| Trigger | Read |
| --- | --- |
| Ordinary plugin work | The affected guide in the [documentation index](../../../docs/README.md), entry point, and tests. |
| Delegation, independent review, or large consolidation | [Discovery and budgets](../../../docs/development.md#progressive-discovery-and-budget), [delegation and review](../../../docs/development.md#delegate-and-review), and the relevant [Routing tool contract](../../../docs/plugins/model-routing.md#from-delegation-to-recommendation). |
| Harness instructions, session lifecycle, or SDK feasibility | [Runtime and source baseline](../../../docs/development.md#establish-the-runtime-and-source-baseline), then the linked upstream sources for the specific question. |
| Native compression or recovery | [Native design and work packages](../../../docs/plugins/native-compression-engine.md), [commit and restart rules](../../../docs/plugins/native-compression-engine.md#commit-cancellation-and-restart), [acceptance matrix](../../../docs/plugins/native-compression-engine.md#acceptance-matrix), and [characterization procedure](../../../docs/development.md#native-compression-characterization). Verify effective preset ownership before a candidate probe. |
| Shared UI, cross-plugin work, or interrupted execution | [Integration checks](../../../docs/development.md#integration-checks), [Desktop acceptance](../../../docs/development.md#desktop-and-ui-acceptance), or [workflow governance](../../../docs/plugins/workflow-governance.md) as applicable. |

## Preserve safety and authority

Use synthetic fixtures and disposable sessions. Keep Context read-only by default and the Harness event log authoritative. Keep Memory automatic writes opt-in and preserve project scope, embedding identity, and migration rollback. Preserve Routing's host authorization, locality, disabled endpoints, and strict bindings. Keep Observability owner-scoped, metadata-only, and optional, with unknown costs and currencies preserved. Verify shared UI copies, English and Chinese, denial, stale replies, focus, and narrow layouts when relevant.

Use supported public contracts. Keep live profiles, credentials, Desktop processes, production routing policy, private remote data, and publishing outside test side effects. Continue independent authorized work when an affected item is blocked. Stop that item on missing authorization or prerequisites, a failed safety gate, conflicting ownership, or repeated attempts that produce no new evidence.

## Delegate only when useful and authorized

Resolve the effective Routing, llm-pi-ai and host allowlist before every child. Use the live selector to check the actual task, locality, tools, images, stable work ID, and estimated input plus reserved output. Use `strictModel` for assigned endpoints and `editScope` only for `edit` or `unknown`. Use the returned provider/model and exact `descriptionPrefix`. A missing selector, null or mismatched route, or host rejection blocks that dispatch. Keep requested, recommended, and actual execution evidence distinct.

Use a small, self-contained handoff. Assign one owner per file. Require a separate, read-only DeepSeek V4 Pro review for complex or high-risk changes and when the work package requires it. Resolve P0/P1 findings and repeat focused review after material corrections. Keep acceptance pending when a required independent review cannot run.

## Verify and close

Run `node .dsh/skills/dsh-plugin-dev/scripts/verify.mjs <scope>` from the repository root. Use `docs` or `plan` for documentation, the affected suite for each implementation work package, both sides plus `all` at cross-plugin integration, `ui` for shared client work, and `sdk` for tool schema, registration, or endpoint changes. Use `release` for release acceptance. Check the [verification guide](../../../docs/development.md#choose-the-checks) for prerequisites and helper self-tests. Preserve validation and access controls when a check fails.

Report actual commands, passes, skips, baseline failures, and pending checks. Keep source, isolated package, installed SDK, live Desktop, and provider execution evidence distinct. Update the affected guide or evidence register when the deliverable changes its content. Change the roadmap only when the next action changes. For a handoff, keep a compact record of work ID, changed files, test results, blocker, and next action.
