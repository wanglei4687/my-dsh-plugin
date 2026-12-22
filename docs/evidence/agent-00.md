# AGENT-00 native Codex and Kimi ACP evidence

**22 December 2026 · task base `829a9f3cc03f7c792844371281bf0645bc46f570` · macOS arm64 · shell Node `v26.5.0`.** This is a disposable native-composition and protocol feasibility result. It does not enable a production provider or change the installed application, a live profile or credentials.

## Decision

**Native composition is sufficient for a narrow one-shot text baseline; the full proposed contract supports a thin `dsh-agent-provider`, with native execution and official adapters retained.** A new process manager, provider registry, transcript or protocol client has no supporting evidence.

Native-only is adequate when a trusted composition preauthorizes a fixed provider, fixed CLI/Codex configuration and workspace, and the caller owns cancellation. The following reproduced gaps require a thin policy/integration layer for the plan's broader requirements:

1. **Authorization:** the native start request has no `scopeTicket`, owner/project authorization revision or agent/model allowlist decision. A live parent using provider `mock-a` successfully ran with mock-b's cwd. The API correctly trusts its in-process caller; that caller does not satisfy the proposed external-agent authorization policy by itself.
2. **Pre-side-effect content validation:** generic ACP dropped an image block. The raw mock returned success for an empty prompt, and real Kimi 2.10.1 issued one loopback model request with no user task, then generic ACP returned `completed`. Unsupported content therefore needs rejection before provider startup or prompt dispatch.
3. **Model and session integration:** Codex supports instance-static model configuration, while generic ACP exposes neither per-call model selection nor resume. Real Kimi supports both `session/set_model` and `session/resume`; those CLI capabilities are not Harness adapter capabilities.
4. **Lifecycle and taxonomy:** cancellation and managed cleanup work. A caller-owned wall-clock timer now disposes the exact activation and the fixture classifies that outcome as `timeout`, while the native result remains `aborted`. Native neutral timeout classification and provider-independent deadline policy are absent. Error details use provider-specific text rather than the plan's stable neutral classes.
5. **Event/result integration:** generic ACP intentionally returns text without structured child events. Kimi emits structured update kinds which are not exposed by the adapter. A pre-remediation permission run also mixed compaction notices into accumulated text; the repaired deterministic two-request run returns exactly `KIMI_PERMISSION_DENIED_RESULT`. That earlier observation is retained as a false-positive risk, not presented as a current permission-case failure.

The SDK projection difference is an integration constraint: the disposable Host observed paired external `subagent/start`/`subagent/end` events, while SDK `subagent.started/finished` remained absent because the RC4 SDK server filters to local children. Existing Host-local Observability can consume the native events; an SDK client cannot rely on those notifications for external runs.

**No-go:** production admission, a replacement execution engine, an unrestricted permission mode, real-account testing and automatic resume/memory/routing behavior. Later work still needs the contracts and authorization gates in the development plan.

## Source, package and runtime identity

| Layer | Observed identity |
| --- | --- |
| Repository task base | `829a9f3cc03f7c792844371281bf0645bc46f570` |
| Harness source | Local read-only `dsh-v0.3.0-rc.4`, revision `22a53e17f6b4c38096bfa655da76c46f2f9887b3` |
| Installed DSH runtime | `/Applications/DeepSeek Harness.app`, CLI/SDK `0.3.0-rc.4` |
| Default app tree | Both `@deepseek-ai/dsh-subagent-codex/package.json` and `@deepseek-ai/dsh-subagent-acp/package.json` returned `MODULE_NOT_FOUND` |
| Temporary Codex provider | `@deepseek-ai/dsh-subagent-codex@0.3.0-rc.4`, integrity `sha512-pRY8IuVNhvzdg8Tav1AkR/pjULUfp5KxkHyJZeHdXUTFQxP/Hp52Tpx/1Lhu/5MhEw+66i7fLzM1nZ6HwpTmMg==` |
| Temporary generic ACP provider | `@deepseek-ai/dsh-subagent-acp@0.3.0-rc.4`, integrity `sha512-AOp3pxZIhJ55v7KPSS0VEEGQ2lFqMjvGnuuwfUkv4hZ/w+AQiUdRJlBxoX+AkQgN48NZexzIfuPWy3ZuNM9ZOQ==` |
| Real Codex payload | `@openai/codex@0.153.4`, integrity `sha512-wbHDmit7S/YvBGVX1DQmk13xtWblZ2cApeJ/pB7xDZ10Cna+DZc5ij7f0F4OxdsXN4FW1oLT48OpogUI1+8Y2w==`; actual package-local `app-server --stdio` process |
| Harness ACP dependency | `@agentclientprotocol/sdk@1.4.0`, integrity `sha512-/eufudw+aFY1LKLolT6yFE6UMmYRl7fMJ/DEONSIyR6wI3slHWITBsANRGqXEY8FRzqUxwh7QEaGiZHcJPVThg==` |
| Installed Kimi CLI | `/opt/homebrew/bin/kimi`, `@moonshot-ai/kimi-code@2.10.1`; its bundled source identifies ACP SDK 1.5.0 |
| Protocol negotiation | Generic ACP and the direct CLI client negotiated protocol version `1`; direct `agentInfo` was `{name: "Kimi Code CLI", version: "2.10.1"}` |

