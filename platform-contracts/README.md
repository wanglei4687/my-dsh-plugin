# Platform contracts — normative contract v1

Executable specification and conformance suite for platform identity, scope,
authorization, freshness, lifecycle and DSH project/pin-scope compatibility.
This directory is **not** a package or plugin: it has no `package.json`, no
`apply`, no registration, no storage and no runtime entry point. It imports
nothing from the six bundles and nothing from Cordis or the DSH SDK.

The two original scope modules and the execution contract module are synchronous, deterministic, side-effect-free ES modules with **zero imports**. Inputs and outputs are JSON-like plain data. Expected security and validation failures return a decision object — they never throw.

## Modules

- `src/scope.mjs` — `authorizeScope({ phase, operation, binding, hostCapability, authorization, lifecycle, ticket })`.
- `src/dsh-compat.mjs` — `resolveDshProject({ cwd, git })` and `resolveDshPinScope({ enabled, autoRecall, cwd, resolution, projectKey })`.
- `src/execution.mjs` — `validateContract(kind, value)` for versioned Task, Plan, Execution, ExecutionResult, Capability, Routing, Context, Memory, Retrieval, Artifact, Verification, Budget, Cost, Evidence, Event and Authorization envelopes. It exports the shared Task/Verification states, result availability/types, error categories and sensitivity levels. Unknown cost and usage remain `null`; malformed or non-plain JSON returns a structured validation error.

`ExecutionResult` mirrors a Task Kernel `resultDetails[nodeId]` entry on the
standard envelope (`schemaVersion`, `id`, `revision`, `createdAt`). Required
fields are `taskId`, `nodeId`, `source` (non-empty identifier or plain record,
with string `taskId`/`nodeId` when present), `availability` (`available`,
`empty`, `unavailable`, `missing`), `type` (`text`, `markdown`, `structured`,
`json`, `blocks`, `reference`, `mixed`, `none`), `content`, `text`, `structured`,
`blocks`, `resultRef`, `contentSize` (non-negative integer or `null`), boolean
`truncated`/`partial`, `sensitivity` (`owner` or a standard sensitivity level),
`verificationStatus` (`PENDING`, `PASS`, `FAIL`, `UNKNOWN`, `PARTIAL`,
`NOT_APPLICABLE`) and `recovery` (`null` or JSON). All nullable value fields must
be present (explicit `null`, never omitted). `empty` is a successful, explicitly
empty outcome (`content` is `null` or `""`, `resultRef` is `null`); `unavailable`
and `missing` are absent outcomes (`content` and `resultRef` are `null`). Required
output missing from a node surfaces as `unavailable`/`missing` (or an omitted
required field fails `REQUIRED_FIELD`), never conflated with `empty`. Standard
strict-JSON, size/depth and sensitive-key checks apply to `content`, `structured`,
`blocks`, `source` and `recovery` alike.

### `scope.mjs` data model

```text
Platform                 = { name, instanceId, generation }
Principal                = { issuer, subjectId, profileId }
Project                  = { originInstanceId, key }
TrustedWorkspaceBinding  = { bindingId, revision, platform, principal, project,
                             workspace:{id, normalizedPath?}, session:{id, revision}|null }
Operation                = { name, sessionRequired }
HostCapability           = { platformInstanceId, operation, status }   // supported | unsupported | unknown
Authorization            = { bindingId, operation, decision, revision } // allow | deny | missing | stale
Lifecycle                = { cancelled, disposed }
ScopeTicket              = { operation, platform, principal, project, workspaceId,
                             session, bindingId, bindingRevision, authorizationRevision }
```

`authorizeScope` returns `{ ok:true, ticket }` or `{ ok:false, reason, detail }`.
`reason` is one of `denied | cancelled | disposed | missing | unsupported |
unknown | stale`; `detail` names the failed field only, never its content or a
path.

- **`begin`** mints a ticket solely from the current trusted binding (plus the
  operation and the current authorization revision).
- **`disclose`** requires the original internal ticket plus freshly re-read
  binding/capability/authorization/lifecycle snapshots, and compares the
  operation, full principal/project/platform/workspace/session identity, the
  binding ID and revision, and the authorization revision. Any mismatch is
  `stale`; a retry must be a **new** `begin`.

**Decision precedence (deterministic):** a matching `deny` wins first (denial
wins even alongside capability support or cancellation); then
cancelled/disposed; then missing identity; then stale identity/session/
authorization; then unsupported/unknown capability; then missing authorization;
then allow.

### `dsh-compat.mjs` data model

