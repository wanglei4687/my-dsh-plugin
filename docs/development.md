# Development and verification

Start at the repository root with [AGENTS.md](../AGENTS.md). The [project skill](../.dsh/skills/dsh-plugin-dev/SKILL.md) explains how to select checks and coordinate work. Use English for documentation and update both English and Chinese labels for UI changes.

## Prepare a reproducible baseline

Use Node 26 with `node:sqlite`, npm and pnpm. Check the installed Desktop SDK separately from the shell's Node runtime. Inspect the working tree and local instructions before changing a file.

```sh
git status --short
git diff --stat
git diff --cached --stat
node --version
pnpm --dir dsh-memory install --frozen-lockfile
```

Install dependencies only when needed. Memory requires the matching native sqlite-vec package for the current operating system and CPU. The other two plugin suites use Node's test runner. Use disposable directories, synthetic sessions and mock providers. Keep live credentials, profile databases and private traces out of tests.

Identify an observable failure and preserve its original assertion. Check the public tool or HTTP handler as well as the underlying function. Work on disjoint files when coordinating agents. The lead owns integration, resolves conflicting changes and verifies independent review findings. Record unresolved findings and the next check in the task handoff.

## Choose the checks

```sh
verify=.dsh/skills/dsh-plugin-dev/scripts/verify.mjs
node "$verify" memory
node "$verify" routing
node "$verify" observability
node "$verify" ui
node "$verify" all
node "$verify" sdk
node "$verify" release
```

| Scope | Coverage | Additional checks when relevant |
| --- | --- | --- |
| Single plugin | Its own tests, including clients | Confirm the defect fails on the old behavior and passes after the fix |
| `ui` | Client and shared kit tests | Exercise the actual Desktop panel below |
| `all` | Three suites, shared UI, E1 when present | Inspect skipped cases and untracked dependencies |
| `sdk` | Installed macOS validators, checkout modules, synthetic services | Verify actual profile activation and permissions separately |
| `release` | All tests, isolated package matrix and SDK | Record remaining live checks before release |

The helper also checks staged and unstaged whitespace. Inspect newly added files separately. For a machine without the macOS SDK, run `all` and the isolated matrix independently. Report SDK coverage as unavailable.

```sh
node scripts/release-matrix.mjs
node dsh-memory/eval/eval-bilingual.mjs
node --test experiments/e1/test/*.test.mjs
```

The [matrix](../scripts/release-matrix.mjs) copies plugin sources into separate temporary directories, supplies the native dependency for Memory, runs tests and inspects npm pack metadata. Pass one of `memory`, `routing` or `observability` to narrow it. The combined lifecycle test requires siblings and runs in the repository suite. Confirm it passes there. A package dry run cannot establish that Desktop loaded a package.

The bilingual evaluation uses deterministic embeddings. The [E1 experiments](../experiments/e1/README.md) compare optional retrieval treatments offline. Neither result establishes live provider quality. Measure real-provider changes with approved synthetic queries, recorded model revision, dimensions, latency and per-case failures. Keep optional ranking and inference experiments separate from runtime defaults.

## Verify integration

- **Memory** — Exercise two projects and a fresh session. Test offline duplicate reuse, rule lookup, last-pin removal, deletion, expiry, stale checkpoint revisions and history. Check the actual model input and generated result independently.
- **Routing** — Exercise explicit and inferred edits, disabled and unauthorized candidates, strict selection, eligible fallback, no-route handling and shadow comparisons. A fallback outside the binding must meet ordinary eligibility. Compare recommendation, child execution and owner verdict separately.
- **Observability** — Run both producers with the trace service enabled, missing, disabled, throwing and saturated. Compare tool outcomes. Check duplicate and late events, profile boundaries, version handling, privacy markers and unknown costs. See the [wire contract](trace-contract.md).
- **Workflow** — Check incomplete turns, repeated calls, concurrency, partial pricing and threshold warnings. Verify that a timeout in the optional advice service preserves the routing decision.

## Desktop and UI acceptance

The [SDK smoke check](../.dsh/skills/dsh-plugin-dev/scripts/sdk-smoke.mjs) uses the installed app's Electron runtime. Set `DSH_APP` to an alternate macOS app bundle if needed. It imports the packaged validators, checks tool output schemas, verifies representative Memory results and probes owner and guest handlers using disposable data.

For a visible tab with HTTP 404, identify the failing request and check that the active profile resolves to the intended package. Inspect the earliest initialization error before changing client URLs. Memory registers tools before routes. An output schema declaring both `type` and `oneOf` on one node can prevent all routes from mounting. Put `type` on each branch and rerun the SDK check. A 403 requires checking access. Never disable the owner gate.

Use a disposable Desktop profile when testing changes. Keep [shared UI helpers](../scripts/ui/shared-ui-kit.js) and the three embedded copies in sync. Test English and Chinese at panel widths 360, 768, 900 and 1120 px, including a narrow panel in a wide window.

| Scenario | Expected observation |
| --- | --- |
| Keyboard, physical Chinese IME, 200% zoom and screen reader | Visible focus, usable labels, no clipped controls, composition preserved, narrow drawer traps Tab, focus returns on close |
| Nested details and long identifiers | Escape closes the inner span first, then the run. Long IDs wrap without page overflow |
| Denied or delayed requests | Previously visible protected details disappear on denial. Old requests cannot replace current rows, metrics or selections |
| Memory edit, archive or delete | Open details follow the current visible record or close when it disappears |
| Routing filters | Distinguish missing routes, empty activity and zero matches. Clear filters restores the list |
| Trace list and refresh | Inspect the network log for per-row detail requests, hidden-tab polling, stale costs and cursor reuse |

Record build, source, locale, panel width, scenario, expected and observed behavior, request counts and redacted evidence in the change report. Keep simulated checks distinct from live observations.

## Release and rollback

1. Check changed guides, links, new modules and package file lists. Run the release scope against the proposed tree. Review outstanding skips and failures.
2. Before a migration, create a consistent SQLite backup with the backup API or CLI `.backup`. Include committed WAL data. Rehearse upgrade, close and reopen, then compare row IDs, counts, FTS hits, lineage, evidence and project boundaries on a copy.
3. Verify each package independently before testing the combined profile. Keep automatic learning and writes at the user's configured values. Do not change a running installation as part of local verification.
4. For a rollback, disable optional producers or revert selection to shadow first. Restore compatible plugin builds. If an older reader cannot open the migrated database, rehearse restoring the snapshot separately and reconcile newer writes before replacing any live data.
