# My DSH Plugin

A collection of local plugins for DeepSeek Harness (DSH), providing extended functionality and tool integrations.

See [Workflow governance](docs/plugins/workflow-governance.md) for execution budgets, session usage, checkpoint recovery and routing advice.

[Context](dsh-context/README.md) measures input pressure, previews savings and supports authorized reads of retained tool results. The [native engine](docs/plugins/native-compression-engine.md) is a proposed extension.

See the [development roadmap](docs/roadmap.md) for priorities and release gates.

Current Desktop baseline: **DSH 0.3.0-rc.2**. See [compatibility and acceptance](docs/plugins/implementation.md) for the tested versions and remaining host checks.

## Local Plugins

| Plugin | Package | Version | Install source |
|---|---|---|---|
| Airtable MCP | `@local/dsh-airtable` | 1.0.1 | local `link:` |
| OpenRouter | `@local/dsh-openrouter` | 1.1.0 | local `link:` |
| Memory | `@local/dsh-plugin-memory` | 0.1.0 | local `link:` |
| Model Routing | `@local/dsh-model-routing` | 0.1.0 | local `link:` |
| Observability | `@local/dsh-observability` | 0.1.0 | local `link:` |
| Context | `@local/dsh-context` | 0.1.0 | local `link:` (optional) |

### 1. @local/dsh-airtable

**Description**: Airtable MCP server connector that allows agents to read and manipulate Airtable data through the `mcp__airtable__*` tool namespace.

**Capabilities**:
- Search and analyze data across bases, tables, and views
- Create and update records (batch create up to 10 records per request)
- List workspaces and create bases (`list_workspaces`, `create_base`)
- Read Airtable Interfaces (including interface-only permission page layouts)
- Create and edit interfaces, interface pages, record detail pages, custom elements, and forms; submit forms
- Handle automations: inspect automations, create/update draft automations, delete inactive automations

**Usage**:
1. Open **Plugins** → **Airtable MCP**
2. Click **Connect Airtable** to start the browser OAuth flow
3. Select workspaces, bases, or interfaces to grant access

**Configuration Options**:
| Field | Default | Description |
|---|---|---|
| `url` | `"https://mcp.airtable.com/mcp"` | Streamable HTTP endpoint for Airtable MCP server |
| `toolLoading` | `"on-demand"` | `"on-demand"` (load tools via `mcp__airtable__load_tools`) or `"eager"` (pre-register all tools) |
| `tokenCredential` | `undefined` | Optional credential name for `Authorization: Bearer ${credential:<name>}` |
| `clientId` | `undefined` | Optional pre-registered OAuth client ID; omit to use Airtable Dynamic Client Registration (DCR) |
| `scope` | `undefined` | Optional OAuth scope override |

---

### 2. @local/dsh-openrouter

**Description**: OpenRouter MCP server connector, plus native read-only account tools using OpenRouter API key.

**Capabilities**:

#### MCP Tools (`mcp__openrouter__*` namespace):
- **Models and Pricing**: Search live catalog (`list-models`), read full details of single models (`get-model`), see which providers serve a model with price/latency/throughput (`list-model-endpoints`), browse image models, list routing providers
- **Account Info**: Remaining credits (`get-credits`) and cost/token count/provider for specific generations (`get-generation`)
- **Rankings and Benchmarks**: Daily model rankings by token volume (`list-daily-model-rankings`), app traffic rankings (`list-app-rankings`), third-party quality scores (`list-benchmarks`), task classifications (`list-task-classifications`)
- **Documentation Search** (`search-docs`) and connection health check (`ping`)
- **Test Messages and Images**: `send-message` (supports `:online` / `:nitro` / `:floor` / `free` suffixes) and `generate-image` (**billable operation**)

#### Native Account Tools:
| Tool | Endpoint | Returns |
|---|---|---|
| `openrouter_check_credits` | `GET /credits` | Total credits purchased, total usage, remaining balance |
| `openrouter_check_key` | `GET /key` | Key label, usage, spend limit and remaining, free-tier and disabled flags |
| `openrouter_list_models` | `GET /models` | Up to 100 models: id, name, context length, prompt/completion prices, top provider |
| `openrouter_get_model` | `GET /models/{author}/{slug}` | Single model description, context, architecture, pricing, first 20 endpoints |
| `openrouter_get_model_endpoints` | `GET /models/{author}/{slug}/endpoints` | Up to 100 endpoints: provider, status, pricing, quantization, supported parameters |

**Usage**:
1. Open **Plugins** → **OpenRouter MCP**
2. Click **Connect OpenRouter** to start the browser OAuth flow
3. Approve the consent page