Both provider packages were installed from the public npm registry only below a fresh `mkdtemp` staging directory. npm receives both empty user and global npmrc files through environment and command-line settings, plus temporary HOME and cache directories. Before installation, `npm config list --json` must report those exact sources and the pinned registry and contain zero auth/token/password/username entries. The probes assert all four manifest versions, lockfile integrity values and exact registry tarball URLs. npm failures use fixed bounded summaries without npm output. The app tree was read for resolution checks and installed SDK modules, never edited.

## Reproduction surface

- `agent-00-sdk.mjs` adapts the disposable SDK JSON-RPC flow from `core-api.mjs`: `initialize` → `session/prompt` → tool-result observation or `session/wait` → `shutdown`. A scripted parent LLM invokes the test-only control tool, which calls the real `ctx.subagents.startActivation` with the exact live SDK parent. Its `ProcessSupervisor` is shared with the direct ACP client: detached POSIX process group, bounded stdin-EOF grace, group SIGTERM, group SIGKILL, close confirmation and group-empty observation. Temporary roots are removed only after this cleanup and native managed-range assertions complete.
- `agent-00-host.mjs` mounts the staged official provider modules, records capabilities and native Host lifecycle, and observes every `ctx.subprocess` handle through `waitForExit`. No sibling plugin is loaded.
- `agent-00-fixture.mjs` supplies a keyless raw ACP agent, a Codex-compatible Responses SSE loopback server and a Kimi-compatible OpenAI Chat Completions SSE loopback server. All listen only on `127.0.0.1` with ephemeral ports.
- Every Kimi case has its own temporary `KIMI_CODE_HOME`, `HOME`, workspace, provider config and case-specific fake key. The provider uses `api_key_env` with an explicit synthetic value. Telemetry is disabled in config and environment, inherited credential-shaped variables are scrubbed, and proxy variables are cleared except for loopback `NO_PROXY` handling.
- Successful runs close their SDK and CLI processes, HTTP servers and managed ranges, then remove their temporary trees. Failure paths use the same supervisor and return fixed bounded summaries. Result objects, SDK messages, SDK/CLI stderr and injected top-level errors are checked for `AGENT00_PRIVATE_CANARY`, `/private/agent00`, command and marker canaries. Final stdout contains synthetic evidence only. No default `~/.kimi-code`, real account, live profile or paid endpoint was read or used by the probes.

## Final verification runs

| Command | Exit | Result |
| --- | --- | --- |
| `node scripts/acceptance/agent-00-native.mjs` | `0` | Second-review final run took 127.274 s. All 26 tracked spawn attempts/handles were quiescent; exactly 22 accepted IDs and 22 start/end pairs matched by runId, childId, provider and parent. Assertion injection returned `ERR_ASSERTION` in 485 ms with escalation `none` and clean code-0 exit; SDK-timeout injection returned `AGENT00_SDK_TIMEOUT` in 814 ms with escalation `term` and an empty process group. |
| `node scripts/acceptance/agent-00-kimi.mjs` | `0` | Second-review final run took 81.753 s. Exactly ten accepted IDs matched ten Host start/end pairs. Direct SIGTERM-ignore injection escalated to SIGKILL in 453 ms with an empty process group. The separate group-empty observation fault returned `AGENT00_PROCESS_CLEANUP` after an actual TERM close and preserved its fault directory until outer cleanup. |
| `node --check scripts/acceptance/agent-00-fixture.mjs && node --check scripts/acceptance/agent-00-host.mjs && node --check scripts/acceptance/agent-00-parent.mjs && node --check scripts/acceptance/agent-00-sdk.mjs && node --check scripts/acceptance/agent-00-native.mjs` | `0` | Syntax checks passed during implementation; both complete scripts were subsequently executed successfully. |
| `node --check scripts/acceptance/agent-00-kimi.mjs` | `0` | Syntax check passed before the successful runtime run. |

