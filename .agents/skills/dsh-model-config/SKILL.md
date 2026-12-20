---
name: dsh-model-config
description: >-
  Manage a model across the DSH profile model list (llm-pi-ai providers and the subagent allowed models) and the dsh-model-routing plugin (routes, aliases and task candidates):
  add, update, or remove a model and keep both sides and the shipped-config test in sync.
  Use when adding, changing, or removing a model such as an OpenAI, Kimi, or Anthropic model on OpenRouter or a native provider.
---

# Model list

Manage a model in the active DSH profile and the local `dsh-model-routing` plugin together. Answer in the user's language. Change configuration only when the user asks to change DSH or its profile; for a read-only request, report the proposed edits and change nothing.

A model lives in two independent places that must stay in sync:

| Concern | File | Entries |
| --- | --- | --- |
| Adapter and selection | `$DSH_PROFILE_DIR/cordis.patch.yml` (Desktop: `~/.dsh/profiles/desktop/cordis.patch.yml`) | `llm-pi-ai` `providers` `models`, and `subagent-model-selection-settings` `allowedModels` |
| Routing | `dsh-model-routing/cordis.patch.yml` | `routes`, `modelAliases`, `taskModel`, `editModels` |

The profile file belongs to the user and holds other plugins' rows: edit only the target provider's `models` list and `allowedModels`, and preserve every other entry, comment, and formatting. A direct file edit does not hot-reload — restart DSH or reload the profile.

## Profile schema (installed `@deepseek-ai/dsh-llm-pi-ai`)

One provider route: `apiKeyEnv`, `api` (`openai-completions`, `anthropic-messages`, ...), `baseURL`, `reasoning`, `models`.

One model entry: `id` (required, exact provider id), `name`, `contextWindow`, `maxTokens`, `input` (only `text` and `image`; no `file`), `reasoningEfforts` (`false`, or a map from offered level to wire spelling — keys `off`, `minimal`, `low`, `medium`, `high`, `xhigh`, `max`; OpenAI-style routes spell the lowest level `none`).

## Routing schema (`dsh-model-routing`)

One route: `provider`, `model`, `tier` (`cheap` | `mid` | `frontier`), `tools`, `images`, `contextWindow`, `pricing` (`input`, `output`, optional `cacheRead`, `cacheWrite`), `capabilities`, `revision`, `enabled`, `description`.

- `capabilities` must contain exactly these 11 keys, each 0–100: `reasoning`, `planning`, `coding`, `debugging`, `review`, `research`, `tools`, `context`, `writing`, `instructions`, `design`. Any other key fails V2 validation.
- `modelAliases` maps a short key to `provider/model`.
- `taskModel` and `editModels` bind a task to a pin (`provider/model` or `{ provider, model }`) or a strategy `{ candidates, strategy: priority|ranked, fallback: eligible|none }`. Every candidate and alias must reference an existing route; duplicate or unknown candidates are rejected.

## Add a model

1. Confirm the exact provider model id, context window, max output tokens, input modalities, reasoning-effort levels, and pricing (input/output and cache read/write) from the provider or OpenRouter catalog. Never guess.
2. Profile: append an entry to the provider's `models` list and add `{ provider: <route>, model: <id> }` to the subagent `allowedModels`.
3. Routing: add a `routes` entry, an `modelAliases` key, and the model as a candidate in the task bindings that match its cost, latency, and capability profile. Append it as a non-first candidate to preserve existing preferred models unless the request makes it preferred.
4. Keep the shipped-config test in sync: `dsh-model-routing/test/shipped-config.test.js` asserts the exact `modelAliases` key set and `routes.length`, and the route-count wording in `dsh-model-routing/README.md` and `docs/plugins/operations.md`.
5. From the repository root run `node .agents/skills/dsh-plugin-dev/scripts/verify.mjs routing`, then the `docs` and `plan` scopes. Restart DSH.

## Remove a model

1. Profile: remove the entry from the provider's `models` list and its `{ provider, model }` from `allowedModels`.
2. Routing: remove the `routes` entry, the `modelAliases` key, and every reference to it in `taskModel` and `editModels` candidates or pins. A leftover reference fails validation.
3. Update `shipped-config.test.js` (alias set, `routes.length`, route-count wording) and the "N frontier routes" wording in the README and operations guide.
4. Run the `routing`, `docs`, and `plan` scopes, then restart DSH.

Updating a model edits the same fields in place on both sides; if the id changes, treat it as remove plus add.

## Worked example

Adding `openai/gpt-6-luna` (context 1,050,000; max output 128,000; text and image; pricing 0.10/0.50 USD with cache 0.01/0.125; reasoning `low`/`medium`/`high`/`max`) to the `openrouter` route.

Profile `llm-pi-ai` `providers`:

```yaml
      openrouter:
        api: openai-completions
        apiKeyEnv: OPENROUTER_API_KEY
        baseURL: https://openrouter.ai/api/v1
        reasoning: high
        models:
          - id: openai/gpt-6-luna
            name: GPT-6 Luna
            contextWindow: 1050000
            maxTokens: 128000
            input: [ text, image ]
            reasoningEfforts: { low: low, medium: medium, high: high, max: max }
```

Profile `allowedModels`:

```yaml
      - { provider: openrouter, model: openai/gpt-6-luna }
```

Routing `modelAliases`:

```yaml
          gpt-luna: openrouter/openai/gpt-6-luna
```

Routing `routes`:

```yaml
          - provider: openrouter
            model: openai/gpt-6-luna
            enabled: true
            revision: allocation-2026-12-09
            capabilities: { reasoning: 85, coding: 85, instructions: 90, tools: 88, debugging: 82, planning: 82, review: 84, context: 88, writing: 84, research: 80, design: 82 }
            tier: frontier
            tools: true
            images: true
            contextWindow: 1050000
            pricing: { input: 0.10, output: 0.50, cacheRead: 0.01, cacheWrite: 0.125 }
            description: "GPT-6 Luna via OpenRouter, fast cost-efficient text and image input"
```

Routing `taskModel` (a non-first candidate under a cheap task):

```yaml
          chat:
            candidates:
              - deepseek-official/deepseek-flash
              - openrouter/openai/gpt-6-luna
              - openrouter/openai/gpt-6.2-sol
            strategy: priority
            fallback: eligible
```
