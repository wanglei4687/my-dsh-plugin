---
name: dsh-plugin-dev
description: Develop, review, debug and verify my-dsh-plugin changes across Context, Memory, Model Routing, Observability, Airtable and Model Provider. Use for roadmap iterations, native compression, shared Desktop UI, SDK compatibility, documentation and release checks.
---

# DSH plugin development

## Task intake and permissions

| Task | Permission |
| --- | --- |
| Review | Read-only findings with file and behavior evidence. |
| Plan | Read-only scoped plan; do not implement it. |
| Docs | Edit only the requested docs or project skill. |
| Implementation | One bounded deliverable with a reproduction and regression. |
| Native probe | Disposable fixtures only; keep stock and candidate evidence separate. |

Before work, name the deliverable, allowed files, exclusions and exit criteria. Read [AGENTS.md](../../../AGENTS.md) and any narrower instructions, check `git status --short`, inspect relevant staged and unstaged diffs and read affected untracked files. Preserve unrelated work. Use the local Harness checkout as a reference only.

For “next round”, use the [roadmap](../../../docs/roadmap.md) to pick the first open deliverable whose dependencies are met; recheck the [evidence register](../../../docs/plugins/implementation.md), source and tests. Do not rerun closed phases or turn a plan reference into blanket implementation authority. For implementation, reproduce the defect where possible, keep a regression, make the smallest coherent change and verify the public path and failure cases. For documentation requests, synchronize the affected guides only. Use disposable fixtures. Leave live profiles, Desktop processes, remote providers and publishing untouched. Keep repository prose in English and owner updates in the user's language.

## Decide what needs evidence

| Change | Start here | Check |
| --- | --- | --- |
| Context | dsh-context/index.js, planner.js, status.js and test/ | Route and scope invalidation, protected turns, exact recovery, denied reads and unchanged history |
| Memory | dsh-memory/index.js and storage-sqlite.js | Offline duplicate reuse, project boundaries, archive/delete, cache invalidation, migration and tool outputs |
| Routing | dsh-model-routing/index.js, intelligent-routing.js and routing-store.js | Explicit and inferred task, strict model, fallback, shadow versus active, owner verdict and actual child evidence |
| Observability | dsh-observability/capture.js, capture-trace.js, database.js and execution.js | Late events, duplicate events, parent identity, unknown coverage, bounded queries and missing sibling services |
| Airtable / Model Provider | Plugin index.js, index.test.js and Model Provider tools.js | Check namespace ownership, disabled instances, missing credentials and synthetic responses |
| UI | Affected client.js and scripts/ui/shared-ui-kit.js | Verify visible state after 401/403 and stale requests, keyboard focus, translation keys and request volume |
| Cross-plugin change | docs/trace-contract.md and docs/plugins/workflow-governance.md | Compare producer and consumer versions, test missing siblings and disabled or throwing services |

