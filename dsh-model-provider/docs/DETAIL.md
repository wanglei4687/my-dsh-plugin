# Model Provider

Use the native tools to query OpenRouter model pricing and credits, list official DeepSeek models and balances, or inspect Kimi organization billing and usage.

This bundle registers native tools only and does not register the OpenRouter MCP server (`mcp__openrouter__*`).

- OpenRouter credits, key inventory and the default current-key check use `OPENROUTER_MANAGEMENT_KEY`. Model metadata is public. To inspect the configured inference key, explicitly select `keyType: "inference"`.
- DeepSeek models and balance use `DEEPSEEK_API_KEY`.
- Kimi organization metadata needs `MOONSHOT_ADMIN_KEY` with `org:read`. Billing and usage need `billing:read`.

Set credentials in **Settings → Credentials**.