| `node .agents/skills/dsh-plugin-dev/scripts/verify.mjs docs` | `1` | Initial child-owned run checked 38 documents, 1,177 links, 683 anchors and 21 JSON examples; whitespace checks passed. The sole reported problem was `Evidence is not reachable from the implementation register: docs/evidence/agent-00.md`. The register was lead-owned and outside the child's edit scope. |
| `node .agents/skills/dsh-plugin-dev/scripts/verify.mjs docs` | `0` | Post-remediation child rerun passed 38 documents, 1,179 links, 683 anchors and 21 JSON examples after the lead register link; 22 optional Harness checkout references remained unverified. |
| `node .agents/skills/dsh-plugin-dev/scripts/verify.mjs plan` | `0` | Lead run passed after linking this evidence from the implementation register: 38 documents, 1,179 links, 683 anchors, 21 JSON examples and all plan checks. |
| `node .agents/skills/dsh-plugin-dev/scripts/verify.mjs` | `0` | Lead-run default `api` gate passed 1,018/1,018 repository tests, 23 output schemas, 14 routes, manifest compatibility and all installed SDK probes with zero failed, timed-out, unavailable or skipped checks. |

The detached worktree has no nested Harness checkout, so its 22 optional Harness documentation references remained unverified in the documentation and default API runs. They are documentation-reference limitations, not external runtime exclusions; the focused native probes used the real staged packages and executables described above.

### Intermediate failures retained for interpretation

Repeated invocations used the same two final commands. Earlier native invocations exited `1` while correcting fixture JSON Schema, tool-result parsing, spawn wrapper binding, macOS `/private/var` canonicalization, marker selection and lifecycle assertions. One held-run invocation deadlocked because `session/wait` waited for the external activation; it was stopped after the foreground timeout, and the control path was corrected to wait for the specific tool result. Earlier Kimi invocations exited `1` for per-key fixture sequencing, accumulated partial-text expectations and the initial incorrect assumption that an image-only request would produce no model call. These were fixture/probe corrections, not passing product evidence.

Two product observations were intentionally not rewritten to match source-test expectations:

- The local Codex 503 Responses case ended safely as `stage:turn/category:product-error` in this probe. It did not expose `service`, the private canary or the synthetic private path.
- The nonexistent ACP command produced `stage:initialize/category:transport` after one spawn attempt, rather than a synchronous `process-start` rejection. Cleanup was quiescent.

Post-review repair also retained new intermediate failures. Two repaired native runs were stopped when the deadline remained armed but did not settle: the manager had detached the startup signal after acceptance. The timer was corrected to dispose the exact accepted activation. One repaired Kimi run exited `1` because an image-only request carried a user-role system reminder; the assertion now removes that envelope and requires zero actual user-task text. These failures are not counted as product passes.

### Review finding remediation

