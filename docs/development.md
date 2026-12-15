# Development and verification

Start at the repository root with [AGENTS.md](../AGENTS.md). The [project skill](../.dsh/skills/dsh-plugin-dev/SKILL.md) defines the task-intake and permission matrix and explains how to select checks and coordinate work. Use English for documentation and update both English and Chinese labels for UI changes.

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
node "$verify" context
node "$verify" airtable
node "$verify" model-provider
node "$verify" docs
node "$verify" memory
node "$verify" routing
node "$verify" observability
node "$verify" ui
node "$verify" plan
node "$verify" all
node "$verify" sdk
node "$verify" release
node --test .dsh/skills/dsh-plugin-dev/scripts/*.test.mjs
```

| Scope | Coverage | Additional checks when relevant |
| --- | --- | --- |
| Single plugin | Its own tests, including clients | Confirm the defect fails on the old behavior and passes after the fix |
| `docs` | Handbook, root README, AGENTS, project skill and Context README. Check local inline links, heading anchors, JSON examples, fences and whitespace | Review commands, external references and rendered diagrams separately |
| `plan` | `docs` plus structured roadmap, work-package, acceptance and artifact consistency | Prose safety, commands and evidence still require manual review |
| `ui` | Client and shared kit tests | Exercise the actual Desktop panel below |
| `all` | All six source suites, shared UI, E1 when present | Inspect skipped cases and untracked dependencies |
| `sdk` | Installed macOS validators, checkout modules, synthetic services | Verify actual profile activation and permissions separately |
| `release` | `all`, `plan`, six isolated packages and `sdk` | Record remaining live checks before release |

Run `DSH_EXPECTED_VERSION=0.3.0-rc.2 node "$verify" release` to require the [RC2 baseline](plugins/implementation.md#verification-and-rollback). The SDK scope includes Desktop profile compatibility, schema and owner/guest validation, both Context probes, Memory approval and Observability smoke. Use `DSH_APP` for an alternate installation. Memory evaluations, future native engine probes and live Desktop interaction remain separate. The `plan` scope is structural; prose safety and evidence still require manual review, and no separate skill is needed.

The helper also checks staged and unstaged whitespace. Inspect newly added files separately. Set `DSH_VERIFY_TIMEOUT_MS` to change the per-subprocess timeout in milliseconds on slower hosts. Links into an absent optional `deepseek-harness/` checkout are reported as skipped and count as unverified, not fully verified. For a machine without the macOS SDK, run `all` and the isolated matrix independently. Report SDK coverage as unavailable.

```sh
node scripts/release-matrix.mjs
node dsh-memory/eval/eval-bilingual.mjs
node --test dsh-memory/eval/compare-recall.test.mjs
node dsh-memory/eval/compare-recall.mjs
node dsh-memory/eval/challenge-recall.mjs --sweep
node dsh-memory/eval/fact-recall.mjs
node --test experiments/e1/test/*.test.mjs
```

The [matrix](../scripts/release-matrix.mjs) tests each copied plugin without siblings and checks npm pack metadata. It supplies Memory's native dependency and links the installed Model Provider host packages `@deepseek-ai/dsh-tools` and `@deepseek-ai/dsh-credentials` from dsh-model-provider/node_modules. Narrow it with a plugin scope name. The Context V2 envelope case is excluded in isolation and the Observability lifecycle case skips there. Confirm both pass in the repository. A dry run cannot prove Desktop activation.

The recall scripts above use deterministic embeddings. The [hard-query diagnostic](plugins/memory.md#hard-queries-and-request-latency) also supports an explicit local Ollama run. Run the [paired local comparison](plugins/memory.md#compare-retrieval-channels) separately to measure the installed Ollama model. The [E1 experiments](../experiments/e1/README.md) compare optional retrieval treatments offline. Neither result establishes live provider quality. Measure real-provider changes with approved synthetic queries, recorded model revision, dimensions, latency and per-case failures. Keep optional ranking and inference experiments separate from runtime defaults.

## Native compression verification

The existing Context commands check the observer, preview and retained tool results. The [native engine work packages](plugins/native-compression-engine.md#work-packages-and-interfaces) name future fixtures. Do not report them as executed by the release helper.

1. Use a disposable RC2 preset with synthetic sessions. Record the service instance resolved by the agent, manual command and overflow path. Verify exactly one owner before any candidate mutation.
2. Reproduce the [stock cancellation race](plugins/native-compression-engine.md#decision-and-evidence) in a separate negative-control probe. Record the ordered surface at cancellation and after reopen. A passing reproduction confirms the stock defect and exits with a capability report; do not add a permanently failing expected-failure test to `release`. Mark candidate-only commit boundaries blocked during N0. The later candidate suite must assert zero replacements for every pre-commit cancellation without relaxing that assertion for stock.
3. Test the candidate against the [E01–E18 matrix](plugins/native-compression-engine.md#acceptance-matrix). Use the live session store flush for a store-owned session on both automatic and manual paths before reporting `Durable`. Compare protected sources, ordered visible references and the next adapter input independently. Test interrupted cross-process reopen separately from an orderly close. Exercise unauthorized direct tool and service callers, not only UI denial. Before user-facing manual activation, run the manual gate's E01, E03, E11, E16 and E18 cases with an owner action in a disposable Desktop profile.
4. Record blocked, failed, skipped and passed cases per preset and route in the [register](plugins/implementation.md#native-engine-progress). Disable new actions before rollback. Preserve recovery access and reconcile uncertain operations before changing ownership.

## Record verification evidence

For each run, record the date, source commit and whether the tree was dirty, the exact command and scope, Node and Desktop/SDK versions, relevant fixture or model identity, passed/failed/skipped counts and remaining host checks. When two runs share a commit but differ by local changes, add a time, diff identifier or explicit earlier/later relationship. Keep the current baseline, historical milestones, source, isolated-package, SDK and live Desktop results in separate fields. Do not add counts from overlapping scopes.

Treat a dated run as an immutable historical record. Preserve historical counts; append a new entry and baseline for a rerun instead of overwriting them, and update the current status summary separately. For documentation-only edits, run the `docs` or `plan` scope, inspect changed commands and examples and run `git diff --check -- docs`. Execute a documented command when its behavior is part of the change; otherwise label it unverified rather than inferring success from a valid link.

## Verify integration

- **Memory** — Exercise two projects and a fresh session. Test offline duplicate reuse, rule lookup, last-pin removal, deletion, expiry, stale checkpoint revisions and history. Check the actual model input and generated result independently.
- **Routing** — Exercise explicit and inferred edits, disabled and unauthorized candidates, strict selection, eligible fallback, no-route handling and shadow comparisons. A fallback outside the binding must meet ordinary eligibility. Compare recommendation, child execution and owner verdict separately.
- **Observability** — Run both producers with the trace service enabled, missing, disabled, throwing and saturated. Compare tool outcomes. Check duplicate and late events, profile boundaries, version handling, privacy markers and unknown costs. See the [wire contract](trace-contract.md).
- **Workflow** — Check incomplete turns, repeated calls, concurrency, partial pricing and threshold warnings. Verify that a timeout in the optional advice service preserves the routing decision.

## Desktop and UI acceptance

The [SDK smoke check](../.dsh/skills/dsh-plugin-dev/scripts/sdk-smoke.mjs) uses the installed app's Electron runtime. Set `DSH_APP` to an alternate macOS app bundle if needed. It imports the packaged validators, checks tool output schemas, verifies representative Memory results and probes owner and guest handlers using disposable data.

For a visible tab with HTTP 404, identify the failing request and check that the active profile resolves to the intended package. Inspect the earliest initialization error before changing client URLs. Memory registers tools before routes. An output schema declaring both `type` and `oneOf` on one node can prevent all routes from mounting. Put `type` on each branch and rerun the SDK check. A 403 requires checking access. Never disable the owner gate.

Use a disposable Desktop profile when testing changes. Keep [shared UI helpers](../scripts/ui/shared-ui-kit.js) and the four embedded copies in sync. Test English and Chinese at panel widths 360, 768, 900 and 1120 px, including a narrow panel in a wide window.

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

## Explicit N0 negative controls

Run separately from release using the installed Electron runtime. All four commands use synthetic data, call no provider and load no live profile. The probes delete temporary records after reporting JSON; redirect stdout to retain a report. A successful exit means assertions and stock characterization completed, not that cancellation is safe.

```sh
ELECTRON_RUN_AS_NODE=1 '/Applications/DeepSeek Harness.app/Contents/MacOS/DeepSeek Harness' dsh-context/test/native-engine-sdk.mjs
ELECTRON_RUN_AS_NODE=1 '/Applications/DeepSeek Harness.app/Contents/MacOS/DeepSeek Harness' dsh-context/eval/long-session.mjs
ELECTRON_RUN_AS_NODE=1 '/Applications/DeepSeek Harness.app/Contents/MacOS/DeepSeek Harness' dsh-context/test/native-ownership-sdk.mjs
ELECTRON_RUN_AS_NODE=1 '/Applications/DeepSeek Harness.app/Contents/MacOS/DeepSeek Harness' dsh-context/test/native-persistence-sdk.mjs
```

For another installation set DSH_APP for module resolution and invoke that app's Electron binary. Optional image-offload and summary-error recovery ownership, plus a public flush-fault seam, remain not-exercised until RC2 exposes them; candidate-only commit boundaries stay blocked. See the [alignment register](plugins/progress-alignment.md).

The ownership command mounts reduced and full-standard disposable presets through the installed registry and drives a real Agent with a local synthetic adapter. It checks ten configurations: reduced installed-only and copied-only controls, missing owner, same-group and cross-realm duplicates, same-group and cross-realm independent engine-module copies, and full-standard admitted, missing and duplicate cases. Missing and same-group duplicate services must be reported broken and refuse Agent setup. Cross-realm duplicates can compose successfully; the probe inspects their actual Agent and blocks execution through a fixture-only preflight. It asserts one command call and one automatic pressure call on the same fixture-marked engine instance, a completed synthetic turn, isolated pruning and no compaction writes. The full-standard case activates exactly its declared enabled rows. Optional image-offload and summary-error recovery ownership are not-exercised because RC2 exposes no public service. Fully independent SDK peer graphs and live Desktop activation remain unverified. Four portable source tests cover the fixture-only admission helper, including duplicate rows without deduplication and unknown evidence. A resolver returning one owner is never sufficient. This probe remains outside `release` and requires an explicit invocation.

The module-copy cases copy only the installed package's public bundled engine entry and package metadata into a temporary package. Bytes must hash identically and constructors must differ. An entry-scoped Node resolver supplies the original host peers while importing the copy, and is deregistered before mounting any preset. No SDK files or live profiles are modified. The copied-only control must complete a synthetic turn; double-module cases must refuse dispatch through host refusal or probe preflight. Retain the seven-case report separately from earlier three- and four-case historical reports.

The persistence command mounts the active SessionStore, `ctx.sessionData` and jsonl backend, creates a real Agent, and classifies reopened replay as Durable, Absent or Uncertain. Manual store flush and interrupted-after-flush are Durable; interrupted-before-flush is Absent; an orderly-close automatic path is Durable only from reopened evidence. Flush-fault is not-exercised because RC2 exposes no public fault seam. This probe verifies no public pre-commit guard and leaves N3 blocked.
