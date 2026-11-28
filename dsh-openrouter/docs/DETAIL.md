# OpenRouter MCP

Connects DeepSeek Harness to the official [OpenRouter MCP server](https://openrouter.ai/docs/guides/overview/mcp-server) — a remote server hosted by OpenRouter (nothing is installed locally).

## What the agent can do

- Look up live models, prices, endpoints, image models, and providers.
- Check your credit balance and the cost of a specific generation.
- Read daily model rankings, app rankings, benchmarks, and traffic classifications.
- Search the full OpenRouter docs and verify the connection health.
- Send test messages to any model and generate or edit images — these calls are billable and spend your OpenRouter credits.

## Authentication

OAuth with dynamic client registration. Click **Connect OpenRouter** on the Plugins page to approve the browser consent flow. OpenRouter issues a dedicated MCP key for this connection with a 7-day expiry (or your account's maximum API key lifetime, whichever is shorter) and a `$10` default spend cap, editable on the approval screen.

## Configuration

| Field | Default | Description |
|---|---|---|
| `url` | `"https://mcp.openrouter.ai/mcp"` | Streamable HTTP endpoint for the OpenRouter MCP server |
| `toolLoading` | `"on-demand"` | `"on-demand"` (loads tools via `mcp__openrouter__load_tools`) or `"eager"` (registers all tools upfront) |
| `clientId` | `undefined` | Optional pre-registered OAuth client ID; omit to use OpenRouter dynamic client registration |
| `scope` | `undefined` | Optional OAuth scope override |
