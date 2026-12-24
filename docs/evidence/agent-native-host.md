# AGENT-02C ordinary-static native Host acceptance

**24 December 2026 · base `d7e29db2c35bab9421ad237ab3f0c2c15707a8d4` · integrated lead `8abcf1b` plus reviewed probe/gate corrections · macOS arm64 · Node `v26.5.0`.** The disposable Host probe passed at source, ordinary isolated-package and installed DSH SDK/Host `0.3.0-rc.4` scope. It used synthetic models and credentials, disposable profiles, homes, workspaces, npm configuration and loopback HTTP servers. No real account, paid endpoint, live profile, Desktop process or production route was used.

## Phase 2 authoring result

The probe comprises [`agent-native.mjs`](../../scripts/acceptance/agent-native.mjs), its independent [`agent-native-control.mjs`](../../scripts/acceptance/agent-native-control.mjs), and the exact-output [`agent-native-fixture.mjs`](../../scripts/acceptance/agent-native-fixture.mjs). It reuses the installed SDK runner, scripted parent adapter, Responses fixture, lifecycle assertions and bounded process cleanup from the existing Agent acceptance helpers.

`node --check` passed **3/3** new modules during Phase 2. No full probe, npm installation, SDK runtime, provider process or loopback request was executed in that phase. The control plugin calls `rootPlugin.apply(childCtx, structuredClone(rootConfig))` with exactly two arguments and returns no Cordis effect value. It supplies neither a trusted third argument nor `nativeModules`, trusted neutral resolvers, a custom Loader or manually staged native packages. Test parent, control, Routing and official Host tool entries use the installed DSH SDK profile's normal patch mechanism.

## Integrated Phase 3 result

```sh
node scripts/acceptance/agent-native.mjs
```

**Exit 0; 24.326 s shell wall time, 24,146 ms probe elapsed time.** The successful run root was `dsh-agent-native-bSKik4`; it was removed after all cleanup proofs passed. Runtime identities were Node `v26.5.0`, DSH `0.3.0-rc.4` and Kimi CLI `2.10.2`. The final report contained 1,123 main-SDK messages and zero external `subagent.started`/`subagent.finished` SDK notifications; Host lifecycle events and same-parent Session notices are the execution evidence.

Source verification passed **217/217** Agent Provider tests and **324/324** Routing tests. `node scripts/release-matrix.mjs agent-provider` separately passed **217/217** isolated tests and validated **15** packed files, including `adapters/host.js`. These source and isolation results are distinct from the real runtime observations below.

## Ordinary static composition and discovery

The static Agent entries use `execution: 'host'`; both shipped-style entries begin disabled. The enabled fixture retains Codex `permissionMode: 'never'`, Kimi ACP `permission: 'reject'`, and explicit matching `HOME`, `KIMI_CODE_HOME` and `homeAuthorization` values. Codex and Kimi static models match their disposable CLI configuration and Routing declarations.

The default-disabled runtime loaded with both official package directories absent and reported two disabled Host descriptors, zero native providers, zero native tools, zero processes, zero lifecycle events and zero model requests. Restoring packages before its first enable produced two real native providers, `subagent_codex` and `subagent_kimi`, two Agent Provider services and two validated discovery results, still with zero processes. Both tool schemas contained exactly `description`, `name` and `prompt`, with no model or effort fields.

Discovery reported legacy `execution: 'requires-adapter-authorization'`, `executionMode: 'host'` and `fallback: 'none'`; text input and `submit`/`finalResult` were supported, while `explicitModel`, `resume`, `structuredEvents`, `usage` and `cost` were unsupported. Limitations included `host-owned-execution` and `neutral-service-unsupported`. Static/default model identity remained selection metadata, not an observed external model response field.

## Isolated-package observations

The probe used `npm pack` followed by an ordinary isolated `npm install` of the resulting tarball with empty user/global npmrc files, isolated npm HOME/cache, the public registry, zero auth entries and install scripts disabled. It did not copy individual native packages into a stage. The standard dependency tree and lock entries supplied these exact identities, with integrity and registry tarball URL assertions:

| Package | Observed version |
| --- | --- |
| `@deepseek-ai/dsh-subagent-codex` | `0.3.0-rc.4` |
| `@deepseek-ai/dsh-subagent-acp` | `0.3.0-rc.4` |
| `@openai/codex` | `0.153.4` |
| `@agentclientprotocol/sdk` | `1.4.0` |

