# AGENT-02C ordinary-static native Host acceptance

**23 December 2026 · probe authored at base `d7e29db2c35bab9421ad237ab3f0c2c15707a8d4` · integrated result pending Phase 3.** This evidence currently covers probe authorship and syntax only. It does not claim source acceptance, isolated-package acceptance, installed-Host acceptance, real-account acceptance, or production acceptance.

## Phase 2 authoring result

The probe comprises [`agent-native.mjs`](../../scripts/acceptance/agent-native.mjs), its independent [`agent-native-control.mjs`](../../scripts/acceptance/agent-native-control.mjs), and the exact-output [`agent-native-fixture.mjs`](../../scripts/acceptance/agent-native-fixture.mjs). It reuses the installed SDK runner, scripted parent adapter, Responses fixture, lifecycle assertions, and bounded process cleanup from the existing Agent acceptance helpers.

`node --check` passed **3/3** new modules. No full probe, npm pack/install, SDK runtime, provider process, or loopback request was executed in Phase 2. No temporary runtime root was created by these syntax checks.

The final control plugin calls `rootPlugin.apply(childCtx, structuredClone(rootConfig))` with exactly two arguments. It supplies neither a trusted third argument nor `nativeModules`, trusted neutral resolvers, a custom Loader, or manually staged native packages. The ordinary packed plugin is installed into a disposable npm project, and the control loads that installed root with its normal dependency tree. Test parent, control, Routing, and official Host tool entries are mounted through the installed DSH SDK profile's normal patch mechanism.

## Pending Phase 3 command

Run from the integrated Core + Packaging checkout:

```sh
node scripts/acceptance/agent-native.mjs
```

**Status: pending lead execution in Phase 3.** Replace this section with the integrated commit and dirty-tree identity, command exit and wall time, Node/DSH/Kimi versions, actual assertion/request/process/lifecycle counts, and cleanup result. Preserve the source, isolated-package, and installed-Host observations below as separate scopes.

## Source and fixture design

The static Agent entries use `execution: 'host'`; both shipped-style entries begin disabled. The enabled fixture retains Codex `permissionMode: 'never'`, Kimi ACP `permission: 'reject'` through the existing provider composition, and explicit matching `HOME`, `KIMI_CODE_HOME`, and `homeAuthorization` values. Codex and Kimi static models match their disposable CLI configuration and Routing declarations.

The enabled discovery assertions freeze:

- legacy `execution: 'requires-adapter-authorization'` plus `executionMode: 'host'` and `fallback: 'none'`;
- text input supported, image/resource input unsupported, and `submit`/`finalResult` supported;
- `explicitModel`, `resume`, `structuredEvents`, `usage`, and `cost` unsupported;
- `host-owned-execution` and `neutral-service-unsupported` limitations;
- native tool parameters exactly `description`, `name`, and `prompt`, with no model or effort parameter.

Each primary run performs `list_available_agents` → strict `select_subagent_model` → the returned Host tool. Selection must return a null LLM `route` and the exact expected `agentRoute` (`agentId`, `providerId`, `provider`, `toolName`, `runtime`, and declared static/default model identity). The tool description starts with the selector's exact `descriptionPrefix`. Denied model/effort selections must return no Agent route, no native route, and no recommendation fallback.

The Host activation result must exactly equal `started subagent <name>` and contain no final answer. The later same-parent `subagent-settled` notice must have a greater sequence number, `stopReason: 'completed'`, a structural `Its closing message:` block, and exactly one closing text block equal to the fixture's complete expected text. This avoids substring-only final-text acceptance.

All credentials and model traffic are synthetic and loopback-only. SDK profiles, npm homes/caches, CLI homes, workspaces, Routing storage, and release tarballs live under one disposable run root. The probe does not access Memory, a live profile, Desktop processes, a real account, or a paid endpoint.

## Isolated-package observations — pending Phase 3

