# DSH Agent Provider

Compose the official Codex and Kimi ACP providers as Host-native DSH subagents. The package owns static configuration and advisory discovery; DSH owns delegation tools, parent Sessions, caller workspaces, managed activations, external processes and final result delivery.

The shipped configuration declares Codex and Kimi ACP with `enabled: false`. Disabled entries resolve no official module, mount no provider and start no process, account, runtime home or credential resolution.

## Static Host composition

Enabled entries load `@deepseek-ai/dsh-subagent-codex` and `@deepseek-ai/dsh-subagent-acp` through ordinary package resolution. Both are exact runtime dependencies at `0.4.0-alpha.1`; no custom Loader, trusted resolver, `nativeModules` option or manually staged package is required.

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

Codex accepts `nativeConfig` (`providerName`, `permissionMode`, `model`, `env`, `disposeGraceMs`) and adapter options for runtime identity, protocol version, inference location, static model and bounded capability overrides. Permission mode is always `never`. `nativeConfig.model` selects the fixed model; omitted or `null` selects the native default. An advisory `adapterOptions.staticModel` must agree with it.

Kimi accepts a native provider name, command, isolated environment, owner-bound home authorization, disposal grace periods, static model and inference location. Permission is always `reject`. `HOME` and `KIMI_CODE_HOME` must be distinct absolute directories that exactly match the explicit owner authorization. A configured static model must equal the isolated Kimi `default_model`. No ambient home or caller-selected workspace is forwarded.

The former `execution`, `mountNative`, `trusted` and neutral execution options are not part of this Host-only package.

## Native delegation tools

`cordis.patch.yml` installs two official `@deepseek-ai/dsh-tool-subagent` instances:

- `provider: codex-native`, `toolName: subagent_codex`;
- `provider: kimi-acp-native`, `toolName: subagent_kimi`.

Both use `maxDepth: provider-managed` and leave model selection/discovery disabled. A custom provider name requires matching Host tool and Routing bindings.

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

The disposable acceptance path covers ordinary packed installation, disabled defaults, discovery, exact same-parent completions, permission denial, missing-package rollback, unsupported model fields, unload and process quiescence with synthetic loopback providers. Real accounts, paid endpoints, production routes and live Desktop profiles remain separate opt-in acceptance.