**Configuration Options**:
| Field | Default | Description |
|---|---|---|
| `url` | `"https://mcp.openrouter.ai/mcp"` | Streamable HTTP endpoint for OpenRouter MCP server |
| `toolLoading` | `"on-demand"` | `"on-demand"` or `"eager"` |
| `tools` | `true` | Register native account tools; set to `false` to disable them |
| `modelsCap` | `100` | Maximum number of models returned by `openrouter_list_models` (1–500) |
| `clientId` | `undefined` | Optional pre-registered OAuth client ID |
| `scope` | `undefined` | Optional OAuth scope override |

---

### 3. @local/dsh-plugin-memory

Save project decisions and preferences, pin durable rules and inspect recalled evidence. The [Memory guide](docs/plugins/memory.md) covers visibility, storage, manual and automatic actions, history and troubleshooting.

### 4. @local/dsh-context

[Context](dsh-context/README.md) estimates session pressure using the native token meter. The default `observe` mode leaves history unchanged. Use `context_status` for the current budget and `shadow` to preview potential savings. The legacy `prune` setting falls back to read-only preview and enables `context_read` for owned original results. For [read-only recovery](dsh-context/README.md#read-only-recovery), use `observe` with `allowRecovery: true`.

Open **Conversation → Context** for the [read-only view](docs/plugins/context-ui.md). The [target architecture](docs/plugins/architecture.md#native-compression-architecture) uses one native engine per effective preset. The external reference is only an optional offline comparison.

---

### 5. @local/dsh-model-routing

Call `select_subagent_model` before dispatch. The bundled shadow configuration returns a V1 recommendation and records a V2 comparison. See [Model Routing](docs/plugins/model-routing.md) for task bindings, locality checks, feedback and replay.

### 6. @local/dsh-observability

Inspect session usage, costs, retries and child activity in Desktop. See [Observability](docs/plugins/observability.md) for capture settings and [Workflow governance](docs/plugins/workflow-governance.md) for budgets and recovery.

## Official Experimental Plugins

The following plugins can be enabled from the **Plugins** page:

| Plugin Name | Description |
|---|---|
| Developer tools | Troubleshooting tools: view Session log, Statistics tab, and Chrome DevTools |
| Voice input | Local voice input (SenseVoice transcription) |
| Auto authorization review | Automatic authorization review: model checks before each tool call |
| Machine translation of reasoning | Reasoning translation: translate expanded thinking lines into selected language |
| DSH badge skill | Let agents add "powered by dsh" badges in documentation |
| Ralph loops | Automatically loop execution until objective completes or encounters blockage |
| Conversation-following titles | Update session title based on all user messages |
| Persistent terminals | Long-running processes running in sidebar tabs |
| LiveShare Session Sharing | Share current session to colleagues, who can drive it in browser |
| Session search | Search early sessions to answer historical questions |
| Git worktrees | Create independent Git worktrees for new branches |
| Computer use | Allow agents to directly control your computer applications |
| Timeline | Task tree and real-time progress tracking in long sessions |
| Custom plugin indexes | Custom plugin indexes: Discover tab to browse and install plugins |
| Change requests & worktrees | Change request management for GitHub PRs and GitLab MRs |
| DeepSeek chat import | Import DeepSeek website chat export ZIP files |

## Plugin Management

Use the `plugin_manager` tool to manage plugins:

```javascript
// List all plugins
plugin_manager({ action: "list_plugins" })

// List all bundles
plugin_manager({ action: "list_bundles" })

// Enable/disable plugin
plugin_manager({
  action: "set_plugin",
  target: "<plugin-entry-id>",
  enabled: true/false
})

// Install bundle
plugin_manager({
  action: "install_bundle",
  target: "<bundle-spec>"
})

// Remove bundle
plugin_manager({
  action: "remove_bundle",
  target: "<bundle-name>"
})
```

## Development Notes

Start with the [handbook](docs/README.md) and [development and verification guide](docs/development.md). Check the effective Desktop profile against the package bundle before diagnosing a missing tool or route.

## Reference Documentation

- [Airtable Plugin Details](./dsh-airtable/README.md)
- [OpenRouter Plugin Details](./dsh-openrouter/README.md)
- [Memory Plugin Architecture](docs/plugins/memory.md)
- [Model Routing](./dsh-model-routing/README.md) · [Implementation guide](docs/plugins/model-routing.md)
- [Observability](./dsh-observability/README.md) · [Implementation guide](docs/plugins/observability.md)
