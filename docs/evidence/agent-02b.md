# AGENT-02B Kimi ACP adapter evidence

**23 December 2026 · base `4433b2f902a7e930ca70268211119a831b1e0b33` · initial adapter commit `944eb6193bc7d6e1b70748bb135563b289b28ad3`.** The adapter composes the native generic ACP provider and Host activation lifecycle. It contains no substitute protocol client or process manager.

## Delivered behavior

The Kimi ACP adapter uses the frozen begin → accepted-run → native result → accepted-result → disclosure chain. Requests are synchronously cloned and deeply frozen before the first asynchronous operation. Workspace and native parent resolution use the same accepted binding, followed by a final trusted authorization check immediately before dispatch. Resolver cancellation, deadline and unload share a bounded startup transaction; late resolution cannot publish a run.

Composition requires explicit, distinct, absolute, owner-authorized `KIMI_CODE_HOME` and `HOME` paths before loading the native provider. Permission remains `reject`. A declared static model must exactly match the isolated Kimi `default_model`; drift or unattested direct-adapter declarations are denied. Native-default models remain `selectedModel:null`, and unreported model/usage/cost remain unknown.

Non-text content, per-call model/effort, resume and structured events are explicitly unsupported. Image/resource and revoked requests produce zero native spawns and zero provider requests. Native `aborted` without a local stop cause maps to cancelled; null or malformed results cannot become successful. Errors are bounded and classified without raw causes.

## Verification

- `node --test dsh-agent-provider/test/kimi-acp.test.js`: **66/66 passed**.
- `npm test --prefix dsh-agent-provider`: **146/146 passed**, including the 80 frozen contract tests; zero failed or skipped.
- `AGENT00_PROGRESS=1 node scripts/acceptance/agent-02b-kimi.mjs`: **exit 0**, 43.587 seconds on the final implementation. Real Kimi CLI `2.10.1`, DSH/native ACP `0.3.0-rc.4`, isolated temporary homes and loopback Chat Completions.
- Runtime evidence: exactly 10 accepted IDs, 10 fresh child IDs and 10 matched Host start/end pairs; all native processes quiescent. Default/static model, cancel, wall-clock timeout, permission denial, fresh-session isolation, disclosure revocation and unload/remount passed. Image/resource/model/effort/revocation/static-model drift cases all proved zero spawn; no marker side effect occurred.
- `node .agents/skills/dsh-plugin-dev/scripts/verify.mjs`: **passed** after task-local test dependencies were restored, with zero failed, timed-out, unavailable or skipped checks. Twenty-two optional Harness documentation references were unverified because the detached worktree lacked its nested checkout.
- Independent `pro-max` review initially found five P1 and three P2 defects covering mixed snapshots, mutable requests, ambient home access, false-success mapping, resolver cancellation, static-model drift, disclosure draining and raw errors. Re-review reproduced the final 66/66 and 146/146 suites and reported **zero remaining P0/P1/P2**. The reviewer inspected the runtime assertions but did not independently rerun the long probe.

No real account, paid endpoint, default Kimi home, live profile or production route was used. Generic Harness ACP still does not expose direct Kimi CLI set-model/resume capabilities; those remain unsupported by this adapter.
