---
name: dsh-plugin-dev
description: Develop, review, debug and verify my-dsh-plugin changes across Context, Memory, Model Routing, Observability, Airtable and OpenRouter. Use for roadmap iterations, native compression, shared Desktop UI, SDK compatibility, documentation and release checks.
---

# DSH plugin development

## Choose a bounded task

1. Read [AGENTS.md](../../../AGENTS.md) and any narrower instructions that exist. Run `git status --short`, inspect relevant staged and unstaged diffs and read affected untracked files. Preserve unrelated work. Use the local Harness checkout as a reference only.
2. For “next round”, use the [roadmap](../../../docs/roadmap.md) to pick the first open deliverable whose dependencies are met. Recheck the [evidence register](../../../docs/plugins/implementation.md), source and tests. Name the deliverable, allowed files, failure to reproduce and exit criteria. Do not rerun closed phases or turn a plan reference into blanket implementation authority.
3. For review, report findings with file and behavior evidence. For documentation requests, synchronize the affected guides only. For implementation, reproduce the defect where possible, keep a regression, make the smallest coherent change and verify the public path and failure cases.
4. Use disposable fixtures. Leave live profiles, Desktop processes, remote providers and publishing untouched. Keep repository prose in English and owner updates in the user's language.

## Decide what needs evidence

| Change | Start here | Check |
| --- | --- | --- |
| Context | dsh-context/index.js, planner.js, status.js and test/ | Route and scope invalidation, protected turns, exact recovery, denied reads and unchanged history |
| Memory | dsh-memory/index.js and storage-sqlite.js | Offline duplicate reuse, project boundaries, archive/delete, cache invalidation, migration and tool outputs |
| Routing | dsh-model-routing/index.js, intelligent-routing.js and routing-store.js | Explicit and inferred task, strict model, fallback, shadow versus active, owner verdict and actual child evidence |
| Observability | dsh-observability/capture.js, capture-trace.js, database.js and execution.js | Late events, duplicate events, parent identity, unknown coverage, bounded queries and missing sibling services |
| Airtable / OpenRouter | Plugin index.js, index.test.js and OpenRouter tools.js | Check namespace ownership, disabled instances, missing credentials and synthetic responses |
| UI | Affected client.js and scripts/ui/shared-ui-kit.js | Verify visible state after 401/403 and stale requests, keyboard focus, translation keys and request volume |
| Cross-plugin change | docs/trace-contract.md and docs/plugins/workflow-governance.md | Compare producer and consumer versions, test missing siblings and disabled or throwing services |

For UI work keep the canonical kit and all four embedded copies synchronized. Context tab tests are in the shared suite. Exercise English and Chinese, narrow panels, stale replies, 401/403 clearing and focus restoration. Follow [Desktop acceptance](../../../docs/development.md#desktop-and-ui-acceptance).

## Native compression work

Read the [architecture](../../../docs/plugins/architecture.md#native-compression-architecture) and select the relevant [E01–E18 cases](../../../docs/plugins/native-compression-engine.md#acceptance-matrix). Check actual preset ownership before exercising a candidate. A stock cancellation reproduction demonstrates a defect. A candidate passes only if pre-commit cancellation leaves zero replacements. Capture the ordered surface, protected sources, durable replay and next model input independently.

Keep the observer read-only. No global interception, full-surface fallback or automatic promotion. When a guard is unavailable, record the blocker and continue independent in-scope work. The persistence probe covers pruned tools. It cannot certify summary restoration. Verify any proposed script exists before invoking it.

## Run checks

From the repository root use Node 26 and installed dependencies. Set the helper once and choose the smallest relevant scope. Run both sides for cross-plugin changes.

```sh
verify=.dsh/skills/dsh-plugin-dev/scripts/verify.mjs
node "$verify" context
node "$verify" ui
```

| Scope | Coverage |
| --- | --- |
| `context`, `memory`, `routing`, `observability`, `airtable`, `openrouter` | One source suite. Add `ui` for client and shared behavior. |
| `docs` | Local inline links, heading anchors, JSON examples, fences and whitespace. Review changed commands manually. |
| `all` | Six source suites, shared UI and E1 when present. No Desktop required. |
| `sdk` | Installed profile compatibility, schema and owner/guest checks, Context SDK and reopen, Memory approval and Observability smoke. |
| `release` | `all`, `docs`, six isolated packages and `sdk`. Inspect each result and any repository-only cases. |

Use `DSH_EXPECTED_VERSION=0.3.0-rc.2 node "$verify" release` for the RC2 baseline. Set `DSH_APP` only for an alternate application. Missing SDK is unverified. Run portable checks independently. For retrieval changes add the [Memory evaluations](../../../docs/development.md#choose-the-checks) and identify simulated providers. For one package use `node scripts/release-matrix.mjs context` with the appropriate plugin ID.

## Close the iteration

Update the affected behavior guide, record dated evidence in the register when the milestone changes and revise the roadmap only when the next action changes. Keep historical counts intact. Report actual commands, passes, skips, exclusions, pre-existing failures, remaining host checks and the next dependency. Separate repository, isolated, installed SDK and live Desktop results. Avoid adding overlapping totals.

## Diagnose Desktop failures

For a visible tab returning HTTP 404, identify the exact request and verify its backend registration. Inspect the profile link and effective bundle, then check initialization errors before changing client paths. A missing session can still return a successful empty response. A 403 requires an authorization check.

For Memory, tool registration runs before web route registration. Desktop rejects an output schema with both type and oneOf on one node. Put type on each union branch. Validate representative returned values too. Check both /memory-status/session and /memory-status/snapshot. If the isolated check passes, verify the running build and actual requests before claiming the UI has recovered.

## Coordinate long work

Keep the requested scope, a stable work ID and a short record of verified progress. Avoid retrying unchanged failures. Use direct lead delegation only when authorized and available. Assign disjoint file ownership and keep independent review separate from implementation. When DSH routing is available, select for each new dispatch, pass a stable workId, use the returned provider, model and descriptionPrefix, and verify the child actually ran. A null route stops that dispatch. Check configured, requested and inherited locality before retrying. Local tests alone do not require local inference.

Use workflow_status at phase boundaries if available. On warnings check repeats, budget and prior work before continuing. Respect autoSave and autoRecall when using workflow_checkpoint. Use a project ledger when tools or writes are unavailable. Record affected files, passed and failed checks, blockers and next action. On resume compare the ledger with the working tree and revalidate pending work. A completed turn does not prove acceptance.
