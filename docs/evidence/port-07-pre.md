# PORT-07-PRE · Trusted MCP integration feasibility

20 December 2026 · detached base `86e8a123900064b6912313f85926f31ba2db1d95` · analysis only.

**Decision: NO-GO.** PORT-07 remains **Conditional/blocked** and PORT-08 remains **Conditional**. The installed DSH 0.3.0-rc.4 runtime and the inspected public MCP SDK provide useful primitives, but no verified end-to-end mechanism currently establishes a trusted MCP caller principal, binds that principal to an owner-controlled project membership, and invokes the existing in-process Memory search under per-operation freshness and revocation checks. A protocol mock, a connected transport, MCP `clientInfo`, a caller path, or a model-generated project ID does not close this gap.

This is a feasibility result, not a production adapter, a second-host claim, or a finding that authenticated MCP is impossible. A future independently packaged adapter may become admissible after the concrete gates below are demonstrated.

## Scope, reused contracts, and method

The Phase 4 contract limits this package to this evidence and, only where justified, disposable `dsh-memory/test/port-07-pre*` checks. No production file, shared contract, roadmap/register, Host file, profile, or configuration was changed. Runtime Inspect was read-only; installed ASAR files were read through the Host file reader or the installed Electron in Node mode. No live profile/private provider data was opened and no listener or persistent service was started.

Reused, without repeating their implementation or reviews:

