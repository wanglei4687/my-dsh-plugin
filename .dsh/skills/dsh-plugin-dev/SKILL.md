---
name: dsh-plugin-dev
description: Plan, develop, review, debug, and verify my-dsh-plugin changes across Context, Memory, Model Routing, Observability, Airtable, and Model Provider. Use for project documentation, shared Desktop UI, and Harness compatibility.
---

# DSH plugin development

## Classify and scope the task

1. Apply [AGENTS.md](../../../AGENTS.md) and narrower file-scoped instructions. Classify the request (plan, implementation, bug, UI, review, performance, storage/security, docs, verification or research) using the [task contract](../../../docs/development.md#scope-the-task). Check the actual working tree.
2. For scheduled work, read [selection rules](../../../docs/roadmap.md#select-work), the exact work ID and its exit criteria; read the applicable row of the [current baseline](../../../docs/plugins/implementation.md#current-baseline). A proposed or blocked ID is discovery only unless separately admitted and authorized.
3. Use the matching [reading path](../../../docs/README.md#task-reading-paths) only when you need discovery. Start with named sections, public interfaces and relevant source/tests. Apply [discovery and budgets](../../../docs/development.md#progressive-discovery-and-budget) on development batches and reuse valid observations. Expand only for material uncertainty, applicable contracts or acceptance.

For a requested Harness release upgrade, use the [Harness upgrade skill](../dsh-harness-upgrade/SKILL.md) for release comparisons and version pins.

## Verify and close

Use the current host for direct work. Before a child dispatch or review, follow [delegation and review](../../../docs/development.md#delegate-and-review), including required routing, locality and fresh read-only reviewer isolation. Pending review is not acceptance.

Run the [applicable checks and prerequisites](../../../docs/development.md#choose-the-checks) from the repository root; keep package-specific gates. [Record actual results and pending checks](../../../docs/development.md#record-verification-evidence), not inferred Desktop or provider acceptance. Update the authoritative owner only where the result changes it.
