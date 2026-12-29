# My DSH Plugin

A collection of local plugins for DeepSeek Harness (DSH), providing extended functionality and tool integrations.

See [Workflow governance](docs/plugins/operations.md#workflow-governance) for execution budgets, session usage, checkpoint recovery and routing advice.

[Context](dsh-context/README.md) measures input pressure, previews savings and supports authorized reads of retained tool results. The [native engine](docs/plugins/native-compression-engine.md) is a proposed extension.

See the [development roadmap](docs/roadmap.md) for priorities and release gates.

See the [current Desktop baseline and compatibility evidence](docs/plugins/implementation.md#current-baseline) for the verification target, tested versions, and remaining host checks.

## Local Plugins

| Plugin | Package | Version | Install source |
|---|---|---|---|
| Airtable MCP | `@local/dsh-airtable` | 1.0.1 | local `link:` |
| Model Provider | `@local/dsh-model-provider` | 1.1.0 | local `link:` |
| Memory | `@local/dsh-plugin-memory` | 0.1.0 | local `link:` |
| Model Routing | `@local/dsh-model-routing` | 0.1.0 | local `link:` |
| Observability | `@local/dsh-observability` | 0.1.0 | local `link:` |
| Context | `@local/dsh-context` | 0.1.0 | local `link:` (optional) |
| Agent Provider | `@local/dsh-agent-provider` | 0.1.0 | local `link:` (optional) |
| Agent Graph | `@local/dsh-agent-graph` | 0.1.0 | local `link:` (optional, disabled) |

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

### 2. Model Provider

The bundle provides native OpenRouter account, key and model reads, DeepSeek model and balance reads, and Kimi Admin organization, billing and usage reads. OpenRouter account and key inventory use `OPENROUTER_MANAGEMENT_KEY`. OpenRouter model metadata comes from the public catalog. See the [Model Provider guide](dsh-model-provider/README.md) for tool names and credential requirements.

---

### 3. @local/dsh-plugin-memory

Save project decisions and preferences, pin durable rules and inspect recalled evidence. The [Memory guide](docs/plugins/operations.md#memory) covers visibility, storage, manual and automatic actions, history and troubleshooting.

### 4. @local/dsh-context

[Context](dsh-context/README.md) estimates session pressure using the native token meter. The default `observe` mode leaves history unchanged. Use `context_status` for the current budget and `shadow` to preview potential savings. The legacy `prune` setting falls back to read-only preview and enables `context_read` for owned original results. For [read-only recovery](dsh-context/README.md#read-only-recovery), use `observe` with `allowRecovery: true`.

The [target architecture](docs/plugins/architecture.md#native-compression-architecture) uses one native engine per effective preset. The external reference is only an optional offline comparison.

---

### 5. @local/dsh-model-routing

Call `select_subagent_model` before dispatch. The bundled shadow configuration returns a V1 recommendation and records a V2 comparison. See [Model Routing](docs/plugins/operations.md#model-routing) for task bindings, locality checks, feedback and replay.

### 6. @local/dsh-observability

See [Observability](docs/plugins/operations.md#observability) for capture settings and [Workflow governance](docs/plugins/operations.md#workflow-governance) for budgets and recovery.

### 7. @local/dsh-agent-provider

Compose the native Codex and Kimi ACP providers, capability discovery and authorized one-shot execution. External agents and execution evidence are disabled by default. See [external agent routing and execution](docs/plugins/operations.md#external-agent-routing-and-execution) for opt-in configuration, selector prompts and lifecycle limits.

### 8. @local/dsh-agent-graph

Run managed intelligence tasks or explicit static/dynamic Graphs of existing Agent Loops with deterministic scheduling, verified outputs/artifact references, active token/cost budgets, strict task controls and recovery. The plugin is disabled by default; enable static `apply` with `enabled: true` and an absolute `databasePath` (plus a live `sessionId` for Agent execution), or compose programmatically with trusted hooks. See the [plugin guide](dsh-agent-graph/README.md), [Intelligence Platform operations](docs/plugins/operations.md#intelligence-platform), [task conversation example](examples/conversations/intelligence-task.md) and [design](docs/plugins/agent-graph-design.md).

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
- [Model Provider Plugin Details](./dsh-model-provider/README.md)
- [Memory Plugin Architecture](docs/plugins/operations.md#memory)
- [Model Routing](./dsh-model-routing/README.md) · [Implementation guide](docs/plugins/operations.md#model-routing)
- [Observability](./dsh-observability/README.md) · [Implementation guide](docs/plugins/operations.md#observability)
- [Agent Provider](./dsh-agent-provider/README.md) · [External agent operations](docs/plugins/operations.md#external-agent-routing-and-execution)
- [Agent Graph](./dsh-agent-graph/README.md) · [Intelligence Platform operations](docs/plugins/operations.md#intelligence-platform)
