# AGENT-02A Codex adapter evidence

**23 December 2026 · base `4433b2f902a7e930ca70268211119a831b1e0b33`.** The adapter composes the official native Codex app-server provider and Host activation/subprocess lifecycle. It does not implement a protocol client, process manager or external session store.

## Delivered behavior

The Codex adapter uses the frozen begin → accepted-run → native result → accepted-result → disclosure chain. Requests are validated, cloned and deeply frozen before the first await. Trusted workspace and native parent resolution complete before a final begin decision; the same decision binds the accepted run, actual scope, parent Session and native identity. Resolvers receive the shared startup signal, and cancellation, deadline, dispose and unload join pending startup and public settlement. Late activations are disposed exactly once.

Only the native instance whose current registered object matches its permission/model attestation can dispatch. The identity check is synchronous with `startActivation` and has no intervening await. Composition uses `permissionMode:never`; unsupported capabilities cannot be promoted through overrides. Static selected-model identity comes only from the actual native configuration, while native-default and unreported model/usage/cost remain null/unknown.

Text-only input, fresh threads, static/default models, exact cancel/dispose and bounded caller deadlines are supported. Per-call model/effort, resume, structured events, image/resource input, usage and cost remain unsupported. Denied/unsupported/unknown requests fail before native side effects. Public errors are fixed and sanitized, and composition disposal attempts both adapter and native cleanup while always removing its service.

## Verification

- Codex adapter/composition tests: **43/43 passed**.
- `npm test --prefix dsh-agent-provider`: **123/123 passed**, including the 80 frozen contract tests; zero failed or skipped.
- `node scripts/acceptance/agent-02a-codex.mjs`: **exit 0**, 38.01 seconds on the final implementation. Real package-local Codex app-server `0.153.4`, native provider and DSH `0.3.0-rc.4`, with an isolated loopback Responses fixture.
- Runtime evidence: exactly 14 accepted case-manifest entries, 14 fresh native IDs and 14 uniquely matched Host start/end pairs; 17 Codex spawn handles all quiescent. Forty-four loopback requests carried only the explicit synthetic bearer. Native-default/static model, fresh threads, isolated concurrent workspaces, permission denial, disclosure revocation, cancellation, deadline, startup failure, provider replacement denial and unload/remount passed.
- A child launched through the same real `ctx.subprocess.spawn` confirmed the final environment had no ambient credential, contained the explicit synthetic key and used temporary homes. Only boolean results crossed the boundary.
- `node .agents/skills/dsh-plugin-dev/scripts/verify.mjs`: **passed** after restoring task-local test dependencies, with zero failed, timed-out, unavailable or skipped checks. Twenty-two optional Harness documentation references were unverified in the detached worktree.
- Independent `pro-max` review found seven P1 and three P2 defects in the initial implementation, including request mutation, missing final authorization, unbound parent, resolver cancellation, model/permission attestation and payload verification. Repairs were regression-tested. Re-review then identified provider replacement and final-environment evidence gaps; the final targeted review reported both closed with no remaining P0/P1/P2.

Fresh online npm staging exceeded its 300-second download timeout once. The successful safety run instead recomputed SHA-512 for the exact recorded package tarballs, installed them into an empty isolated stage and verified lock integrity and realpath containment. No retained temporary staging payload was trusted solely from lock metadata. No real account, paid endpoint, live profile, default Codex home or production route was used.
