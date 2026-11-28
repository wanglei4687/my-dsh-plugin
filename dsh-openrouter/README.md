# @local/dsh-openrouter

DeepSeek Harness (DSH) connector bundle for the official [OpenRouter MCP server](https://openrouter.ai/docs/guides/overview/mcp-server) (`https://mcp.openrouter.ai/mcp`).

## Capabilities

Once connected, the agent can pull live OpenRouter data and send test messages through the `mcp__openrouter__*` tool namespace:

- **Models & pricing**: search the live catalog (`list-models`), read one model's full details (`get-model`), see which providers serve it with price, latency, and throughput (`list-model-endpoints`), browse image models (`list-image-models`, `list-image-model-endpoints`), and list routing providers (`list-providers`).
- **Your account**: remaining credit (`get-credits`) and the cost, token counts, and serving provider of a specific generation (`get-generation`).
- **Rankings & benchmarks**: daily model rankings by token volume (`list-daily-model-rankings`), app traffic rankings (`list-app-rankings`), third-party quality scores (`list-benchmarks`), and traffic classifications (`list-task-classifications`).
- **Docs search** (`search-docs`) and connection health (`ping`).
- **Test messages & images**: `send-message` sends a message to any model (supports `:online` / `:nitro` / `:floor` / `:free` slug suffixes) and `generate-image` creates or edits images. Both are **billable** and spend your OpenRouter credits; `send-feedback` writes feedback on your own generations.

## Authentication

OpenRouter uses OAuth with dynamic client registration:

1. Open **Plugins** → **OpenRouter MCP** in DeepSeek Harness.
2. Click **Connect OpenRouter** to launch the browser OAuth flow against `https://mcp.openrouter.ai/mcp`.
3. Approve the consent page. OpenRouter issues a dedicated key labeled `OpenRouter MCP: <app name>` with a 7-day expiry (or your account's maximum API key lifetime, whichever is shorter) and a `$10` default spend cap, editable on the approval screen.

You can manage or revoke the key at `https://openrouter.ai/settings/keys`, or click **Connect** again to renew it. If tool calls fail with an auth error, the key may have expired — reconnect.

## Configuration

| Field | Default | Description |
|---|---|---|
| `url` | `"https://mcp.openrouter.ai/mcp"` | Streamable HTTP endpoint for the OpenRouter MCP server |
| `toolLoading` | `"on-demand"` | `"on-demand"` (loads tools via `mcp__openrouter__load_tools`) or `"eager"` (registers all tools upfront) |
| `clientId` | `undefined` | Optional pre-registered OAuth client ID; omit to use OpenRouter dynamic client registration |
| `scope` | `undefined` | Optional OAuth scope override |

Run the local regression suite with `npm test` (Node's built-in test runner; no additional dependencies). Reload the installed plugin or restart DSH after updating its source.