- [PORT-01 contract v1](../../platform-contracts/README.md#trust-boundary): full principal/platform/project/workspace identity, deny-first `begin` → `disclose`, independent capability and authorization, revision freshness, and terminal cancellation/disposal.
- [PORT-02 search boundary](../../dsh-memory/search-service.mjs): plugin-local owner and origin pinning, project-only retrieval, limit 1–20, a 1–512-code-point nonblank query, storage/ranking ownership, and reauthorization after retrieval and before disclosure. [Existing parity evidence](../plugins/implementation.md#port-02-project-scoped-memory-search--19-december-2026) also covers cancellation, late revocation, stale identity, empty results, ordering, sanitized failures, and no durable mutation.
- [PORT-03–PORT-05 delivery boundaries](../plugins/implementation.md#phase-3-delivery-and-verification): separate policy, credential, transport, and Host ownership; no shared storage or central runtime is inferred from those deliveries.

## Capability evidence and classification

Runtime version was established by Host Inspect `Runtime.getVersion` → `0.3.0-rc.4`; the installed CLI manifest and DSH MCP client bundle have the same version. Shell Node is `v26.5.0`; installed Electron Node is `v24.22.3`. The inspected upstream MCP client and server SDK packages are both `2.2.0`.

| Classification | Capability and exact evidence | Security/feasibility consequence |
| --- | --- | --- |
| **Supported public, runtime-inspected** | RC4 `mcpManager.register/list/probe/restart`, `mcpClientHost.validate/mount/probe/authorization`, plus their disposer, signal, reconnect, and OAuth types returned by Inspect. `@deepseek-ai/dsh-mcp-client/README.md:28-33,78-82,94-104` describes an **outbound client** for external MCP servers. | Useful for consuming an existing server and for lifecycle design. It is not inbound MCP hosting and supplies no server-side caller principal to Memory. |
| **Supported public, runtime-inspected** | RC4 `tools.register/execute` and `ToolExecutionInput.signal`; `connection`/`connection.authentication` expose authenticated `PeerScope { id, principal, signal, dispose }`; `webServer` exposes disposable HTTP routes; `remoteAccess` exposes invalidation and per-decision Remote policy primitives; `workspaceRegistry` exposes an owner-side workspace registry. | These are generic native-tool/RPC/HTTP contracts, not an MCP identity bridge. `dsh-client-connection/README.md:41-55` requires authenticated Peers for Host RPC, while `dsh-api-remote-access/README.md:27-40,83-87` scopes decisions to Gateway Remote calls and warns that exact Fetch routes need their own rule. None may be treated as MCP membership evidence. |
| **Public SDK, source-verified but runtime-unverified** | `@modelcontextprotocol/server@2.2.0` exports `createMcpHandler`, `verifyBearerToken`, and `requireBearerAuth`. `server/dist/mcp-DYuW2ZSs.mjs:501-530,566-600` calls an injected token verifier and enforces scopes and expiration. `server/dist/index.mjs:236-246,1362-1366,1416-1421` propagates `authInfo` to server/tool handlers. | This is a plausible future HTTP authentication seam. The verifier must actually establish issuer/subject and freshness; SDK plumbing alone is not admission. The SDK states at `index.mjs:1305-1307` that it performs no token verification and never derives `authInfo` from headers. No adapter composition was executed. |
| **Internal design evidence, not a public trust contract** | RC4 `dsh-mcp-client/src/tools.ts:226-240` sends only raw tool name/arguments plus cancellation/timeout to `client.callTool`; `src/connection.ts:383-388` constructs fixed client information; `src/generation.ts:68-117` owns cancellation and confirmed closure. | The local Agent/execution identity is not sent as a Host-attested MCP principal. Self-declared initialize/client metadata, a namespace, or a session ID cannot authorize search. These internals may guide lifecycle work but must not be imported as a public identity API. |
| **Delivered project-local source, not a Host/public protocol** | `dsh-memory/search-service.mjs:149-228,259-335` and `index.js:1097-1164,1918-1945` implement trusted-scope authorization and fresh disclosure over a plugin-owned store. | Reuse this boundary in process. Do not open its SQLite file to another process or mistake its injected `trustedScope` for an authenticated network identity. |
| **Experimental; not accepted as evidence** | `@deepseek-ai/dsh-experimental-liveshare` is named in the RC4 CLI manifest, but no experimental Liveshare API was inspected or used. | No experimental non-owner/Peer mechanism closes the MCP gate or supports a second-platform claim. |
| **Unavailable in the inspected supported surface** | No inbound MCP server-registration service, Host-attested MCP caller-to-PORT-01 principal mapping, Memory-specific project membership/authorization service, or supported cross-process Memory search bridge was found. `@modelcontextprotocol/node` was also absent at the installation's top-level module directory. | The current end-to-end PORT-07 mechanism is unavailable. A standalone stdio/SDK server cannot read Memory without prohibited database sharing or a new authorized bridge. A future HTTP adapter must directly package and verify every dependency rather than rely on DSH's transitive development dependencies. |

### What the bearer SDK does—and does not—establish

`verifyBearerToken` is a real public verification extension point, not a verifier by itself. An admitted adapter still needs a named trust issuer, cryptographically or otherwise authoritatively validated tokens, a stable subject and local profile binding, scope/expiry enforcement, revocation behavior, and failure handling. `createMcpHandler` also seeds protocol client identity from request metadata (`index.mjs:1403-1405`); that metadata is caller-declared and must remain informational only.

stdio close behavior (`server/dist/stdio.mjs:14-24,88-99`) and DSH client cancellation are useful lifecycle facts, not identity. A spawned child inherits no trustworthy principal merely because DSH launched it, and a standalone process has no supported access to the in-process Memory service. Consequently neither “stdio plus configured cwd” nor “HTTP plus an `authInfo`-shaped fixture” is a supported integration mechanism today.

## Minimum future trusted binding

The future adapter must construct the following entirely from trusted server-side state before calling `createSearchService.recall`:

- **Platform:** adapter-owned `{ name, instanceId, generation }`; reload/replacement changes generation.
- **Principal:** `{ issuer, subjectId, profileId }` from verified token/auth server state plus the owner-controlled local profile mapping. MCP `clientInfo`, token text alone, and a Peer/connection ID are not substitutes.
- **Project/workspace:** `{ originInstanceId, key }` and workspace ID from an explicit, revisioned owner grant. A path may be an internal lookup key only after authorization; it never establishes membership. Same-path different-owner and same-path different-origin cases remain isolated.
- **Operation authority:** `memory.search`, supported capability, binding ID/revision, authorization decision/revision, and `sessionRequired:false`. No global or session fallback is permitted.
- **Lifecycle/freshness:** current cancellation/disposal plus a `refresh()` that re-reads token/membership validity, binding, platform generation, and authorization after every asynchronous retrieval/embedding step and before disclosure. Any mismatch requires a new `begin`; late hits are discarded.

### Binding and denial matrix

| Case | Required result and retrieval boundary |
| --- | --- |
| Missing, malformed, expired, or unverifiable credential | Refuse before scope construction/retrieval; no alternate token, anonymous, stdio, or global path. |
| Verified credential without trusted issuer/subject/profile mapping | `unavailable`/denied with zero hits; connection success is irrelevant. |
| Principal lacks the exact workspace/project membership | `denied`, zero hits, before retrieval; no lookup of another project to “help”. |
| Caller supplies path, cwd, project/workspace/principal/session ID, or contradictory `clientInfo` | Never use it as authority. The minimal tool schema omits these fields; reject malformed input without widening scope. |
| Capability unknown/unsupported or operation not authorized | `unavailable` or `denied` respectively; capability discovery never overrides denial. |
| Binding/session/platform generation or authorization revision becomes stale | `stale`, zero hits; retry only through a fresh trusted `begin`. |
| Membership/token is revoked or expires while retrieval is pending | Fresh disclosure denies or reports stale with zero hits and sanitized diagnostics. |
| Cancellation or adapter/plugin disposal before or during work | Terminal `cancelled`; stop disclosure, abort owned work, and settle teardown. |
| Store principal/origin differs, or retrieval returns a non-project row | `denied`, zero hits; never filter a global row into apparent project success. |
| Retrieval/refresh fails or returns private error text | Reauthorize, then return `unavailable` with no hits, raw path, stack, credential, prompt, vector, or private error. |
| Authorized query has no matches | `empty`, not denial/unavailability. Authorized hits retain Memory ordering and limits. |

Denial wins over support and cancellation, matching PORT-01. Cancellation, identity mismatch, and authoritative-read failure are terminal for that invocation; no retry resets freshness or uses another store.

## Read-only search contract for a future admitted adapter

Expose one explicit project-search operation only—no save/update/delete/pin/checkpoint, rules/evidence/fact expansion, prompt injection, automatic recall, resource aggregation, or generic database endpoint.

**Untrusted input:** `{ query, limit?, mode?, minScore?, strictHybrid?, archived?, asOf?, kind?, entity? }`. Normalize/validate exactly as the existing DSH adapter: NFC-trimmed nonblank query of 1–512 code points, integer limit 1–20 (default 5), and existing mode/filter/range rules. The adapter, not the caller, fixes `scope:'project'` and supplies any embedding vector through Memory's configured embedding identity. Do not accept scope/project/path/principal/session identifiers, raw vectors, embedding endpoints/keys, cursors, or write triggers. A scope-bound cursor requires a separate later contract; current PORT-02 has none.

**Processing:** authenticate → map trusted principal → resolve revisioned membership → `begin` → bounded Memory retrieval with existing ranking, embedding identity, thresholds, and filters → fresh authorization/lifecycle read → `disclose` → apply the existing disclosure/result-budget policy. Semantic/hybrid behavior and explicit-search failure/fallback behavior must not change. No automatic save, checkpoint, prompt mutation, or unexpected provider request is permitted.

**Output:** a structured envelope distinguishing `ok`, `empty`, `unavailable`, `cancelled`, `stale`, and `denied`; authorized hit IDs/content/metadata in existing order; `scope:'project'` on success; and explicit truncation where the existing result budget (currently 4,096 code points in `buildSearchResult`) removes whole lowest-ranked rows. Transport need not expose internal principal, workspace, origin, or project-key binding fields. Empty success must not be collapsed into an error. Diagnostics contain only fixed reason/detail vocabulary, never raw storage or authentication errors.

## Storage ownership, packaging, cancellation, and rollback

- Memory remains the sole owner of SQLite, sqlite-vec, retrieval, ranking, embeddings, and migrations. No multi-process database opening, database copying as an access mechanism, historical ID rewrite, cross-origin merge, or shared platform service.
- The preferred future shape is an optional adapter beside the in-process Memory service, disabled without changing existing DSH behavior. If another hosting shape is proposed, it must first establish a supported authorized bridge; direct database sharing is not a fallback.
- Package the MCP server/SDK and any HTTP adapter as direct, pinned dependencies of the independently installable Memory bundle. Do not depend on ASAR placement or `dsh-mcp-client`'s development dependency. Prove isolated install/import and no required sibling plugin or central abstraction.
- Combine request cancellation with adapter/plugin/server disposal. Withdraw the route/registration first, abort and drain owned requests, dispose authenticated Peers/server instances, and suppress every late result. The DSH client's possible session-reconnect retry does not weaken server-side fresh disclosure.
- **PRE rollback:** remove only this evidence. **Future adapter rollback:** remove its optional registration/package and direct dependencies after quiescent disposal; no schema migration or database restoration is involved. Repeat baseline project/global reads on disposable fixtures and confirm the standalone Memory bundle still works.

## Disposable verification strategy and actual gates

No new `port-07-pre*` test was added. An SDK-only mock would exercise protocol plumbing without a real trusted issuer/membership mechanism and therefore cannot change the NO-GO decision; repeating PORT-01/02 tests is outside this package. Their historical results are evidence inputs, not newly executed checks here.

### PORT-07 admission prerequisites

1. A named, versioned inbound hosting composition can run the adapter beside Memory using supported public APIs, including MCP POST/transport behavior and quiescent disposal.
2. A real verifier establishes issuer/subject/profile with expiration, required scope, revocation, and verifier-failure denial. Actual adapter evidence must go beyond self-declared `clientInfo` or an `authInfo` mock.
3. Explicit owner-controlled, revisioned principal → workspace/project membership is connected to PORT-01 `begin`/`disclose`; forged paths/IDs and cross-owner/same-path cases fail closed.

### PORT-07 implementation acceptance, if admitted

4. The complete denial matrix passes on a disposable store, including late revocation, cancellation during embedding/retrieval, disposal, stale bindings, global-row rejection, empty/hit/order/limit parity, and sanitized errors, with zero durable writes or unexpected provider calls.
5. Independent packaging includes direct dependencies and passes isolated install/import; disabling/removing the adapter leaves baseline DSH Memory behavior intact. Fresh security/architecture review finds no unresolved P0/P1 and `plan`/whitespace checks pass.

### PORT-08 additionally requires

Integrated/accepted PORT-07, one named target host and exact host/client/SDK versions, its actual authenticated transport and owner-mapping configuration, an independent target-owned store/origin, the same search and denial matrix, observed unsupported capabilities, and successful disable/removal/rollback on that host. No second-host or remote-access claim exists before that run, and none is authorized by this document.

## Verification record and remaining acceptance

- Analysis/runtime/source inspection: complete at the versions above; no production or profile mutations.
- `node .agents/skills/dsh-plugin-dev/scripts/verify.mjs plan`: **PASS** after the lead added the incoming implementation-register entry — 28 documents, 999 links, 613 anchors, 33 scheduled packages and 18 acceptance IDs; 12 optional Harness checkout references remain unverified in this detached worktree.
- `git diff --check`: **passed**. Scoped status showed only this evidence and its serialized implementation-register entry; no test or production file was added.
- Focused new test: **not added, for the protocol-mock reason above**. Existing Memory/platform suites were not rerun.
- Fresh DeepSeek V4 Pro security/architecture review: **ACCEPT**, no P0/P1/P2; every installed Host/SDK citation was independently checked. The single P3 was the initially missing register link, now supplied. PORT-07 remains NO-GO until admission prerequisites 1–3 are met; PORT-08 is not ready to start.