| Finding | Repaired behavior and post-repair evidence |
| --- | --- |
| P1-1 npm credential isolation | Empty user/global npmrc, temporary HOME/cache, exact config-source checks, zero auth entries and hard package identity assertions passed in both final probes. |
| P1-2 supervised failure cleanup | Shared EOF→TERM→KILL supervisor with bounded close/group-empty proof. Assertion, SDK timeout and direct-CLI SIGTERM-ignore injections completed in 545, 797 and 369 ms respectively. |
| P1-3 startup cancellation | Initialize and session/new both observed ready first, observed the abort-classified rejection after the requested abort, awaited pending start in every branch and returned quiescent exact-range cleanup. Reason propagation is explicitly unobservable in the native adapter. |
| P1-4 permission and image assertions | Codex and Kimi each made exactly two permission requests; the second contained a denial tool result, final answers were exact and cwd marker files were absent. Kimi image returned `completed`, made one request with no user task after removing the system-reminder envelope, and returned exactly `KIMI_ANSWER:KIMI_UNKNOWN`. |
| P2-5 metadata, deadline and dispose | Resume/structured-event limitations are explicitly source-derived at RC4 revision. Deadline uses a real 500 ms timer and exact-activation disposal. Post-completion dispose is actually called twice. |
| P2-6 identity pairing | Lifecycle events reject duplicate runIds, mismatching child/provider/parent and reused child IDs. Every accepted external activation rejects a continuation message ID. Cross-home resume remains exactly `-32602` with zero provider calls. |
| P2-7 sanitized diagnostics | SDK/npm/direct-client top-level failures use bounded fixed summaries. Unified canary checks cover results, messages, stderr and injected top-level errors. |
| P2-8 package identity | Version, integrity and resolved URL are mandatory equality assertions against the recorded RC4/Codex/ACP identities; no null fallback remains. |

### Second review remediation

| Finding | Repaired behavior and post-repair evidence |
| --- | --- |
| P1 cleanup failure must preserve roots | `cleanupTemporaryRoot` requires close and group-empty proofs from the main run and every fault-injected run, plus native managed-range quiescence, fixture closure and every direct client cleanup. It removes only when all proofs pass; failures produce fixed proof-field diagnostics and a safe top-level exit. Direct group-observation and combined main-success/fault-group-failure cases both proved the product path preserves the directory. After those assertions, the successful main-root gate performed outer cleanup. |
| P2-1 abort semantics and late acceptance | Startup observation has an independent 15 s bound. Rejection after the requested abort is classified `aborted-after-request`; reason propagation is explicitly `unobservable`. Late acceptance is identity-checked and disposed, and late disposal promises are joined at Host teardown. |
| P2-2 exact fault outcomes | Assertion injection requires escalation `none` and `{code:0,signal:null}`; timeout injection requires escalation `term`, the same clean outcome and group-empty proof. |
| P2-3 exact cross-home denial | The direct protocol probe asserts `denied.error.code === -32602` and zero additional provider requests. |
| P2-4 complete identity reconciliation | Host supplies every accepted childId. The lifecycle helper requires the explicit total and exact set equality: native 22 and Kimi 10. |
| P2-5 safe version and final errors | All three `--version` calls use `checkedVersion`, exposing only allowlisted code, numeric/null exit status and stderr byte count. Both final exception outlets run canary checks before fixed diagnostics; optional progress stacks are bounded to 2,000 characters and emitted only after the same check. |
| P2-6 exact lock keys | npm runs with cwd at staging and no `--prefix`; identity lookup reads only `lock.packages["node_modules/<name>"]`. Absolute-path and nested-copy suffix matching is removed. |

Second-review intermediate failures remain visible: the first cleanup-gate runs correctly exited `1` and retained roots when proof was absent. Removing npm `--prefix` was necessary because the old command generated absolute lock keys. A fixture-local `rm` import was briefly removed with the root cleanup and caused a ReferenceError after cwd-B; restoring that import fixed hold release without weakening root gating. The direct cleanup fault initially assumed code 0 within 20 ms but observed a legitimate TERM close; the assertion now accepts the observed close and does not require a specific graceful outcome.

### Final review remediation

The final review identified a mixed-run cleanup gap: the main SDK proof could mask an assertion/timeout fault run whose own process group was not empty. The native probe now records every fault run's cleanup before any assertion and passes all supervisor proofs to the outer root gate. A focused combined-proof case keeps the main successful proof, adds a fault-run `groupEmpty:false` proof and verifies root preservation. `directClientsClosed` is also fail-closed: only `true` or the explicit native `not-applicable` marker qualifies, with a missing-proof preservation regression.

