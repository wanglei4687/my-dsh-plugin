# Context for DeepSeek Harness

Context estimates session pressure at an admitted agent step. It uses the native DSH token meter and uses the host content preview without writing to history. It does not intercept HTTP, start a proxy, request external summaries, or change host compaction settings.

## Native engine status

The [native architecture](../docs/plugins/architecture.md#native-compression-architecture) is a development target. No shipped mode enables a compression writer. Today `context_status` is always registered; with `allowRecovery: true`, `context_read` pages catalog-validated originals and `context_search` performs a bounded, local-only, scoped keyword search over visible messages, validated summaries and retained originals. Scoped planning lives in the single read-only [planner.js](planner.js) policy; it is not exposed as a tool. Compression and expansion remain [proposed tools](../docs/plugins/native-compression-engine.md#agent-contract). The [RC2 cancellation probe](../docs/evidence/core-delivery.md#native-engine-progress) blocks active rollout. Do not use the legacy prune setting to test a writer.

## Try it in a disposable profile

Link the package directory as `@local/dsh-context` and include that name in the test profile's `dsh.profile.bundles`. The [bundle](cordis.patch.yml) starts in observe mode. Leave billion-context out of the test profile to measure native behavior independently. Leave the existing Desktop profile unchanged during evaluation.

1. Run two steps on the same model and call `context_status` with `{}`. A missing prior request header, model switch, unknown window, or unavailable meter produces `available: false`. Confirm that the plugin itself leaves history unchanged.
2. In a separate disposable run set `mode` to `prune`. Generate large synthetic tool output and cross the pressure threshold. Expect `mode: shadow`, `fallback: no-scoped-adapter` and unchanged token counts. The host may already have pruned the result. Native automatic compaction can run independently.
3. Call `context_read` with a listed sequence, for example `{"seq":7}`. Pass the returned `next` as `offset` for subsequent pages. Try the same ID in another session without any pruned output. Expect `available: false`.
4. Check for a context selection in an active workflow trace and a concise handoff hint in a high-pressure parent's selection. Remove the bundle from the disposable profile to stop future processing. Removing it does not undo durable host pruning.

## Check active compression safety

Read `context_status.safety` even when the model estimate is unavailable. The current adapter reports `selective: false` and `reason: no-scoped-adapter`. Every mode reports `mutation: none`. The `recovery` flag indicates whether the reader is enabled. It cannot guarantee that an individual original is available. See the [installed RC2 safety result](../docs/plugins/native-compression-engine.md#active-safety-result).

## Read-only recovery

To observe pressure while retaining access to existing originals, apply this fragment to the Context bundle config in a disposable profile.

```yaml
mode: observe
allowRecovery: true
```

Reopen the same session and call `context_status` even if no model estimate is available. Read a listed ID with `context_read` and follow the returned offsets. The [persistence probe](test/persistence.mjs) checks that reading all 65 originals after a process change leaves the event count unchanged. The host can still record real tool calls.

`allowRecovery` defaults to false in `observe` and `shadow`. Both modes hide recovery IDs and omit the read tool unless explicitly enabled. In `prune`, recovery defaults to true and disabling it is invalid. Use a trusted model because the read tool can expose historical output. To revoke access, return to plain `observe` without the override and reload the bundle.

## Budget and scope

The prior request header must match the selected provider and model. Model information has a 200 ms wait limit. The step estimate includes the metered durable session and pending messages. The input budget equals the model window less the larger of the configured reserve (4096 tokens by default) and the header output limit or model default. Pressure is high at 75% of that input budget by default. Unknown or exhausted capacity skips planning. These are pre-request estimates. Changes to tools, adapter serialization, and downstream compression can change the actual input.

In shadow mode the native content preview and token meter produce candidate sequence numbers and estimated savings without mutating history. The planner protects the open turn, the two most recent completed turns and the last four visible nodes. It scans up to 4,096 events to verify call/result pairs, then considers older visible text results. An incomplete batch or failed tool protects the entire turn. A missing current turn makes the preview unavailable. A replacement or projection that changes the host content generation clears the previous proposal on read. The pressure estimate still describes the last measured step. See [RC2 implementation and acceptance](../docs/plugins/implementation.md) for its limits.

The legacy `prune` setting falls back to `shadow` and retains the recovery reader. A missing verified open turn yields `turn-unverified`. No plugin path calls the native whole-surface writer. The SDK tests invoke it independently on synthetic data.

A different session ID, version, directory, model or output limit invalidates the step snapshot. Inspect `context_status.invalidated` for `scope-changed` or `model-limits-changed`. A new visible node or a sequence or generation change suppresses stale proposals. Claims recheck the step, header, model metadata and meter. Provider metadata is resolved at step admission. An out-of-band provider change invisible to the current header and metadata object requires the next lookup.

The status tool can list recovery IDs even without a matching model estimate. Pass its next offset to page through 128 references at a time. Native recovery requires an owned visible replacement, its adjacent owned prune record and the original result. Both ranges must point to that single original and both tool call IDs must match. Missing evidence denies the read. Text pages are limited to 4,096 UTF-16 units. Reading untrusted original text may send it to the selected model. No recovery across projects or conversations is provided.

## Optional integrations

- `contextIntelligence.buildBundle(request, dependencies)` returns a versioned `dsh-context-bundle/v1` with bounded excerpts, source/recovery references, adaptive token budgets, pressure diagnostics, deduplication, progressive summaries and a compact handoff. `estimateTokens` may supply the native meter; otherwise the result explicitly labels its UTF-8 heuristic. Mandatory content is preserved or the build fails with `context-budget-exceeded`. This API never modifies Host history.
- `contextIntelligence.createRetrieval({sources, ...})` creates a `dsh-retrieval/v1` coordinator over explicitly authorized source adapters. It performs begin/disclose authorization around asynchronous fan-out, exact/keyword/structured retrieval, RRF fusion, recency/importance ranking, deduplication, bounded relationship expansion and optional reranking. Private semantic queries are local-only. Missing or revoked sources return explicit status with zero hits from those sources. `createMemorySource`, `createTaskSource`, `createArtifactSource`, and `createProjectFileSource` provide real Memory, Task, Artifact, and bounded local project-document adapters. No source database is read directly by Context.

- `context.recallBudget(session)` gives [adaptive Memory search](../docs/plugins/operations.md#automatic-search-budget) a synchronous token allowance. It returns zero at the 90% input ceiling and null when the session, route, workspace, version, generation or current measurement cannot be validated against the snapshot. It sends no memory content. The optional `context.recallWindow(session)` returns the remaining count and a single-use `claim(tokens)` for the current step. Successful claims debit the shared cap. The ceiling uses the larger of the durable count and the previously committed estimate to avoid charging already appended results twice. A stale claim cannot debit a new step. Disposal clears the snapshot.
- Memory exposes counts from the latest rendered pin block via `memoryPinStats.inspect(session)`. Null means unavailable. Rendering does not establish delivery. This integration cannot search, write or override recall controls.
- Routing reads `context.inspect(session)` synchronously. High pressure adds `advice.parentContext` to the selection. The caller can supply a [child token breakdown](../docs/plugins/operations.md#child-context-budget) independently of parent pressure. Eligibility, locality and authorization remain unchanged.
- Observability receives a V2 `context.selected` runtime event with an opaque selection ID, estimated token count and `verified: false`. It receives no message text or rule values. No delivery event is inferred. The [live Timeline panel](../docs/plugins/operations.md#read-the-live-context-estimate) reads a separate, timestamped snapshot.

## Replacement and read accounting

With `allowRecovery` enabled in the same scope, `context_status` and explicit `inspect(session, {accounting:true})` requests can return local estimates. Routine admission checks avoid this extra metering.

- `pairs` counts verified text pairs in the last 256 visible nodes, capped at 32 unique pairs and 500,000 UTF-16 units across originals and replacements combined. `reductionTokens` sums original minus replacement message estimates. Growth is negative. No measurable pair yields null. Limits, skipped content or failed estimates can set `partial`.
- `pages` counts successful `context_read` pages including repeats for the current session instance. Denials do not count. `readTokens` estimates the rendered JSON as a tool message. It starts at zero and becomes unknown if any page cannot be measured. Counters are held in memory and cleared on disposal.

The visible pairs and accumulated reads cover different windows. Keep them separate from preview projections and provider billing.

## Verification from the repository root

```sh
node --test dsh-context/test/*.test.js
node .agents/skills/dsh-plugin-dev/scripts/verify.mjs all
ELECTRON_RUN_AS_NODE=1 "/Applications/DeepSeek Harness.app/Contents/MacOS/DeepSeek Harness" dsh-context/test/sdk.mjs
ELECTRON_RUN_AS_NODE=1 "/Applications/DeepSeek Harness.app/Contents/MacOS/DeepSeek Harness" dsh-context/test/persistence.mjs
```

The SDK probe uses installed validators and the native pruner with an in-memory session and synthetic meter. The persistence probe writes synthetic records to the installed zstd JSONL backend, disposes Cordis, reopens the file in a separate Electron process and compares all 65 originals page by page. It also checks owner and guest status reads with synthetic web and session services before and after reopening. The separate lifecycle test mounts four plugins on a synthetic host. Live Desktop admission, service visibility in presets and observed provider usage still require a disposable profile.