For UI work keep the canonical kit and all four embedded copies synchronized. Context tab tests are in the shared suite. Exercise English and Chinese, narrow panels, stale replies, 401/403 clearing and focus restoration. Follow [Desktop acceptance](../../../docs/development.md#desktop-and-ui-acceptance).

## Model delegation and explicit routing

- Resolve the effective model-routing bundle and llm-pi-ai/profile config first and record the full provider/model ID for every assigned model. Never guess or switch a provider, and never edit production model config to make a task run.
- Before every subagent, call `select_subagent_model` with the matching task (add `editScope` only for `edit`/`unknown`), summary, tokens, tools, images, `localOnly`, and a stable `workId`. For an explicit assignment pass `strictModel` as a canonical `{ provider, model }` object or a configured alias string. Keep `localOnly: false` only when the caller allows a remote model.
- Use the returned `provider`, `model` and `descriptionPrefix` unchanged. A `null` route or a host rejection stops that dispatch; record the concrete blocker and never silently substitute another model. A routing recommendation is not proof of dispatch.
- `strictModel` is exact-or-null in V1, v2-shadow and v2-active: no tier, Jev, score, pool or shadow comparison may fall back. Rejections surface `unknown-model`, `ambiguous-model-alias`, `no-eligible-route`, or the first eligibility reason. The selector stays advisory; the host performs the actual child binding.
- Verify requested, selected and actual execution evidence through the routing store or Observability (read-only). Never treat a recommendation as execution, and mark live Desktop end-to-end dispatch as pending unless actually observed.
- Keep independent review separate from implementation. Fix all P0/P1 findings and re-run the independent review before acceptance.

## Native compression work

Read the [native spec](../../../docs/plugins/native-compression-engine.md), its [work packages](../../../docs/plugins/native-compression-engine.md#work-packages-and-interfaces), [commit and restart rules](../../../docs/plugins/native-compression-engine.md#commit-cancellation-and-restart) and [acceptance matrix](../../../docs/plugins/native-compression-engine.md#acceptance-matrix) before selecting a package. Check actual preset ownership before exercising a candidate. Capture the ordered surface, protected sources, durable replay and next model input independently.

- N0 uses a disposable stock negative control outside `release`; its reproduction exits with a defect report, never a permanent red test. Candidate-only commit boundaries remain blocked.
- A candidate passes only with zero replacements for every pre-commit cancellation. Bind plans to `surface.contentGeneration`, `session.seq` and ordered visible references; do not rely on replacement generations alone.
- Treat `Committed` and `Durable` separately. A closed append sequence is not durability: the automatic path needs an injected persistence owner, awaited flush or documented durability receipt, and flush must be verified on automatic and manual paths.
- N3 requires a supported public transaction guard that runs inside the transaction immediately before the first irreversible compaction/summary or surface-replacement append, owner authorization on direct tool and service callers, and the disposable Desktop manual gate (E01, E03, E11, E16 and E18 with an owner action).
- N5a is read-only reporting without action tools or mutation controls. N5b automatic execution requires all prior gates, E01–E18, paired benchmarks and the release matrix.
- E07 covers full-log cursors, nested lineage, resource bounds and cancellation on seeded fixtures.

Keep the observer read-only. No global interception, full-surface fallback or automatic promotion. When a guard is unavailable, record the blocker and continue independent in-scope work. The persistence probe covers pruned tools. It cannot certify summary restoration. Verify any proposed script exists before invoking it.

## Run checks

From the repository root use Node 26 and installed dependencies. Set the helper once and choose the smallest relevant scope. Run both sides for cross-plugin changes. Run the helper self-tests with `node --test .dsh/skills/dsh-plugin-dev/scripts/*.test.mjs`.

```sh
verify=.dsh/skills/dsh-plugin-dev/scripts/verify.mjs
node "$verify" context
node "$verify" ui
```

| Scope | Coverage |
| --- | --- |
| `context`, `memory`, `routing`, `observability`, `airtable`, `model-provider` | One source suite. Add `ui` for client and shared behavior. |
| `docs` | Local inline links, heading anchors, JSON examples, fences and whitespace. Review changed commands manually. |
| `plan` | `docs` plus structured roadmap, work-package, acceptance and artifact consistency. |
| `all` | Six source suites, shared UI and E1 when present. No Desktop required. |
| `sdk` | Installed profile compatibility, schema and owner/guest checks, Context SDK and reopen, Memory approval and Observability smoke. |
| `release` | `all`, `plan`, six isolated packages and `sdk`. Inspect each result and any repository-only cases. |

Use `DSH_EXPECTED_VERSION=0.3.0-rc.2 node "$verify" release` for the RC2 baseline. Set `DSH_APP` only for an alternate application. Missing SDK is unverified. Set `DSH_VERIFY_TIMEOUT_MS` to change the subprocess timeout in milliseconds. Links into an absent optional Harness checkout are reported as unverified, not fully verified. The `plan` scope is structural: prose safety, commands and evidence still need manual review, and no separate skill is needed. Run portable checks independently. For retrieval changes add the [Memory evaluations](../../../docs/development.md#choose-the-checks) and identify simulated providers. For one package use `node scripts/release-matrix.mjs context` with the appropriate plugin ID.

## Close the iteration

Update the affected behavior guide. When the milestone changes, append a dated evidence entry and a new baseline to the register; preserve historical counts and keep the current baseline separate from earlier milestones. Revise the roadmap only when the next action changes. Two same-commit runs with different dirty trees need a time, diff identifier or explicit earlier/later relation. Report actual commands, passes, skips, exclusions, pre-existing failures, remaining host checks and the next dependency. Keep source, isolated-package, installed SDK and live Desktop evidence in separate fields. Avoid adding overlapping totals.

## Diagnose Desktop failures

For a visible tab returning HTTP 404, identify the exact request and verify its backend registration. Inspect the profile link and effective bundle, then check initialization errors before changing client paths. A missing session can still return a successful empty response. A 403 requires an authorization check.

For Memory, tool registration runs before web route registration. Desktop rejects an output schema with both type and oneOf on one node. Put type on each union branch. Validate representative returned values too. Check both /memory-status/session and /memory-status/snapshot. If the isolated check passes, verify the running build and actual requests before claiming the UI has recovered.

## Coordinate long work

Keep the requested scope, a stable work ID and a short record of verified progress. Avoid retrying unchanged failures. Use direct lead delegation only when authorized and available. Assign disjoint file ownership and keep independent review separate from implementation. Follow the [model delegation](#model-delegation-and-explicit-routing) rules for every subagent: select first, honor strict requests, use the returned route unchanged, stop on null, and verify actual execution evidence. Check configured, requested and inherited locality before retrying. Local tests alone do not require local inference.

Use workflow_status at phase boundaries if available. On warnings check repeats, budget and prior work before continuing. Respect autoSave and autoRecall when using workflow_checkpoint. Use a project ledger when tools or writes are unavailable. Record affected files, passed and failed checks, blockers and next action. On resume compare the ledger with the working tree and revalidate pending work. A completed turn does not prove acceptance.