Lead reruns of `node scripts/acceptance/agent-00-native.mjs` and `node scripts/acceptance/agent-00-kimi.mjs` both exited zero after these corrections. Native retained its exact 22 lifecycle pairs and passed assertion, timeout, combined-supervisor-failure and missing-direct-proof cases; Kimi retained its exact ten pairs and passed SIGKILL escalation, direct cleanup-failure and exact cross-home denial cases. Final roots were removed only after all non-fault proofs passed. The intentionally preserved fault subdirectories were then covered by the successful outer-root gate. The final independent targeted re-review found both corrections closed with no related remaining P0/P1. The subsequent default `api` rerun also passed with zero failures, timeouts or skips.

## Acceptance matrix

| Area | Actual observation | Assessment |
| --- | --- | --- |
| Registration and discovery | Codex and ACP registered with all four native start capabilities false and `inheritsParentContext:false`. Duplicate registration returned `DUPLICATE_PROVIDER`; unknown provider returned `NO_PROVIDER`; both had zero spawn delta. Unload removed discovery, a start then returned `NO_PROVIDER` with zero spawn delta, and remount restored the provider. | Native registry works. Owner allowlists and discovery-without-authority remain thin-layer responsibilities. |
| Submission and final result | Mock returned `MOCK_FINAL_ANSWER`; real Codex returned each selected loopback answer with `completed`; real Kimi success/static runs returned their selected markers. Permission runs ended with exact `CODEX_PERMISSION_DENIED_FINAL` and `KIMI_PERMISSION_DENIED_RESULT`. Every activation ID was fresh and had no continuation message ID. | Basic one-shot and repaired permission result paths pass. The pre-repair compaction-noise observation is retained above. |
| Structured/native events | A thought canary did not enter SDK messages. Host external start/end pairs were observed. Direct Kimi emitted `available_commands_update`, `session_info_update`, `agent_message_chunk`, `usage_update` and `config_option_update`. Generic ACP exposes only collected message text, and the SDK emitted no external lifecycle notifications. | Structured event coverage is unsupported/partial, not silently claimed complete. |
| Static/default/explicit model | Codex omitted a provider override and used `fixture-native-default-model`; a second instance sent `fixture-static-model`. Kimi temporary-home defaults selected `wire-model-a` and `wire-model-b`. Native `agentOptions` requests failed `UNSUPPORTED_CAPABILITY` before spawn. Direct Kimi `session/set_model` changed the next request from wire model A to B and rejected an unknown alias. | Static configuration works. Per-call Harness model selection is unsupported; CLI set-model works only in the direct protocol layer. |
| Working-directory isolation | Two held concurrent mock runs reported their own process cwd and ACP session cwd. Two real Kimi concurrent runs used distinct homes, keys, process cwds and loopback answers. A separate trusted-caller run assigned provider A to workspace B and succeeded. | Execution cwd propagation works. Owner/path authorization is absent and must precede dispatch in the proposed plugin. |
| Cancellation, timeout and cleanup | ACP cancellation during initialize and session/new observed the phase and an abort-classified rejection; reason propagation is unobservable. Bounded pending observation, late-acceptance disposal and quiescent rollback passed. Prompt cancellation settled `aborted`; a cancel-ignoring agent required SIGTERM and its descendant was absent. Post-completion dispose was called twice. Real 500 ms caller timers disposed Codex, mock and Kimi activations; native results remained `aborted` while caller classification was `timeout`. Supervisor assertion/timeout/SIGTERM-ignore faults all ended with empty process groups. | Native cancellation/managed-range ownership is reusable. Native neutral timeout and forced provider-teardown failures remain open. |
| Permission denial | Mock `permission:reject` returned the fixed denied decision. Codex and Kimi each had exactly two requests: initial tool call, then a denial tool result followed by the exact expected final answer. Neither assigned workspace gained the marker file. | Actual rejection, complete request sequence and final result pass in all three paths. |
| Unsupported handling | Agent options, output schema and depth cap returned `UNSUPPORTED_CAPABILITY` with zero spawn delta. Codex rejected an image before spawn. Generic ACP dropped the image and completed an empty mock prompt; real Kimi made one request, had zero user-task text after the system-reminder envelope and returned exactly `KIMI_ANSWER:KIMI_UNKNOWN` with `completed`. | Generic ACP content admission fails the plan's deny-before-side-effects requirement; this is an explicit negative result. |
| Error classification | ACP covered `remote-limit`, `refusal`, `max-tokens`, early exit `process-exit` with partial output, malformed-session `protocol`, cancellation and missing-command `transport`. Codex covered safe `product-error`, cancellation and permission failure. Diagnostics omitted the private canary, command and private path canaries. | Provider-specific evidence is useful but is not the complete neutral taxonomy. |
| Fresh sessions and resume | Codex's second request omitted the first task and answer. Two generic-Kimi runs in one case home used fresh activation IDs; the second request omitted the first task and answer. Direct Kimi resume produced zero history-replay message chunks, then retained earlier history and selected model B. A different temporary home resuming that ID returned JSON-RPC `-32602` with zero provider requests. | Fresh isolation passes. Harness resume remains unsupported; direct CLI resume works. Stale/deleted references and scope-revision binding were not exercised. |
| Usage, cost and unknown metadata | Native result carries output/stop reason and optional diagnostic, without external selected-model, usage or cost evidence. The fixture reports those fields as unknown rather than zero or inferred. Direct CLI `usage_update` does not change generic adapter coverage. | Unknown metadata is preserved; usage/cost accounting remains unimplemented. |
| Load/unload and rollback | Provider packages loaded without Model Routing, Observability, Context, Memory or Compute Engine. Unload/remount and SDK shutdown passed, final managed ranges were quiescent and all supervisor/direct-client proofs passed before removal. Final native root `dsh-agent00-native-KCV8ZI` and Kimi root `dsh-agent00-kimi-HY2LBG` were verified absent after outer cleanup. | Native composition rollback and fail-closed root retention work for the exercised paths. |

