# @local/dsh-openrouter

DeepSeek Harness (DSH) connector bundle for the official [OpenRouter MCP server](https://openrouter.ai/docs/guides/overview/mcp-server) (`https://mcp.openrouter.ai/mcp`), plus native read-only account tools that use your OpenRouter API key.

## Capabilities

### MCP tools

Once connected, the agent can pull live OpenRouter data and send test messages through the `mcp__openrouter__*` tool namespace:

- **Models & pricing**: search the live catalog (`list-models`), read one model's full details (`get-model`), see which providers serve it with price, latency, and throughput (`list-model-endpoints`), browse image models (`list-image-models`, `list-image-model-endpoints`), and list routing providers (`list-providers`).
- **Your account**: remaining credit (`get-credits`) and the cost, token counts, and serving provider of a specific generation (`get-generation`).
- **Rankings & benchmarks**: daily model rankings by token volume (`list-daily-model-rankings`), app traffic rankings (`list-app-rankings`), third-party quality scores (`list-benchmarks`), and traffic classifications (`list-task-classifications`).
- **Docs search** (`search-docs`) and connection health (`ping`).
- **Test messages & images**: `send-message` sends a message to any model (supports `:online` / `:nitro` / `:floor` / `:free` slug suffixes) and `generate-image` creates or edits images. Both are **billable** and spend your OpenRouter credits; `send-feedback` writes feedback on your own generations.

### Native account tools

The plugin also registers five read-only tools against the OpenRouter REST API (`https://openrouter.ai/api/v1`). They use the `OPENROUTER_API_KEY` credential — the same key used for the OpenRouter LLM provider — and work even when the MCP connection is not authorized:

| Tool | Endpoint | Returns |
|---|---|---|
| `openrouter_check_credits` | `GET /credits` | Total credits, total usage, remaining balance |
| `openrouter_check_key` | `GET /key` | Key label, usage, limit and remaining, free-tier and disabled flags |
| `openrouter_list_models` | `GET /models` | Up to `modelsCap` (default 100) models: id, name, context length, prompt/completion price, top provider |
| `openrouter_get_model` | `GET /models/{author}/{slug}` | One model's description, context, architecture, pricing, and the first 20 endpoints |
| `openrouter_get_model_endpoints` | `GET /models/{author}/{slug}/endpoints` | Up to 100 endpoints: provider, status, pricing, quantization, supported parameters |

`openrouter_list_models` accepts `query` (substring on id/name), `endpoint` (provider slug), and `supportedParameters` (comma-separated feature names). The id-based tools accept `id` in `author/slug` form, e.g. `openai/gpt-4o-mini`. All are read-only, concurrency-safe, and bounded (lists are truncated with an explicit marker).

## Authentication

### MCP (OAuth)

OpenRouter uses OAuth with dynamic client registration:

1. Open **Plugins** → **OpenRouter MCP** in DeepSeek Harness.
2. Click **Connect OpenRouter** to launch the browser OAuth flow against `https://mcp.openrouter.ai/mcp`.
3. Approve the consent page. OpenRouter issues a dedicated key labeled `OpenRouter MCP: <app name>` with a 7-day expiry (or your account's maximum API key lifetime, whichever is shorter) and a `$10` default spend cap, editable on the approval screen.

You can manage or revoke the key at `https://openrouter.ai/settings/keys`, or click **Connect** again to renew it. If tool calls fail with an auth error, the key may have expired — reconnect.

### Native tools (API key)

Set the `OPENROUTER_API_KEY` credential in **Settings → Credentials** (or export it in the environment). This is the same key DSH already uses for the OpenRouter LLM provider.

## Configuration

| Field | Default | Description |
|---|---|---|
| `url` | `"https://mcp.openrouter.ai/mcp"` | Streamable HTTP endpoint for the OpenRouter MCP server |
| `toolLoading` | `"on-demand"` | `"on-demand"` (loads tools via `mcp__openrouter__load_tools`) or `"eager"` (registers all tools upfront) |
| `tools` | `true` | Register the native account tools (`openrouter_*`); set `false` to disable them |
| `modelsCap` | `100` | Maximum models returned by `openrouter_list_models` (1–500) |
| `clientId` | `undefined` | Optional pre-registered OAuth client ID; omit to use OpenRouter dynamic client registration |
| `scope` | `undefined` | Optional OAuth scope override |

Run the local regression suite with `npm test` (Node's built-in test runner; no additional dependencies). Reload the installed plugin or restart DSH after updating its source.
