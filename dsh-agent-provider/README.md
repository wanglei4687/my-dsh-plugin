# DSH Agent Provider

Compose the official Codex and Kimi ACP providers plus a local Codex Latest provider as Host-native DSH subagents. The package owns static configuration and advisory discovery; DSH owns delegation tools, parent Sessions, caller workspaces, managed activations, external processes and final result delivery.

The shipped configuration declares Codex with `enabled: true` and Codex Latest and Kimi ACP with `enabled: false`. Disabled entries resolve no official module, mount no provider and start no process, account, runtime home or credential resolution.

## Codex Latest local adapter

The `codex-latest` adapter mounts a package-local provider (`adapters/codex-latest/`) that drives a pinned `@openai/codex@0.180.0` app-server, while the `codex` adapter keeps the official `0.153.4` protocol baseline. The local provider reuses the Host subagent and subprocess seams: credential-scrubbed spawn, managed-range teardown, one ephemeral thread per run, `approvalPolicy: never`, unattended approval cancellation and safe fixed-fact diagnostics. Newer models unavailable to the 0.153.4 client (for example the native default selected by a newer Codex configuration) work through this adapter when the account's catalog allows them.

Codex Latest accepts the same `nativeConfig` and adapter options as Codex. Discovery reports `protocol: codex-app-server` and `protocolVersion: 0.180.0`. Runs remain one-shot text without per-call model or effort selection, follow-up/resume, structured events, usage or cost facts. Upgrading the pinned protocol baseline requires fresh evidence: regenerate `codex app-server generate-json-schema` / `generate-ts` output, record a real frame capture, and rerun the synthetic fixture and real-product smoke checks.

## Static Host composition

Enabled entries load `@deepseek-ai/dsh-subagent-codex` and `@deepseek-ai/dsh-subagent-acp` through ordinary package resolution, and the Codex Latest adapter through the package-local module. The official packages are exact runtime dependencies at `0.4.0-alpha.1`; the local adapter additionally pins `@openai/codex` at `0.180.0` and uses `@deepseek-ai/dsh-subagent` and `@deepseek-ai/dsh-sdk-protocol` runtime helpers. No custom Loader, trusted resolver, `nativeModules` option or manually staged package is required.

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
  codex-latest:
    adapter: codex-latest
    enabled: false
    nativeConfig:
      providerName: codex-latest-native
      permissionMode: never
    adapterOptions:
      inferenceLocation: remote
  kimi-acp:
    adapter: kimi-acp
    enabled: true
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

Codex and Codex Latest accept `nativeConfig` (`providerName`, `permissionMode`, `model`, `env`, `disposeGraceMs`) and adapter options for runtime identity, protocol version, inference location, static model and bounded capability overrides. Permission mode is always `never`. `nativeConfig.model` selects the fixed model; omitted or `null` selects the native default. An advisory `adapterOptions.staticModel` must agree with it. Adapter option `protocolVersion` defaults to `0.153.4` for `codex` and `0.180.0` for `codex-latest`.

Kimi accepts a native provider name, command, isolated environment, owner-bound home authorization, disposal grace periods, static model and inference location. Permission is always `reject`. `HOME` and `KIMI_CODE_HOME` must be distinct absolute directories that exactly match the explicit owner authorization. A configured static model must equal the isolated Kimi `default_model`. No ambient home or caller-selected workspace is forwarded.

The former `execution`, `mountNative`, `trusted` and neutral execution options are not part of this Host-only package.

## Native delegation tools

`cordis.patch.yml` installs three official `@deepseek-ai/dsh-tool-subagent` instances:

- `provider: codex-native`, `toolName: subagent_codex`;
- `provider: codex-latest-native`, `toolName: subagent_codex_latest`;
- `provider: kimi-acp-native`, `toolName: subagent_kimi`.

All three use `maxDepth: provider-managed` and leave model selection/discovery disabled. A custom provider name requires matching Host tool and Routing bindings. Routing also needs its own agent entry enabled (`dsh-model-routing/cordis.patch.yml` ships `codex-latest` disabled) before strict selection can route to the adapter.

A successful tool call returns an activation acknowledgement. The later same-parent completion notice carries the external run's final text. Codex and Kimi remain one-shot text paths without per-call model or effort selection, follow-up/resume, structured events, usage or cost facts.

## Advisory discovery

The root entry provides only `agentProviders`:

- `list()` returns frozen descriptors `{id,adapter,runtime,provider,staticModel,enabled,advisory:true,execution,executionMode:'host',fallback:'none'}`.
- `discover(id, signal)` returns the descriptor plus validated capabilities for an exact enabled ID.
- Unknown or disabled IDs fail closed. Discovery never starts a run or grants execution authority.

`execution: 'requires-adapter-authorization'` is legacy Routing readiness metadata for an enabled descriptor. It identifies Host delegation eligibility; it does not expose an execution service. This package provides no `agentExecution` service.

`@local/dsh-agent-provider/contracts` exports only the minimal discovery contract: `CONTRACT_VERSION`, operation/event vocabularies, UTF-8 byte measurement and `validateAgentCapabilities`.

## Lifecycle and acceptance bounds

Root disposal and Cordis unload share one idempotent cleanup transaction. It awaits native provider teardown and service removal, rolls back partial mounts, and reports a fixed cleanup error only after all cleanup attempts finish.

The disposable acceptance path covers ordinary packed installation, disabled defaults, discovery, exact same-parent completions, permission denial, missing-package rollback, unsupported model fields, unload and process quiescence with synthetic loopback providers. Codex Latest adds a synthetic app-server fixture suite (answer selection, safe failure taxonomy, unattended approval, startup rollback, cancellation and teardown) and a real 0.180.0 app-server smoke run against the native default model. Real accounts, paid endpoints, production routes and live Desktop profiles remain separate opt-in acceptance.