## Kimi CLI protocol evidence, separate from Harness

The direct raw ACP client used only the same temporary protocol home and loopback provider. Kimi advertised `loadSession:true`, image and embedded-context prompts, session list/resume/close/delete/fork/additional-directories, HTTP/SSE MCP and logout. `session/new` returned model config options for fixture aliases A and B.

- `session/set_model` with `{sessionId, modelId:"fixture/model-b"}` returned `{}`. The next loopback request used `wire-model-b` and retained the existing conversation. `fixture/not-allowed` returned an error.
- After process closure and a fresh `kimi acp`, `session/resume` returned config options without replaying user/agent message chunks. A follow-up request contained both earlier tasks and the follow-up and still used model B.
- A fresh cross-home client received invalid-params `-32602` for that session ID. No model request occurred.
- These observations establish exact CLI 2.10.1 behavior. Generic ACP still advertises no explicit-model, resume or structured-event operation.

The protocol description was cross-checked against [Kimi Code ACP documentation](https://www.kimi.com/code/docs/en/kimi-code-cli/reference/kimi-acp.html), and the temporary provider configuration followed [Providers and models](https://www.kimi.com/code/docs/en/kimi-code-cli/configuration/providers.html). Runtime results above come from the local executable, not the documentation.

## Unverified items and retained temporary roots

- No real provider quality, real account, paid endpoint, live Desktop, production Host API or GUI result is claimed.
- Forced native-provider teardown failure, provider managed-range SIGKILL escalation, Windows process-group behavior, detached/reparented descendants, cancel after every possible protocol race, stale/deleted resume references, replay byte limits and authorization revocation remain unverified. Supervisor-level SIGKILL was verified only with the direct ACP fixture.
- Codex explicit per-call model and resume have no native adapter operation. Generic ACP image support is explicitly rejected as a capability claim even though its current implementation drops the block and continues.
- Structured event filtering/mapping, bounded event sequences, parent/child attempt correlation, usage deduplication, currencies and cost remain later acceptance work.
- The retained native roots are `$TMPDIR/dsh-agent00-native-{oRzZpR,3HFXyJ,WZJ3MO,5SC7FL,fjy1y4,l5dyrE,qUXdl8,9MLLay,2jv1Vp,LJF16A}` (one directory per suffix). They belong to stopped runs or cleanup-proof failures and were deliberately not deleted. The original `LJF16A` removal command was host-denied. The fault subdirectories `dsh-agent00-native-KCV8ZI/native-cleanup-fault` and `dsh-agent00-kimi-HY2LBG/direct-cleanup-fault` survived their product-path assertions and were subsequently removed only through their successful outer main-root gates. No AGENT-00 fixture or Kimi ACP process remained after the final runs.
