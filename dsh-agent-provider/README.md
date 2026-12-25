# DSH Agent Provider

Compose package-local Codex and Kimi Code providers as Host-native DSH subagents. The package owns static configuration and advisory discovery; DSH owns delegation tools, parent Sessions, caller workspaces, managed activations, external processes and final result delivery.

The shipped configuration declares Codex with `enabled: true` and Kimi Code with `enabled: false`. Disabled entries resolve no native module, mount no provider and start no process, account, runtime home or credential resolution.

## Local adapters

The `codex` adapter mounts a package-local provider (`adapters/codex/`) that drives a pinned `@openai/codex@0.180.0` app-server. It reuses the Host subagent and subprocess seams: credential-scrubbed spawn, managed-range teardown, one ephemeral thread per run, `approvalPolicy: never`, unattended approval cancellation and safe fixed-fact diagnostics. Discovery reports `protocol: codex-app-server` and `protocolVersion: 0.180.0`.

The `kimi-code` adapter mounts a package-local provider (`adapters/kimi-code/`) that drives `kimi acp` over the Agent Client Protocol (`@agentclientprotocol/sdk`). It preserves the official ACP backend's semantics: publication only after initialize and session creation, committed `agent_message_chunk` text only, stop-reason mapping, `permission: reject` with safe unattended-decision diagnostics, and quiescent disposal.

Both adapters run one-shot text without follow-up/resume, structured events, usage or cost facts. Codex accepts per-call model and turn-effort overrides; Kimi Code uses its configured native default and supports neither per-call model nor effort. Upgrading the pinned Codex protocol baseline requires fresh evidence: regenerate `codex app-server generate-json-schema` / `generate-ts` output, record a real frame capture, and rerun the synthetic fixture and real-product smoke checks.

## Static Host composition

Enabled entries load the package-local modules through ordinary resolution. Runtime dependencies pin `@openai/codex` at `0.180.0`, `@agentclientprotocol/sdk` at `1.4.0`, and the `@deepseek-ai/dsh-subagent` / `@deepseek-ai/dsh-sdk-protocol` Host helpers at `0.4.0-alpha.1`. No official subagent package, custom Loader, trusted resolver, `nativeModules` option or manually staged package is required.

```yaml
agents:
  codex:
    adapter: codex
    enabled: true
    nativeConfig:
      providerName: codex-native
      permissionMode: never
      model: null
    adapterOptions:
      inferenceLocation: remote
  kimi-code:
    adapter: kimi-code
    enabled: false
    adapterOptions:
      nativeProviderName: kimi-acp-native
      command: kimi
      inferenceLocation: remote
      env:
        HOME: /authorized/isolated/home
        KIMI_CODE_HOME: /authorized/isolated/kimi-code
      homeAuthorization:
        decision: allow
        owner: trusted-subject-id
        HOME: /authorized/isolated/home
        KIMI_CODE_HOME: /authorized/isolated/kimi-code
```

Configuration accepts JSON/YAML data only. Every entry requires a known `adapter` and an explicit boolean `enabled`.

Codex accepts `nativeConfig` (`providerName`, `permissionMode`, `model`, `env`, `disposeGraceMs`) and adapter options for runtime identity, protocol version, inference location, static model and bounded capability overrides. Permission mode is always `never`. `nativeConfig.model` selects the default model; omitted or `null` selects the native default. A per-call `agentOptions.model` overrides that default, and `agentOptions.reasoningEffort` sets the turn effort. An advisory `adapterOptions.staticModel` must agree with the configured default. Adapter option `protocolVersion` defaults to `0.180.0`.

Kimi accepts a native provider name, command, isolated environment, owner-bound home authorization, disposal grace periods, static model and inference location. Permission is always `reject`. `HOME` and `KIMI_CODE_HOME` must be distinct absolute directories that exactly match the explicit owner authorization. A configured static model must equal the isolated Kimi `default_model`. No ambient home or caller-selected workspace is forwarded.

The former `execution`, `mountNative` and general neutral `agentExecution` options are not part of the Host execution path. A separate trusted continuation composition is available only through `createAgentProviderComposition` for AGENT-05; ordinary static `apply` does not accept trusted resolver functions.

## Trusted Kimi continuation

Set `adapterOptions.continuation: true` on an enabled `kimi-code` entry and call `createAgentProviderComposition({ ctx, config, nativeModules, trusted })` from a trusted Host composition. `trusted[id]` must provide `resolveExecution`, `resolveWorkspace` and `resolveParent`; `clock` and `createRunId` are optional test seams. Missing resolvers fail mounting and roll back the native provider. Codex continuation is explicitly unsupported.

The optional `agentContinuation` service is separate from Host discovery and one-shot tools:

- `discover(id)` reports the continuation capabilities, including `resume: supported`; `agentProviders.discover(id)` continues to describe the one-shot Host tool.
- `start(id, request, signal)` executes an authorized initial run. Its completed result contains an `externalSession` reference bound to the full scope ticket and origin run.
- `resume(id, { run, request, externalSession, method }, signal)` requires the exact prior run object and its completed `externalSession`, a fresh request identity, and current authorization. The default `method: 'resume'` uses ACP `session/resume`; `method: 'load'` uses `session/load`.

Repeated resume retains the original session anchor while every execution receives fresh run/request/native-run identities. Arbitrary session IDs, cloned runs, stale or cross-owner scope, changed authorization revisions and unfinished prior runs fail before dispatch. Disclosure is reauthorized before generated text is returned. ACP load history is not appended to the current output or stored as another transcript. Cancellation and disposal address only owned runs, and root disposal stops continuation runs before unloading the native provider.

This service is a programmatic trusted-composition surface, not a model-facing resume tool or Agent Graph chat entry. It performs no automatic Memory reads/writes and does not change ordinary `subagent_codex` or `subagent_kimi` behavior.

