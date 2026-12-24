# Agent model catalog

Reference for the external delegation agents (`codex` and `kimi-code`) registered by
`dsh-agent-provider`. It lists the models each agent can run and how a caller can select them.

Both agents are one-shot. Codex supports a per-call model and reasoning effort; Kimi Code uses
its configured native default and keeps `explicitModel: unsupported` because ACP `session/new`
has no model field.

## codex

- Default model: `gpt-6.2-sol` — set in `dsh-agent-provider/cordis.patch.yml` at
  `agents.codex.nativeConfig.model`.
- Per-call model: `request.agentOptions.model`, falling back to the configured default. The
  adapter sends it in `thread/start`.
- Per-call effort: `request.agentOptions.reasoningEffort`, sent in `turn/start` when present.
  Otherwise effort is inherited from `~/.codex/config.toml` (`model_reasoning_effort = "medium"`).

### Available models

Source: `~/.codex/models_cache.json`.

| model id | display name | description |
| --- | --- | --- |
| `gpt-6.3-astra` | GPT-6.3-Astra | Most capable and intuitive model. |
| `gpt-6.2-astra` | GPT-6.2-Astra | Previous generation model for complex coding and professional work. |
| `gpt-6.2-sol` | GPT-6.2-Sol | Fast, go-to model for coding and everyday work. |
| `gpt-reserve` | GPT-Reserve | Fast and affordable agentic coding model. |
| `gpt-6.1-terra` | GPT-6.1 Terra | Efficient model that excels at visual understanding and computer use. |
| `gpt-6.1-sol` | GPT-6.1-Sol | Previous generation model for coding and everyday work. |
| `gpt-6-astra` | GPT-6-Astra | Previous generation model for complex coding and professional work. |
| `gpt-6-sol` | GPT-6-Sol | Legacy model for coding and everyday work. |
| `gpt-6-luna` | GPT-6-Luna | Fast and affordable model for easier tasks. |
| `gpt-5.6-sol` | GPT-5.6-Sol | Legacy model for coding and everyday work. |
| `gpt-5.6-terra` | GPT-5.6-Terra | Legacy balanced model for agentic coding. |
| `gpt-5.6-luna` | GPT-5.6-Luna | Legacy fast model for simpler tasks. |
| `priority` | Fast | 2x speed, increased usage (service tier, not an independent model). |
| `codex-auto-review` | Codex Auto Review | Automatic approval review model. |

The shipped Routing allowlist contains `gpt-6-luna`, `gpt-6.2-sol`, `gpt-6.2-astra`, and
`gpt-6.3-astra`. Select one explicitly with `strictAgent: "codex"` and `strictModel` in
`select_subagent_model`, then dispatch through the returned Host-native agent route. Other catalog
entries require an explicit Routing allowlist change before selection.

### Changing the default model

In `dsh-agent-provider/cordis.patch.yml`, change the default model:

```yaml
codex:
  adapter: codex
  enabled: true
  nativeConfig:
    model: gpt-6.2-sol   # change this value
```

Then reload the `agent-provider` entry (disable and re-enable it). Alternatively, change
`model` in `~/.codex/config.toml`; the adapter uses that value when `nativeConfig.model` is
not set. A per-call model overrides either default for that run.

## kimi-code

- Main model: `kimi-code/k3.1-pro` — the isolated `KIMI_CODE_HOME` `config.toml`
  `default_model`.
- Effort: `high` — the isolated `config.toml` `[thinking].effort`.
- The adapter's `staticModel` is left `null`, so the agent runs the native default
  (`config.toml` `default_model`).
- ACP 1.4.0 `session/new` accepts `cwd`, `additionalDirectories`, `mcpServers`, and `_meta`, but
  no `model`. The adapter therefore does not forward a per-call model or effort.

### Full model list

Source: the isolated home `config.toml` `[models.*]`.

| model id | display name | context | notes |
| --- | --- | --- | --- |
| `kimi-code/kimi-for-coding` | K2.8 Preview | 1M | image/video in, tool use |
| `kimi-code/kimi-for-coding-highspeed` | K2.7 Code Highspeed | 256k | |
| `kimi-code/k3` | K3 | 1M | |
| `kimi-code/k3-256k` | K3-256k | 256k | |
| `kimi-code/k3.1-pro` | K3.1 Pro | 1M | current main model |
| `kimi-code/k3.1-pro-highspeed` | K3.1 Pro Highspeed | 1M | 2x usage cost |
| `kimi-code/k3.2-flash` | K3.2 Flash | 1M | subagent pool default |

### Subagent model pool

Source: the isolated home `config.toml` `[secondary_model]`. The kimi agent selects these
internally via its `model` option; external callers do not choose them per call through this ACP
adapter.

| key | purpose |
| --- | --- |
| `kimi-code/k3.2-flash` (default) | Routine development, bug fixes, refactoring, docs, unit/regression tests, focused verification. |
| `flash-low` | Read-only exploration, file discovery, code search, log analysis, concise summaries. |
| `kimi-code/k3.1-pro` | Architecture planning, complex implementation, hard debugging, API contracts, cross-component dependencies, independent code review. |
| `pro-max` | High-risk changes, root-cause analysis, concurrency, security, authorization, data integrity, DB migrations, deep independent review. |
| `kimi-code/kimi-for-coding` | Alternative coding model for implementation, generation, debugging, and testing when the default is unsuitable or an explicit comparison is authorized. |

### Switching the model

Edit the isolated `KIMI_CODE_HOME` `config.toml` (the path configured in
`dsh-agent-provider/cordis.patch.yml` `agents.kimi-code.adapterOptions.env.KIMI_CODE_HOME`):

```toml
default_model = "kimi-code/k3.1-pro"   # change this value
```

No plugin reload is required; the next `kimi acp` run reads the updated file. If
`adapterOptions.staticModel` is set in `cordis.patch.yml`, it must equal this `default_model`.

## Task-to-agent-model mapping

Routing's `taskAgent` binds a task to agent candidates, while `taskModel` binds native LLM routes.
It has no per-task external agent/model pair binding. The following mapping is therefore caller
policy rather than a new Routing schema. Codex rows can be requested with `strictAgent` plus
`strictModel`; Kimi rows mirror its internal subagent pool and remain configuration guidance for
this external adapter.

| task | Codex model | Kimi subagent pool model |
| --- | --- | --- |
| Simple tasks | `gpt-6-luna` | `flash-low` for read-only exploration, search, logs, and summaries |
| Everyday coding, routine development, fixes, refactoring, and tests | `gpt-6.2-sol` (default) | `kimi-code/k3.2-flash` (default) |
| Complex or professional work | `gpt-6.2-astra` | `kimi-code/k3.1-pro` for architecture, complex implementation, hard debugging, and independent review |
| Most capable delegation | `gpt-6.3-astra` | `pro-max` for high-risk, security, authorization, data integrity, migrations, and deep review |
| Alternative coding model | — | `kimi-code/kimi-for-coding` |

## Notes

- Codex model and effort can be selected per call. Kimi model and effort remain config-time only.
- Codex defaults come from `nativeConfig.model` or `~/.codex/config.toml`; Kimi defaults come from
  the isolated home `config.toml`.

## Execution trace

Both adapters emit a metadata-only execution trace keyed by their own run UUID
(`nativeRunId`). Observability buffers and attaches it to the Host run when
`agentTrace.enabled` is on, and the owner can inspect it through
`GET /observability/agent-trace`. The frozen event shape, bounds and privacy
rules are in the [metadata trace contract](trace-contract.md#9-external-agent-metadata-trace).
