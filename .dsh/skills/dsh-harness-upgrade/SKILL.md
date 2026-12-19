---
name: dsh-harness-upgrade
description: Upgrade my-dsh-plugin to a requested DeepSeek Harness release, compare version compatibility and changed SDK contracts, fix affected plugin integrations, and verify the new release target.
---

# Upgrade Harness compatibility

Apply the [project development workflow](../dsh-plugin-dev/SKILL.md). Use the requested release as the target; upgrading the installed application or publishing plugins is separate from updating this repository.

1. Inspect Git status, staged and unstaged changes. Inventory all local bundle manifests and active version pins. Check the installed Desktop and SDK through the existing compatibility probes; use the local `deepseek-harness/` checkout as a read-only reference. Compare the previous and target release tags, including changes to dependencies, exports, event payloads, tool schemas, lifecycle, permission checks, UI slots and persistence contracts used by local plugins. If the source tag is absent, use official release evidence and report gaps.
2. Update the baseline in [desktop-compatibility.test.mjs](../../../scripts/desktop-compatibility.test.mjs), the exact release command in [development.md](../../../docs/development.md#choose-the-checks), and the current baseline in [implementation.md](../../../docs/plugins/implementation.md#current-baseline). Check other active pins with a targeted search. Preserve dated evidence. Evaluate each `engines.dsh` range with the installed compatibility evaluator; change ranges only when necessary and retain verified older compatibility where possible.
3. For changed contracts that local plugins consume, reproduce actual incompatibilities with focused tests and repair the affected code. Preserve existing authorization, locality, redaction, persistence, and offline behavior. Do not suppress failing assertions, bypass compatibility checks, or attribute pre-existing failures to the upgrade.
4. From the repository root run the focused suites and the exact-version SDK and release checks:

   ```sh
   DSH_EXPECTED_VERSION=<target> node .dsh/skills/dsh-plugin-dev/scripts/verify.mjs sdk
   DSH_EXPECTED_VERSION=<target> node .dsh/skills/dsh-plugin-dev/scripts/verify.mjs release
   ```

   Use the actual requested version in place of `<target>`. Keep the local Harness source, live profiles, processes and provider credentials outside test side effects. Use disposable fixtures.
5. Record the compared versions, relevant changes, bundle admission, test counts, repairs, unrelated failures and pending live acceptance in the delivery register. Distinguish source/SDK success from full Desktop acceptance and do not claim support where verification is missing.
