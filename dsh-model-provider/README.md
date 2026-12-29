# Model Provider

DeepSeek Harness bundle for OpenRouter, DeepSeek and Kimi account and model queries. The source directory is `dsh-model-provider`, the Cordis plugin name and bundle patch entry id are `model-provider`, and the package ID is `@local/dsh-model-provider`. The bundle uses native read-only REST tools. Use the current directory for new installs.

This bundle does not provide the `mcp__openrouter__*` MCP tool namespace. There is no `mcp__openrouter__load_tools`, `send-message`, `generate-image`, `get-credits`, `list-benchmarks`, `search-docs`, or other `mcp__openrouter__*` tool. Those tools come only from a separately configured OpenRouter MCP server. This bundle provides only native read-only REST tools (`openrouter_*`, `deepseek_*`, and `kimi_admin_*`).

## Tools and credentials

Set credentials in DSH **Settings → Credentials** or the Desktop process environment. The tools resolve credentials on invocation and make read-only requests to the fixed official HTTPS API origins. The bundle registers only native tools.

All provider tools share one cancellation/disposal lifecycle. Protected operations pin both the credential-service mount epoch and the native source layer, then re-resolve before dispatch and before disclosing a result or normalized error. Mount replacement, source-layer changes, rotation and revocation therefore deny stale disclosure even when the secret value remains unchanged.

| Tool | Official endpoint | Credential |
| --- | --- | --- |
| `openrouter_check_credits` | `GET /api/v1/credits` | `OPENROUTER_MANAGEMENT_KEY` |
| `openrouter_check_key` | `GET /api/v1/key` | Defaults to `OPENROUTER_MANAGEMENT_KEY`. With `keyType: "inference"`, uses `OPENROUTER_API_KEY`. |
| `openrouter_list_keys` | `GET /api/v1/keys` | `OPENROUTER_MANAGEMENT_KEY` |
| `openrouter_list_models` | `GET /api/v1/models` | Public catalog |
| `openrouter_get_model` | `GET /api/v1/model/{author}/{slug}` and the endpoints call below | Public catalog |
| `openrouter_get_model_endpoints` | `GET /api/v1/models/{author}/{slug}/endpoints` | Public catalog |
| `deepseek_list_models` | `GET /models` | `DEEPSEEK_API_KEY` |
| `deepseek_check_balance` | `GET /user/balance` | `DEEPSEEK_API_KEY` |
| `kimi_admin_get_organization` | `GET /v1/admin/organizations` | `MOONSHOT_ADMIN_KEY` with `org:read` |
| `kimi_admin_check_balance` | `GET /v1/admin/organizations/account` | `MOONSHOT_ADMIN_KEY` with `billing:read` |
| `kimi_admin_list_daily_bills` | `GET /v1/admin/organizations/billings/daily_bills` | `MOONSHOT_ADMIN_KEY` with `billing:read` |
| `kimi_admin_get_usage` | `GET /v1/admin/organizations/usage/completions` | `MOONSHOT_ADMIN_KEY` with `billing:read` |

**OpenRouter.** Account credits come from the account behind the management key. The current-key endpoint reports the label, usage and limits of the bearer credential selected for that call. List keys to compare spend limits, remaining limits, usage and disabled status across keys visible to the management credential. The list defaults to the default workspace. Use `workspaceId` for an explicit workspace, `includeDisabled` for disabled keys, and `nextOffset` to request another page. A final empty page returns a null offset. The projection excludes upstream key hashes and secret fields.

The catalog, single-model and model-endpoint calls use public metadata. The `endpoint` tool argument maps to the REST `providers` filter. Prompt and completion costs are USD per million tokens. Image prices are per image. Public listings do not establish inference access for a specific key. A regular API key is still needed for separately configured inference or for explicit inspection with `keyType: "inference"`.

Earlier plugin builds registered an OpenRouter OAuth account. This bundle now registers only its native tools. Independently configured MCP servers are managed in their own profile entries. Stored OAuth grants can be removed separately if no other integration needs them.

**DeepSeek.** The catalog preserves documented optional context and output limits, modalities, reasoning levels and Anthropic Messages capabilities. The balance tool preserves availability and decimal strings separately for each reported currency. [Models](https://api-docs.deepseek.com/zh-cn/api/list-models/) · [Balance](https://api-docs.deepseek.com/zh-cn/api/get-user-balance/)

**Kimi.** Use a separately issued Admin key from a verified organization. The implemented subset covers organization metadata, account balance, daily billing totals and aggregated completion usage. Account and billing amounts stay in USD milli-cents, where 100,000 milli-cents equals 1 USD. Billing and usage accept inclusive `start` and exclusive `end` in epoch milliseconds, with `limit` from 1 to 100 and an optional `cursor`. Keep the filters unchanged across pages. Usage accepts `1m`, `1h` or `1d` buckets with maximum windows of 1, 31 and 93 days. Daily bills follow Asia/Shanghai calendar days and may be pending until the morning after the billed day. No organization mutations are exposed. [Admin API guide](https://platform.kimi.ai/docs/guide/org-admin-api)

## Capability discovery

The optional `modelProviderCapabilities` service and `@local/dsh-model-provider/capabilities` export describe all 12 native tools, fixed GET origins, credential reference names, timeouts, result limits and model capability fields. `list()`/`inspect()` return sanitized descriptions. `availability()` reads configuration and credential-service mount state without resolving secret values or making network requests; enabled runtime availability remains `unknown`, and explicit probe requests report the current no-network limitation.

Model listings preserve missing context lengths as `null` and include `supportedParameters` where available. Unknown values are never converted to zero.

## Configuration

| Field | Default | Effect |
| --- | --- | --- |
| `tools` | `true` | Register native tools for the enabled providers |
| `modelsCap` | `100` | Model catalog cap for OpenRouter and DeepSeek, from 1 to 500 |
| `deepseek` | `true` | Enable the DeepSeek tools |
| `kimiAdmin` | `true` | Enable the Kimi Admin tools |

Run `node .agents/skills/dsh-plugin-dev/scripts/verify.mjs model-provider` from the repository root. Tests use synthetic requests and credential values.