The probe uses `npm pack` followed by an ordinary isolated `npm install` of the resulting tarball with empty user/global npmrc files, isolated npm HOME/cache, the public registry, no auth entries, and install scripts disabled. It does not copy individual native packages into a stage.

Expected standard dependency-tree identities to verify and record after execution:

| Package | Expected version | Phase 3 observed version / lock integrity |
| --- | --- | --- |
| `@deepseek-ai/dsh-subagent-codex` | `0.3.0-rc.4` | pending |
| `@deepseek-ai/dsh-subagent-acp` | `0.3.0-rc.4` | pending |
| `@openai/codex` | `0.153.4` | pending |
| `@agentclientprotocol/sdk` | `1.4.0` | pending |

Both native package directories are initially renamed within the disposable installation while the default-disabled root starts. This proves the disabled path does not require them. Two failed enable attempts then cover missing Codex and missing ACP; the ACP case follows successful Codex loading to test rollback of a partial mount. Each failure must leave zero native providers, zero native tools, zero Agent Provider/Execution services, zero processes, zero lifecycle events, and zero model requests. The packages are restored before the successful enable and again during final cleanup if a failure interrupts the matrix.

## Installed-Host acceptance matrix — pending Phase 3

| Case | Required observation | Phase 3 result |
| --- | --- | --- |
| Default disabled | Two disabled Host descriptors; no providers/tools/processes/lifecycle; succeeds with both native packages absent | pending |
| Missing packages | Two bounded failures with no partial provider/tool/service registration or model traffic | pending |
| Enabled discovery | Two real native providers/tools, frozen Host descriptors and limitations, zero pre-call processes | pending |
| Denied Routing | Four strict model/effort denials, no fallback, process/lifecycle/request deltas zero | pending |
| Separate Codex | Caller disposable workspace and parent Session; exact `CODEX_ANSWER_SECOND` after acknowledgement | pending |
| Separate Kimi | Caller disposable workspace and parent Session; exact `KIMI_ANSWER:KIMI_NATIVE_SINGLE` after acknowledgement | pending |
| Concurrent Codex + Kimi | Kimi response held without partial text while Codex request arrives; distinct parents/workspaces; exact independent closing texts | pending |
| Codex permission | `never`; two Responses requests; denied tool output; no side-effect marker; exact denied final text | pending |
| Kimi permission | `reject`; two Chat requests; denied tool result; no side-effect marker; exact denied final text | pending |
| Unsupported tool fields | Four model/effort calls rejected with `MODEL_SELECTION_DISABLED`; no process/lifecycle/request/completion delta | pending |
| Neutral Host-mode calls | Codex/Kimi neutral `start` and `control` both unsupported; no fallback or activity | pending |
| Unload | Providers, native tools, and both services absent; subsequent calls rejected without requests | pending |
| Native lifecycle | Six fresh child IDs and matched start/end pairs; three runs per provider; parent and sender Session identities match | pending |
| Process cleanup | Six actual native process ranges exit-observed and quiescent; expected executables, arguments, workspaces, and isolated environment overlays | pending |
| SDK/fixture/root cleanup | SDK exit `{code:0,signal:null}`, empty process group, no escalation, both fixtures closed, temporary root removed after proof | pending |

The successful matrix is designed to produce **6 accepted native runs, 6 exact closing texts, 6 parent/workspace bindings, 4 Codex Responses requests, and 4 Kimi Chat requests**. These are expected assertion targets, not observed Phase 2 counts. Any denied or missing-package path that changes these totals must fail the probe.

## Remaining acceptance and limits

Full integrated execution and all runtime/package counts remain Phase 3. Source, isolated-package, and installed-Host acceptance cannot be inferred from the three syntax passes. Cancellation and deadline behavior remain covered by the existing AGENT-02A/AGENT-02B runtime evidence rather than this composition probe. Real endpoint/account smoke remains separately gated under AGENT-02D; no provider quality, production configuration, live Desktop, or real-account claim is made here.
