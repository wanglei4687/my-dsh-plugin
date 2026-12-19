# Platform portability and adapter design

**19 December 2026 · Design for review.** The [roadmap](../roadmap.md#platform-portability) owns admission and ordering. The first use case is a user requesting a bounded, project-scoped Memory search from another agent host. The existing DSH installation must continue working independently. No second host has been chosen or verified.

## Scope and architecture

Adding a model catalog or balance endpoint changes Model Provider. Adding an inference endpoint requires the Host's model registration and authorization. Supporting a different agent runtime also requires trusted identity, tool lifecycle and cancellation. A client that can call a search tool may still lack hooks for automatic recall, model binding or session recovery.

Keep domain decisions inside the existing plugin that owns them. An adapter translates host inputs, validates authority and converts outputs. Domain functions accept bounded data and explicit dependencies. Keep SDK objects, credential lookup and registration disposers in the adapter. Start with local modules in each independently installable bundle. Extract a shared package only after two consumers demonstrate the same contract and isolated packaging works. No central event bus, shared writer, mandatory sibling import or new daemon is required.

### Host and compute adapters

Keep the [compute interface](compute-engine-proposal.md#independent-compute-interface) behind each domain. A host adapter resolves caller authority and translates tool requests. It never selects a native library or exposes a generic compute tool. The domain can run with JS alone on every supported host. A compute adapter receives only a bounded snapshot after authorization. Keep platform capability checks separate from backend compatibility checks.

For PORT-00, record the JS control, snapshot fields and forbidden dependencies for each candidate operation. The first Memory search pilot must work without a compute package, worker or native compute addon. Existing SQLite and vector storage dependencies remain with Memory. Any later acceleration follows the [compute gates](../roadmap.md#compute-engine-delivery-order) independently.

### Baseline to verify in PORT-00

The following source observations seed the audit. Record a revision, relevant dirty files, installed version, actual exercise path, evidence and gaps for each operation. Distinguish public in-process Host APIs, out-of-process protocols and internal helpers. The [capability ledger](architecture.md#capability-evidence-ledger) includes historical observations. Recheck version-sensitive claims against the target.

| Area and source | Current dependency | Proposed boundary and missing-capability behavior |
| --- | --- | --- |
| [Memory](../../dsh-memory/index.js) · resolveProjectInfo, recallLimits, systemPrompt | Session cwd, Git common directory, prompt hooks, [SQLite and sqlite-vec](../../dsh-memory/storage-sqlite.js) | Resolve a trusted project before retrieval. Keep indexing, hybrid ranking and embedding identity with Memory. Without injection hooks expose explicit search only. |
| [Routing](../../dsh-model-routing/auxiliary.js) · resolvePool and [selection](../../dsh-model-routing/intelligent-routing.js) | Host authorization, endpoint metadata, token meter and native child binding | Pass authorized candidates to the policy. Missing authority yields no eligible dispatch. If binding is unavailable, label an authorized recommendation advisory only. |
| [Model Provider](../../dsh-model-provider/provider-http.js) · providerGet | Credential references and provider-specific HTTP shapes | Resolve secrets inside the host adapter. Anonymous catalog calls omit credentials. Missing protected credentials stop before HTTP. Unsupported balances remain unknown. |
| [Context](../../dsh-context/engine/catalog.js) · sessionScope and [runtime](../../dsh-context/index.js) | Session version, owned sequences, surface, replacement lineage and token meter | Keep the single [preview planner](../../dsh-context/planner.js). Expose only provably authorized reads. Disable original recovery without ownership and lineage. Preserve literal search where native indexing differs. |
| [Observability](../../dsh-observability/index.js) and [attempt identity](../../dsh-observability/model-attempt.js) | Durable events, transient streams, session projections, child and tool outcomes | Normalize only supported metadata at capture. Missing lifecycle evidence stays incomplete. A disabled collector must leave functional results unchanged. |
| [Airtable](../../dsh-airtable/index.js) · apply | MCP manager, account registry, result projection and prompt guidance | Preserve the configured namespace owner, downstream decisions and disposal. A second client supplies its own registration and authorization. |
| [Desktop example](../../dsh-context/client.js) | Conversation slots, locale and session selection | Keep owner-filtered view data separate from host rendering. Omit unsupported panels. Clear stale or denied data. |

## Identity and capabilities

A trusted host binding supplies the principal, workspace, profile and platform instance. Resolve the project through an owner-controlled mapping. Session operations also require a host-issued session identity and revision or an equivalent freshness check. Scope transient caches, cursors, references and execution event IDs to these identities. Never accept caller-provided paths, account labels or model-generated identifiers as proof of access.

- Preserve current DSH Git and directory keys and existing global-pin behavior. The new project-only search must reject unresolved scope without widening to global or another project.
- Treat matching paths on two machines as unrelated. Treat different clones as separate until an authorized owner binds them. Cross-platform sharing requires an explicit binding to the same authorized project and principal. A transport connection alone grants no project access.
- Revalidate scope after asynchronous work and before returning results. Revoke outstanding handles on binding changes. If a host cannot prove isolation, keep its data separate. Never merge existing stores by path or rewrite historical IDs during adapter installation.

Decide per operation and caller. Check authorization independently of capability discovery. A denial always wins.

| State | Required behavior |
| --- | --- |
| supported | Use the verified operation within its declared bounds and current authority. |
| unsupported | Omit the operation or use an already authorized equivalent with matching scope and semantics. |
| unknown | Withhold the operation until a supported contract is established. Return the coverage gap. |
| denied | Stop the operation. No alternate credentials, storage reads, broader query or rerouted dispatch. |

Cancellation, identity mismatch and a failing authoritative read are terminal for that invocation. Preserve the [verified DSH read behavior](implementation.md#ctx-query-01-installed-sdk-native-path-end-to-end--19-december-2026). A missing optional telemetry service must never become a prerequisite for search.

## First contract and acceptance

Start with an internal search operation. The adapter resolves trusted scope separately from the untrusted query. Pass a bounded query, result limit, optional scope-bound cursor and cancellation signal. Reuse existing Memory limits, filters and ranking. Return authorized hits within the existing disclosure policy, a continuation when supported and an explicit outcome. Distinguish an empty success from unavailable, cancelled, stale and denied results. Keep raw paths, credentials, prompts, vectors and private content out of diagnostics.

1. Establish parity through the existing DSH tool with a disposable project-only corpus and deterministic embeddings. Compare hit IDs, order, scope, limits, paging where supported and empty results. Keep the existing embedding profile, document identity and thresholds.
2. Run the same fixtures through the isolated domain boundary without Cordis. Assert no automatic save, pin, checkpoint, prompt injection, provider call or durable memory mutation. Exercise denial before retrieval and revocation while retrieval is pending.
3. When admitted, add one MCP search tool against a disposable isolated store. Verify server-derived identity, input schema, cancellation, result filtering, registration and removal. Reject unsupported identity configurations. No write tools or direct multi-process database sharing.
4. Repeat on one named, versioned second host. Record the actual client and transport, available capabilities and unsupported features. A mock or protocol-only pass leaves host acceptance open.

### Regression matrix

| Risk | Required observation |
| --- | --- |
| Scope collision | Two owners, two projects, identical paths and reused session IDs cannot cross-read. Explicit mappings work only for the authorized owner. |
| Missing or stale authority | Missing cwd or binding, forged project, foreign cursor, revoked membership, restart and late responses disclose no protected hits. |
| Context drift | Test forks, nested replacements, redaction, CJK and emoji, abort and model switches. No new transcript, compression writer or model call. |
| Routing drift | Disabled, unauthorized, local-only, strict mismatch and unavailable binding cannot dispatch. Keep selection, dispatch, execution and verdict separate. |
| Accounting drift | Replay duplicate, late, failed, aborted and incomplete attempts. Preserve [trace contracts](../trace-contract.md) and Session accounting. Keep unknowns, currency, reported versus estimated cost and input/cache/reasoning inclusion rules explicit. Avoid summing overlapping tokens or charges. |
| Packaging and rollback | Install the affected bundle without siblings. Disable or remove the adapter, verify disposal and repeat baseline DSH reads. Any schema migration requires its own backup, rollback and admission plan. |

Apply the relevant rows per package. Follow [verification](../development.md#choose-the-checks) and [fresh independent review](../development.md#delegate-and-review). Record source, isolated bundle, installed SDK, transport and second-host evidence separately in the [implementation register](implementation.md#detailed-evidence). Compare latency, memory and call counts on identical fixtures before claiming an improvement. Leave native compute, automatic writes, live profiles and production routing defaults unchanged.