Both native package directories were initially renamed within the disposable installation while the default-disabled root started. They were restored before the main runtime's first enable, so no failed ESM resolution preceded successful Host execution. Missing Codex and missing ACP then ran in two separate fresh disposable SDK runtimes, giving each negative case independent module-resolution state. The ACP case followed successful Codex loading within its own runtime to test rollback of a partial mount. Both failures left zero providers, tools, services, processes, lifecycle events and model requests; both SDK runtimes shut down cleanly. Packages were restored around every case and during final cleanup.

## Installed-Host acceptance results

Each primary run performed `list_available_agents` → strict `select_subagent_model` → the returned Host tool. Selection returned a null LLM `route` and the exact expected `agentRoute`, including provider/tool identity and declared static/default model. The tool description began with the selector's exact `descriptionPrefix`.

| Case | Observed result |
| --- | --- |
| Separate Codex | Exact activation acknowledgement, then exact `CODEX_ANSWER_SECOND` in the same parent Session and caller workspace. |
| Separate Kimi | Exact activation acknowledgement, then exact `KIMI_ANSWER:KIMI_NATIVE_SINGLE` in the same parent Session and caller workspace. |
| Concurrent Codex + Kimi | Kimi remained held without partial text while Codex started; distinct parents/workspaces, two exact independent closing texts and zero cross-task markers. |
| Codex permission | `never`; two Responses requests, denied tool output, no side-effect marker and exact denied final text. |
| Kimi permission | `reject`; two Chat requests, denied tool result, no side-effect marker and exact denied final text. |
| Denied Routing selections | Four strict model/effort denials returned no native/Agent route or recommendation fallback; process, lifecycle and provider-request deltas were zero. |
| Unsupported tool fields | Four model/effort calls rejected with `MODEL_SELECTION_DISABLED`; no process, lifecycle, request or completion activity. |
| Host-mode neutral calls | Codex and Kimi `agentExecution.start`/`control` all reported `unsupported`; no fallback, process, lifecycle or provider request. |
| Unload | Both providers, native tools and services disappeared; both later tool calls were rejected without new requests. |
| Native lifecycle | Six fresh child IDs had six matched start/end pairs, three per provider; parent and sender Session identities matched. |
| Process cleanup | Six actual native process ranges were exit-observed and quiescent, with expected executables, arguments, workspaces and isolated environment overlays. |
| SDK/fixture/root cleanup | Main SDK exited `{code:0,signal:null}` with an empty process group and no escalation; both fixtures closed and the temporary root was removed. |

Every successful tool result exactly equalled `started subagent <name>` and contained no final answer. Each later same-parent `subagent-settled` notice had a greater sequence number, `stopReason: 'completed'`, a structural `Its closing message:` block and exactly one closing text block equal to the fixture's complete expected text. The matrix observed **6 accepted runs, 6 exact closing texts, 6 parent/workspace bindings, 4 Codex Responses requests and 4 Kimi Chat requests**. Concurrent runs did not observe each other's task or answer markers.

## Probe corrections and verified recovery

Three probe-only failures were diagnosed and corrected with owner confirmation; none required a production change:

1. The copied Kimi CLI assertion expected historical `2.10.1` while the installed executable reported `2.10.2`. The fixture now records and requires the observed current `2.10.2`.
2. The control wrapper initially returned the composition object from Cordis `apply`, producing `TypeError: Invalid effect` and no control tool. It now awaits the same two-argument root apply without returning its value.
3. Two missing-package attempts initially shared the successful runtime. Node reused the first failed Codex resolution, so the later cases never exercised their intended imports. The negative cases now use separate SDK runtimes; direct fresh-runtime enable and the complete corrected matrix passed.

Failed disposable roots were retained for diagnosis, verified process-free and removed. The final successful root was removed by the bounded cleanup helper.

## Remaining acceptance and limits

Cancellation and deadline behavior remain covered by the existing AGENT-02A/AGENT-02B runtime evidence rather than this composition probe. Codex and Kimi remain one-shot text/final-completion paths with no per-call model or effort, follow-up/resume, structured events, usage or cost. Real endpoint/account smoke remains separately gated under AGENT-02D; no provider quality, production configuration, live Desktop or real-account claim is made here.
