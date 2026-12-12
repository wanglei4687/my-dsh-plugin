---
name: dsh-plugin-dev
description: Develop, debug, review and verify my-dsh-plugin Memory, Model Routing and Observability changes, including Desktop registration failures, routing decisions, workflow telemetry and release checks. Use for this repository's DSH plugins.
---

# DSH plugin development

Read the root AGENTS.md. Work from the repository root. Use the smallest verification scope that can reproduce the issue. For review-only requests report findings and supporting evidence without editing product code.

## Decide what needs evidence

| Change | Start here | Check |
| --- | --- | --- |
| Memory | dsh-memory/index.js and storage-sqlite.js | Offline duplicate reuse, project boundaries, archive/delete, cache invalidation, migration and tool outputs |
| Routing | dsh-model-routing/index.js, intelligent-routing.js and routing-store.js | Explicit and inferred task, strict model, fallback, shadow versus active, owner verdict and actual child evidence |
| Observability | dsh-observability/capture.js, capture-trace.js, database.js and execution.js | Late events, duplicate events, parent identity, unknown coverage, bounded queries and missing sibling services |
| UI | Affected client.js and scripts/ui/shared-ui-kit.js | Verify visible state after 401/403 and stale requests, keyboard focus, translation keys and request volume |
| Cross-plugin change | docs/trace-contract.md and docs/plugins/workflow-governance.md | Compare producer and consumer versions, test missing siblings and disabled or throwing services |

Reproduce a defect before editing when feasible. Keep a regression that fails for the original reason. Verify public entry points and error paths. Update the corresponding guide with changed behavior. For UI changes follow the [Desktop acceptance checks](../../../docs/development.md#desktop-and-ui-acceptance). Report live observations separately from automated checks.

## Run checks

Use Node with node:sqlite support and installed plugin dependencies. The current baseline uses Node 26. Run the helper with one scope.

```sh
node .dsh/skills/dsh-plugin-dev/scripts/verify.mjs memory
node .dsh/skills/dsh-plugin-dev/scripts/verify.mjs routing
node .dsh/skills/dsh-plugin-dev/scripts/verify.mjs observability
node .dsh/skills/dsh-plugin-dev/scripts/verify.mjs ui
node .dsh/skills/dsh-plugin-dev/scripts/verify.mjs all
node .dsh/skills/dsh-plugin-dev/scripts/verify.mjs sdk
node .dsh/skills/dsh-plugin-dev/scripts/verify.mjs release
```

- `all` covers the three plugin suites, shared UI and E1 tests when present. For retrieval changes also run `node dsh-memory/eval/eval-bilingual.mjs` when available. Label simulated providers explicitly.
- `release` adds `scripts/release-matrix.mjs` and the SDK check. For one isolated plugin use `node scripts/release-matrix.mjs memory`, substituting routing or observability. Inspect skip counts and confirm the combined lifecycle test ran in the full suite.
- `sdk` uses the installed macOS app's Electron and exported tool validators against checkout code with synthetic services. Set DSH_APP to an alternate .app path. Missing SDK or a failed check must be reported as unverified or failed. Run the portable checks independently when needed.
- Record actual counts and failures. Check new untracked files as well as tracked diffs. A dry-run package check does not install the plugin.

## Diagnose Desktop failures

For a visible tab returning HTTP 404, identify the exact request and verify its backend registration. Inspect the profile link and effective bundle, then check initialization errors before changing client paths. A missing session can still return a successful empty response. A 403 requires an authorization check.

For Memory, tool registration runs before web route registration. Desktop rejects an output schema with both type and oneOf on one node. Put type on each union branch. Validate representative returned values too. Check both /memory-status/session and /memory-status/snapshot. If the isolated check passes, verify the running build and actual requests before claiming the UI has recovered.

## Coordinate long work

Keep the requested scope, a stable work ID and a short record of verified progress. Avoid retrying unchanged failures. Use direct lead delegation only when authorized and available. Assign disjoint file ownership and keep independent review separate from implementation. When DSH routing is available, select for each new dispatch, pass a stable workId, use the returned provider, model and descriptionPrefix, and verify the child actually ran. A null route stops that dispatch. Check configured, requested and inherited locality before retrying. Local tests alone do not require local inference.

Use workflow_status at phase boundaries if available. On warnings check repeats, budget and prior work before continuing. Respect autoSave and autoRecall when using workflow_checkpoint. Use a project ledger when tools or writes are unavailable. Record affected files, passed and failed checks, blockers and next action. On resume compare the ledger with the working tree and revalidate pending work. A completed turn does not prove acceptance.