```text
resolveDshProject({ cwd, git })
  -> { status:'none' }                                         // genuinely cwd-less
   | { status:'resolved', source, keyMaterial, path }          // git | directory
   | { status:'unavailable', reason }                          // invalid-cwd | git-unavailable

resolveDshPinScope({ enabled, autoRecall, cwd, resolution, projectKey })
  -> { status:'project', projectKey }
   | { status:'global-only', projectKey:null }
   | { status:'omitted', reason }
```

`git` is an adapter-supplied **plain-data outcome** (the adapter owns the actual
spawn and realpath normalization): `{ kind:'ok', commonDir, topLevel }`,
`{ kind:'not-repository' }`, `{ kind:'error', reason? }`, or `null` (no git
capability). A successful repository resolves to `keyMaterial:'git:'+commonDir`
and the top-level path (or the cwd when a top level is absent). A **reliable**
non-repository resolves to `keyMaterial:'dir:'+cwd`. Timeout, spawn failure,
malformed output, an unknown outcome or a missing git capability all produce
`git-unavailable` with **no** directory, alternate or global fallback. The
normative DSH `project.key` is the lowercase SHA-256 of the UTF-8 `keyMaterial`;
hashing stays in the future host adapter (tests verify precomputed vectors with
`node:crypto`).

## Trust boundary

- The **host adapter** is the only source of trust. It resolves the principal,
  platform instance, project binding, capability, authorization and lifecycle,
  and it owns git spawn, realpath, credential lookup, storage and registration.
- Caller input (`cwd`, `projectKey`, account labels, model-generated
  identifiers) is **never** authority. `authorizeScope` has no caller-input
  parameter, and `resolveDshProject` consumes only adapter-classified facts.
- The domain predicate never receives credentials, raw paths, stored vectors,
  cursors or live session history, and it emits none of them.

## Invariants

1. **Isolation key.** Project data-isolation key is
   `(issuer, subjectId, profileId, originInstanceId, project.key)`. Two owners
   on the same path, two platform origins sharing a principal/path, and two
   clones of one repository stay isolated.
2. **Path is not authority.** Tickets never contain `normalizedPath`,
   credentials, hits, cursors or caller input; untrusted paths cannot grant
   access.
3. **Freshness.** Missing and stale bindings are rejected; a binding/session/
   platform-generation/authorization-revision change between `begin` and
   `disclose` yields `stale`.
4. **Revocation.** A matching `deny` wins over support and cancellation; a late
   disclosure after revocation yields zero hits.
5. **Capability ≠ authorization.** `hostCapability` and `authorization` are
   independent arguments. Capability support can never authorize, override a
   denial, reset freshness or extend cancellation.
6. **Lifecycle.** Cancellation and disposal are terminal for the invocation.
7. **Independence.** The modules have zero imports and reference no Cordis,
   host SDK, compute engine, storage, network, process, timers or Node builtin.

## Threat model

| Threat | Mitigation |
| --- | --- |
| Two owners collide on the same path | full-principal + origin-instance + project-key isolation; cross-disclose is `stale` |
| Caller forges a path/project/principal | host-only binding; path-free ticket; adapter-classified git facts |
| Missing or stale authority | `begin`/`disclose` identity, session and revision comparisons |
| Revocation before a late disclosure | matching `deny` first; `phase:'disclose'` before hits |
| Capability confused with authorization | independent capability/authorization arguments; deny wins |
| Transient git failure rekeys a project | `git-unavailable` with no directory/global fallback |
| A foreign authorization snapshot | rejected as `stale` |
| Cordis/DSH/compute coupling | zero-import modules + `independence.test.mjs` |

## Acceptance map

| Requirement | Verified by |
| --- | --- |
| same-path different-owner isolation | `authorizeScope` identity cases (`identity.test.mjs`) |
| untrusted caller paths | host-only binding + path-free ticket + `resolveDshProject` trusted facts |
| missing/stale bindings | `begin`/`disclose` comparisons (`freshness-lifecycle.test.mjs`) |
| revocation prevents late disclosure | `phase:'disclose'` before returning hits |
| capability ≠ authorization | independent capability/authorization args (`authorization.test.mjs`) |
| Cordis/DSH/Compute independence | zero-import modules + `independence.test.mjs` |
| DSH compatibility | `resolveDshProject`/`resolveDshPinScope` + DSH SHA-256 vectors |
| no P0/P1 | fresh independent review |

## Verification

Run from the repository root:

```sh
node --test platform-contracts/test/*.test.mjs
node --test dsh-memory/test-memory-policy.mjs
node .agents/skills/dsh-plugin-dev/scripts/verify.mjs memory
node .agents/skills/dsh-plugin-dev/scripts/verify.mjs plan
git -C /Users/lei/my-dsh-plugin/worktrees/PORT-01 diff --check
```
