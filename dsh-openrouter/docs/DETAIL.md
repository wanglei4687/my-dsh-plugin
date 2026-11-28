# OpenRouter MCP

Connects DeepSeek Harness to the official [OpenRouter MCP server](https://openrouter.ai/docs/guides/overview/mcp-server) — a remote server hosted by OpenRouter (nothing is installed locally) — and registers native read-only account tools against the OpenRouter REST API.

## What the agent can do

- Look up live models, prices, endpoints, image models, and providers.
- Check your credit balance and the cost of a specific generation.
- Read daily model rankings, app rankings, benchmarks, and traffic classifications.
- Search the full OpenRouter docs and verify the connection health.
- Send test messages to any model and generate or edit images — these calls are billable and spend your OpenRouter credits.

## Native account tools

Five read-only tools query `https://openrouter.ai/api/v1` with your `OPENROUTER_API_KEY` credential (the same key used for the OpenRouter LLM provider). They work without MCP authorization:

- `openrouter_check_credits` — total credits, total usage, remaining balance.
- `openrouter_check_key` — key label, usage, limit and remaining amount, free-tier and disabled flags.
- `openrouter_list_models` — up to `modelsCap` models with id, name, context length, prompt/completion price, and top provider. Filters: `query`, `endpoint`, `supportedParameters`.
- `openrouter_get_model` — one model's description, context length, architecture, pricing, and the first 20 endpoints serving it.
- `openrouter_get_model_endpoints` — up to 100 endpoints with provider, status, pricing, quantization, and supported parameters.

The id-based tools take the model id in `author/slug` form, e.g. `openai/gpt-4o-mini`. Lists are truncated with an explicit marker when they exceed their cap.

## Authentication

OAuth with dynamic client registration. Click **Connect OpenRouter** on the Plugins page to approve the browser consent flow. OpenRouter issues a dedicated MCP key for this connection with a 7-day expiry (or your account's maximum API key lifetime, whichever is shorter) and a `$10` default spend cap, editable on the approval screen.

## Configuration

| Field | Default | Description |
|---|---|---|
| `url` | `"https://mcp.openrouter.ai/mcp"` | Streamable HTTP endpoint for the OpenRouter MCP server |
| `toolLoading` | `"on-demand"` | `"on-demand"` (loads tools via `mcp__openrouter__load_tools`) or `"eager"` (registers all tools upfront) |
| `tools` | `true` | Register the native account tools (`openrouter_*`); set `false` to disable them |
| `modelsCap` | `100` | Maximum models returned by `openrouter_list_models` (1–500) |
| `clientId` | `undefined` | Optional pre-registered OAuth client ID; omit to use OpenRouter dynamic client registration |
| `scope` | `undefined` | Optional OAuth scope override |
