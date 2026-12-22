# AGENT-COMPOSE shared Agent Provider Loader evidence

**23 December 2026 · base `4f7b2daca9d14a6df37cf89385383d82ff20bbee` · macOS arm64 · Node `v26.5.0`.** The final probe passed against the installed DSH SDK/Host runtime `0.3.0-rc.4`. It used synthetic models and credentials, disposable profiles, homes and workspaces, loopback HTTP servers, and public npm staging only.

## Runtime path and package identity

The real Loader mounts [`agent-compose-host.mjs`](../../scripts/acceptance/agent-compose-host.mjs), [`agent-compose-parent.mjs`](../../scripts/acceptance/agent-compose-parent.mjs), and the two official `@deepseek-ai/dsh-tool-subagent` entries. The test host mounts an exact staged copy of `@local/dsh-agent-provider` through `ctx.plugin()` in the Loader-owned Cordis context. It calls the root `apply()` with trusted resolvers in the Host-local third argument and does not supply `nativeModules`. The root's default dynamic imports therefore resolve the official bare specifiers from the staged `node_modules` siblings.

| Component | Observed version |
| --- | --- |
| `@deepseek-ai/dsh-subagent-codex` | `0.3.0-rc.4` |
| `@openai/codex` | `0.153.4`; actual package-local `app-server --stdio` processes |
| `@deepseek-ai/dsh-subagent-acp` | `0.3.0-rc.4` |
| `@agentclientprotocol/sdk` | `1.4.0` |
| Actual Kimi executable | `/opt/homebrew/bin/kimi`, `2.10.1`, launched as `kimi acp` |

The shared `stageNativePackages()` fixture created an empty stage, empty user/global npmrc files, isolated npm HOME/cache, the pinned public registry and zero auth entries. Manifest versions, lock integrity and exact registry tarball URLs passed for all four packages. Online npm staging succeeded; no offline fallback was needed. The Codex process executable matched the staged wrapper by realpath.

`HOME`, `KIMI_CODE_HOME`, `CODEX_HOME`, `DSH_HOME`, npm homes/caches and every parent worktree were below the run's `mkdtemp` root. Parent model calls used the scripted in-process adapter. Child model traffic used only `127.0.0.1` Responses and Chat Completions fixtures with explicit synthetic bearer values. Proxy variables were cleared and telemetry was disabled. This probe inspected the providers' explicit spawn overlays, before the Host merged them with its scrubbed parent environment: neither overlay contained the ambient token, and SDK messages contained neither ambient marker. Loopback requests carried only the selected synthetic authorization. [AGENT-02A](agent-02a.md) separately observed the final Codex child environment; this composition probe does not claim a new final-environment readback for either runtime.

## Final reproduction

```sh
node scripts/acceptance/agent-compose.mjs
```

**Exit 0; 18.031 s shell wall time, 17,858 ms probe elapsed time.** The report contained 530 SDK messages, three Codex Responses requests, three Kimi Chat Completions requests, four accepted native runs and four matched Host lifecycle pairs. The successful run root was `dsh-agent-compose-rarOXj`; it was removed after all cleanup proofs passed.

`node --check` passed for all four new probe modules. The scoped whitespace/final-newline check passed. `node .agents/skills/dsh-plugin-dev/scripts/verify.mjs docs` checked 41 documents, 1,088 links, 614 anchors and 20 JSON examples, but exited 1 solely because this new evidence is not reachable from the implementation register. The task's file allowlist excludes that register. Twenty-two optional Harness checkout references remained unverified in the detached worktree.

### Results

- **Default disabled:** both root descriptors reported `enabled:false`; `codex-native` and `kimi-acp-native` were absent, both Host tools were absent, and process/lifecycle counts were zero. Enabling the same root composition registered two real providers, `subagent_codex` and `subagent_kimi`, and two validated discovery results without spawning a process. Both native schemas exposed only `description`, `name` and `prompt`; discovery reported explicit model and resume as unsupported.
- **Real coding and plan/review execution:** the Kimi plan/review request remained held at loopback while the Codex coding call started, proving overlapping native work. They used distinct parent Sessions and disposable worktrees. The Codex tool returned `started subagent compose-codex`; Kimi returned `started subagent compose-kimi`. Those activation results contained no final answer. Separate later `subagent-settled` user messages carried `CODEX_ANSWER_FIRST` and the Kimi workspace/plan result, with completion sequence numbers greater than their acknowledgement sequence numbers.
- **Context and response isolation:** each child request contained its own task and omitted the other task and answer markers. The Kimi result contained its own canonical workspace and omitted the Codex workspace. Completion notices stayed in their respective parent Sessions. Fresh child IDs and parent/run identity were checked against the Host lifecycle records.
- **Identity and lifecycle:** exactly four fresh child IDs had four unique `subagent/start`/`subagent/end` pairs, matched by run ID, child ID, provider and parent Session. Every run ended `completed`. Each completion notice's `senderSessionId` matched its corresponding native start child ID. As previously documented for RC4, SDK `subagent.started/finished` notifications remained absent for external runs; the Host events and parent Session notices are the observed evidence.
- **Permission behavior:** real Codex `never` and Kimi `reject` runs each made exactly two loopback requests. The second request carried the denied tool result, followed by the expected final text. Neither `approval-side-effect` nor `kimi-permission-side-effect` was created.
- **Unsupported per-call selection:** `model` and `reasoning_effort` were separately supplied to both native tools. All four calls returned Host `SubagentError` code `MODEL_SELECTION_DISABLED`. Collectively they added zero processes, zero lifecycle events, zero provider requests and zero completion notices.
- **Unload:** root disposal removed both providers, both native tools and the `agentProviders`/`agentExecution` services. Subsequent calls to both former tool names were rejected without new processes or provider requests.
- **Cleanup:** all four tracked native process handles were exit-observed and quiescent. SDK shutdown exited `{code:0,signal:null}` with an empty process group and no escalation. Both loopback fixtures closed before root removal. A process check found no probe residue; the nine retained directories from failed probe-development iterations were then explicitly removed, and successful roots were independently absent.

## Cancellation and timeout coverage

This composition probe does not repeat native cancel/deadline cases. [AGENT-02A](agent-02a.md) already covers real Codex held-turn cancellation, trusted wall-clock timeout and quiescent cleanup through the unchanged adapter and official provider. [AGENT-02B](agent-02b.md) covers the corresponding real Kimi ACP cancellation and timeout paths. The present probe adds the previously missing root composition, default bare-specifier loading and Host-owned native tool execution path.

## Probe development corrections and remaining limits

Early probe iterations failed on operation selection and SDK error-field projection. The parent adapter now locates the prefixed operation even when Host runtime-context user messages follow it. Tool errors are read from `data.message.isError`; the observed `MODEL_SELECTION_DISABLED` results confirmed rejection before activation. One hung development invocation was stopped, and failure roots were retained until the final process check and explicit cleanup. These were probe corrections; no production defect was observed in the final matrix.

The probe verifies the installed SDK Host runtime, not a running Desktop profile or GUI. It does not exercise neutral `agentExecution.start()` results, real accounts, paid endpoints, provider quality, Windows process behavior or forced teardown failures. Native cancel/timeout acceptance remains in the linked adapter evidence rather than being claimed as a new Host-tool cancellation result.
