---
name: dsh-model-list
description: Manage the DSH profile model list (the llm-pi-ai provider routes and the subagent allowed models): add, update, or remove provider models and keep the subagent list in sync. Use when adding or changing a model such as a new OpenAI, Kimi, or Anthropic model on OpenRouter or a native provider.
---

# Model list

Manage the model configuration of the active DSH profile. Answer in the user's language. Change the profile configuration only when the user asks to change DSH or its profile; for a read-only request, report the proposed edit and change nothing.

## Where the list lives

- Providers: the `providers` block of the `@deepseek-ai/dsh-llm-pi-ai` entry in `$DSH_PROFILE_DIR/cordis.patch.yml` (Desktop default: `~/.dsh/profiles/desktop/cordis.patch.yml`).
- Subagent models: the `allowedModels` list of the `@deepseek-ai/dsh-tool-subagent/model-selection-settings` entry in the same file.

The file belongs to the user and holds other plugins' rows. Edit only the target provider's `models` list and the `allowedModels` list; preserve every other entry, comment, and formatting. A direct file edit does not hot-reload — restart DSH or reload the profile afterward.

## Schema (installed `@deepseek-ai/dsh-llm-pi-ai`)

One provider route:

- `apiKeyEnv` — credential environment variable.
- `api` — wire protocol, e.g. `openai-completions` or `anthropic-messages`.
- `baseURL` — endpoint.
- `reasoning` — default thinking level.
- `models` — explicit list that replaces the installed catalog for this route.

One model entry:

- `id` (required) — exact provider model id, e.g. `openai/gpt-6-luna`.
- `name` — display name.
- `contextWindow` — integer context capacity in tokens.
- `maxTokens` — integer output capacity in tokens.
- `input` — modalities; only `text` and `image` are valid (no `file`, even when the provider advertises file input).
- `reasoningEfforts` — `false` to disable reasoning, or a map from offered level to wire spelling. Valid keys are `off`, `minimal`, `low`, `medium`, `high`, `xhigh`, `max`; values are the spellings the provider accepts (OpenAI-style routes spell the lowest level `none`).

## Add a model

1. Confirm the exact provider model id, context window, max output tokens, input modalities, and reasoning-effort levels from the provider or OpenRouter catalog. Never guess the id or the capacities.
2. Append an entry to the provider's `models` list, matching the sibling entries' format.
3. Add `{ provider: <route>, model: <id> }` to the subagent `allowedModels` so subagents can select it.
4. Restart DSH or reload the profile.

## Worked example

Adding `openai/gpt-6-luna` (context 1,050,000; max output 128,000; text and image; reasoning `low`/`medium`/`high`/`max`) to the `openrouter` route:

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

And in `allowedModels`:

```yaml
      - { provider: openrouter, model: openai/gpt-6-luna }
```
