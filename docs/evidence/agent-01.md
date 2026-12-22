# AGENT-01 execution and authorization contract evidence

**22 December 2026 · base `e59fcddc006a473416d7450a925a0ad69d9932ac` · detached `AGENT-01` worktree · shell Node `v26.5.0`.** This package freezes host-neutral contracts only. It registers no provider, starts no external process and changes no live profile or production route.

## Delivered boundary

The `agent-provider/v1` contracts validate AgentProvider, AgentCapabilities, AgentRequest, AgentRun, AgentResult and AgentEvent data with unknown-version and unknown-field denial. Capabilities distinguish `supported`, `unsupported`, `unknown` and `denied`; process execution and model inference locations remain separate.

`beginAgentRun` and `authorizeResume` require trusted time, current owner/composition locality policy, scope and authorization revisions, independent agent/model decisions, required submit/resume and final-result operations, and exact strict identity constraints. `acceptAgentRun` binds the successful decision to the actual request/provider run and returns an opaque, deeply snapshotted accepted record. Disclosure, subsequent resume and `acceptAgentResult` consume that record rather than caller-supplied accepted state. Module-private WeakMaps bind these host-local records by object identity; JSON clones, reflected properties, proxies and other module instances cannot reproduce them.

The contracts also freeze bounded content/events, stable public error classes, deadline/cancel/cleanup classification, request/run/native/external-session identity, explicit-model result matching, and usage/cost source identity, coverage, currency and unknown semantics. Workspace tickets carry trusted binding identities rather than caller raw paths. No Cordis, sibling-plugin or runtime import is present in the contract package.

## Verification

- `npm test --prefix dsh-agent-provider`: **80/80 passed**, zero failed or skipped. Coverage includes valid initial/resume flows; startup, disclosure and resume revocation; cross-owner/project/workspace/parent denial; stale scope/revisions; missing trusted time; independent locality; strict model/run/result binding; required-operation denial without adapter calls; event/content bounds; cancellation and cleanup; and duplicate/conflicting measurement sources.
- All contract/test JavaScript passed `node --check`; tracked and new-file whitespace checks passed.
- `node .agents/skills/dsh-plugin-dev/scripts/verify.mjs`: **passed** after task-local test dependencies were restored. All repository tests, plan checks and installed SDK probes passed with zero failures, timeouts, unavailable results or skips. The detached worktree left 22 optional Harness documentation references unverified because its nested checkout is absent.
- Independent `pro-max` review reproduced the initial 64/64 suite and found accepted-scope, trusted-locality, required-operation, result-identity and trusted-clock gaps plus five lower-severity defects. The implementation converted the findings to regressions. Follow-up review found and corrected the remaining decision-to-run provenance gap and Symbol-reflection forgery path. The final targeted review found no related remaining P0/P1 and reproduced the final **80/80** suite.

The first default API attempts failed only on missing task-local test dependencies: Memory's locked `sqlite-vec` and Model Provider's existing Host/test modules. Restoring the locked Memory dependency and copying the established local Model Provider test dependencies resolved those environment failures; no production manifest was changed.

## Remaining acceptance

AGENT-02A/02B must prove trusted snapshot storage and propagation, real provider/native identity, actual zero-side-effect denials, continuous event-stream limits, real clock/abort wiring, native cleanup and any Kimi resume behavior. No real account, paid provider, production execution, Desktop GUI or live credential result is claimed here.