## Bounded Agent Graph

When at least one continuation-enabled Kimi entry also supplies a synchronous trusted `authorizeGraph` resolver, the root composition registers `agentGraph`. Call `agentGraph.run(spec, signal)` with `version: 'agent-graph/v1'`, `nodes`, `edges` and optional `limits`:

- Every node contains `id`, a complete continuation `request`, `ownedFiles`, and optionally `resume` plus `optional`.
- Every request has a unique `workspaceBinding.workspaceId`; normalized relative `ownedFiles` must be disjoint. These declarations coordinate scheduling and do not replace native tool permissions or filesystem sandboxing.
- Edges form a bounded DAG. Independent nodes run up to the concurrency ceiling, dependencies release only after successful result settlement and cleanup, and final results retain declaration order.
- Graph dispatch, edge, start and final output phases call `authorizeGraph` with the node request and owned files. Missing authorization denies that node without rerouting.
- Dependency output is appended as bounded, labeled text. Input/output/item/UTF-8 byte and node/graph time limits apply before downstream work. Failures return no partial result array and drain every accepted run.
- A node with `resume` can declare `optional: true`. Only an explicit `unsupported` resume becomes `status: 'skipped'`; denial, execution failure, timeout and cleanup failure still stop the graph. Telemetry is not required.

The service executes through the trusted `agentContinuation` boundary, so per-node Agent/model/scope and disclosure checks remain in force. It is a programmatic API rather than a chat Graph command, central scheduler daemon or autonomous loop. Ordinary static composition exposes neither `agentContinuation` nor `agentGraph`.

The disposable real-CLI probe uses an isolated Kimi home and loopback provider:

```sh
node scripts/acceptance/agent-05-kimi.mjs
```

## Native delegation tools

`cordis.patch.yml` installs two official `@deepseek-ai/dsh-tool-subagent` instances:

- `provider: codex-native`, `toolName: subagent_codex`;
- `provider: kimi-acp-native`, `toolName: subagent_kimi`.

Both use `maxDepth: provider-managed` and enable `modelSelection`; model discovery remains disabled. A custom provider name requires matching Host tool and Routing bindings. Routing also needs its own agent entry enabled before strict selection can route to an adapter; the shipped `kimi-code` Routing entry uses `providerId: kimi-code` with the preserved `kimi-acp-native` provider binding.

A successful tool call returns an activation acknowledgement. The later same-parent completion notice carries the external run's final text. Codex supports per-call model and turn effort, while Kimi keeps its configured model and effort. Both remain one-shot text paths without follow-up/resume, structured events, usage or cost facts.

## Prompt handoff

When at least one external Agent entry is enabled, the root composition registers the Host `systemPrompt` section `agent-provider:prompt-handoff` (`order: 910`) and removes it during disposal. Empty or all-disabled configurations register no section. The root entry declares `systemPrompt` in its Host injections.

The guidance tells the lead to write any structured handoff directly into the existing tool `prompt`; both adapters forward `prompt` verbatim. When structure helps, use these fields in order:

```text
work_id
role
objective
allowed_files
relevant_references
current_state
verified_evidence
constraints
acceptance
next_action
output_contract
```

Include only task-needed values and accessible evidence references. `allowed_files` bounds file scope rather than granting permission; review, verification and research handoffs remain read-only with an empty or `none (read-only)` value. Ordinary prompts remain unchanged when no handoff is needed. Keep Routing's exact `descriptionPrefix` in the tool `description`, followed by one space and a short task label, never in the handoff or other routing parameters. The Host supplies the caller `cwd`, so cite task-relevant paths instead of serializing project trees or full parent history. Do not assume shared parent history, session state or continuation: external calls remain one-shot under the same parent Session, which receives the final completion. This prompt convention performs no automatic Session, Context, Memory or filesystem reads, adds no tool arguments, and neither enables disabled Agents nor overrides Host or adapter authorization.

## Advisory discovery

The ordinary Host root entry provides `agentProviders`; trusted continuation composition additionally provides the separate `agentContinuation` service described above:

- `list()` returns frozen descriptors `{id,adapter,runtime,provider,staticModel,enabled,advisory:true,execution,executionMode:'host',fallback:'none'}`.
- `discover(id, signal)` returns the descriptor plus validated capabilities for an exact enabled ID.
- Unknown or disabled IDs fail closed. Discovery never starts a run or grants execution authority.

`execution: 'requires-adapter-authorization'` is legacy Routing readiness metadata for an enabled descriptor. It identifies Host delegation eligibility; it does not expose an execution service. This package provides no `agentExecution` service.

`@local/dsh-agent-provider/contracts` exports the versioned discovery, request/result, trusted-scope, authorization and lifecycle contracts used by the optional continuation service. Discovery alone grants no execution or resume authority.

## Lifecycle and acceptance bounds

Root disposal and Cordis unload share one idempotent cleanup transaction. It awaits native provider teardown and service removal, rolls back partial mounts, and reports a fixed cleanup error only after all cleanup attempts finish.

The disposable acceptance path covers ordinary packed installation, disabled defaults, discovery, exact same-parent completions, permission denial, missing-package rollback, unsupported model fields, unload and process quiescence with synthetic loopback providers. The local adapters add synthetic fixture suites: a Codex app-server fixture (answer selection, safe failure taxonomy, unattended approval, startup rollback, cancellation and teardown) and a Kimi Code ACP agent fixture (chunked text, stop-reason mapping, permission rejection, startup rollback, cancellation and teardown), plus real 0.180.0 app-server and `kimi acp` smoke runs. Real accounts, paid endpoints, production routes and live Desktop profiles remain separate opt-in acceptance.
