---
name: dsh-harness-upgrade
description: Compare DeepSeek Harness releases against my-dsh-plugin dependencies and Host contracts. Use for compatibility reviews, release pin updates and requested breaking-change repairs.
---

# Harness release compatibility

Use the shared [project rules](../../../AGENTS.md) and [development checks](../../../docs/development.md#choose-the-checks). Keep the local Harness checkout read-only. An upgrade here covers repository compatibility. Installing Desktop or publishing plugins requires separate authorization.

## Compare releases

1. Identify the requested target and [current baseline](../../../docs/plugins/implementation.md#current-baseline). Record checkout revision, installed Desktop and SDK versions separately. Inventory local bundle manifests, active version pins and consumed Host interfaces.
2. Compare the two release tags for changes to dependencies, exports, events, tools, lifecycle, permissions, UI slots and persistence used by these plugins. If a tag is missing, consult official release evidence and flag gaps. Map each relevant change to a consumer and a focused check.
3. For comparison-only requests, return affected plugins, evidence, risks and proposed repairs here. Keep pins and code unchanged.

## Apply an authorized upgrade

[Create or resume the upgrade worktree](../../../docs/development.md#isolate-development-tasks) before editing. Run the checks there and use the [integration handoff](../../../docs/development.md#integrate-completed-tasks).

- Evaluate each `engines.dsh` range with the installed compatibility evaluator. Preserve verified older support. Update only necessary ranges, the [compatibility baseline](../../../scripts/desktop-compatibility.test.mjs), exact release command in the development guide, current register target and other active pins. Preserve dated evidence.
- Use focused checks to reproduce incompatibilities in the affected installed-SDK paths. Apply [main-flow issue triage](../../../docs/development.md#triage-issues-by-main-flow-impact). Record optional improvements for later admission. If an incompatibility blocks a required path or gate, pause that work and its dependents and present the evidence and options. Apply the correction after the owner explicitly confirms it. Preserve authorization, locality, redaction, persistence and offline behavior.
- Run focused suites first. Set `target` to the exact requested version and run from the repository root with disposable fixtures.

```sh
verify=.agents/skills/dsh-plugin-dev/scripts/verify.mjs
DSH_EXPECTED_VERSION="${target:?Set target to the requested Harness version}" node "$verify" sdk
DSH_EXPECTED_VERSION="${target:?Set target to the requested Harness version}" node "$verify" release
```

The release suite repeats SDK checks. Report overlapping counts separately. If the installed version differs, label target verification pending and retain available source results. [Record](../../../docs/development.md#record-verification-evidence) compared versions, bundle admission, repairs, failures, skips and remaining live checks.
