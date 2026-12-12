# My DSH Plugin

A collection of local plugins for DeepSeek Harness (DSH), providing extended functionality and tool integrations.

See [Workflow governance](docs/plugins/workflow-governance.md) for execution budgets, session usage, checkpoint recovery and routing advice.

## Installed Plugins

| Plugin | Package | Version | Install source |
|---|---|---|---|
| Airtable MCP | `@local/dsh-airtable` | 1.0.1 | local `link:` |
| OpenRouter | `@local/dsh-openrouter` | 1.1.0 | local `link:` |
| Memory | `@local/dsh-plugin-memory` | 0.1.0 | local `link:` |
| Model Routing | `@local/dsh-model-routing` | 0.1.0 | local `link:` |
| Observability | `@local/dsh-observability` | 0.1.0 | local `link:` |
| billion-context | `billion-context` | 0.1.218 | published package (source: `dsh-context/` submodule) |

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

**Description**: Local memory system based on SQLite + sqlite-vec, supporting FTS5 hybrid search, Ollama embedding vectors, and archiving capabilities.

**Features**:
- **Global and Project Scopes**: Personal preferences saved in `global`, repository conventions and project decisions saved in `project`
- **Hybrid Retrieval**: By default uses RRF to merge FTS5 BM25 and vector cosine ranking
- **Tools**:
  - `memory_save`: Save durable facts (user preferences, personal info, project conventions, etc.)
  - `memory_search`: Find memories using hybrid/semantic/keyword retrieval
  - `memory_update`: Correct existing memory content
  - `memory_delete`: Delete memories
  - `memory_archive` / `memory_restore`: Manage archiving and restoration
- **Status Monitoring**: Memory Status displays database, extension, model binding, and recent vector call status

**Usage**:
- In sessions, agents automatically call these tools to remember important information and retrieve historical memories
- When manually saving memories, ensure content is self-contained and meaningful (1-512 characters)
- Add up to 8 tags per memory (each 1-32 characters)
- Write tools (`memory_save`, `memory_update`, `memory_delete`, `memory_archive`, `memory_restore`) require an explicit `trigger` (`explicit` for a direct user request, `automatic` for agent-initiated capture); omitting it fails the call instead of writing silently, so memories are only saved on a clear request

**Configuration Options**:
| Field | Default | Description |
|---|---|---|
| `databasePath` | `"~/Library/Application Support/dsh-memory/memory.sqlite3"` | SQLite database file path |
| `embedding.baseUrl` | `http://127.0.0.1:11434/v1` | Ollama-compatible embedding service endpoint |
| `embedding.model` | `qwen3-embedding:0.6b` | Embedding model name to use |
| `embedding.dimensions` | `1024` | Vector dimensions |
| `enabled` | `true` | Enable the memory plugin tools |
| `autoSave` | `false` | Allow `automatic` writes (agent-initiated, without an explicit user request) |
| `autoRecall` | `true` | Allow `automatic` searches |

**Required Services**:
- Running Ollama service (default `http://127.0.0.1:11434`)
- `qwen3-embedding:0.6b` model installed

---

### 4. billion-context

**Description**: Context compression plugin supporting small context windows (100K sufficient), 5x token reduction, single sessions lasting months (billions of tokens), and high-quality compression.

**Features**:
- Automatically compress consumed conversation ranges
- Preserve key decisions, technical details, and user intent
- Support on-demand decompression of original content
- Provide context status queries and compression suggestions

**Usage**:
- Runs automatically without manual intervention
- Check context usage via `acp_status` tool
- Manually compress consumed conversation ranges via `compress` tool
- Restore compressed content via `decompress` tool

---

### 5. @local/dsh-model-routing

**Description**: Policy-based subagent model selection with routing telemetry. Records every delegation recommendation and the model actually used, so the candidate table can be tuned against real outcomes.

**Features**:
- **Candidate table** (`routes`): declarative `provider`/`model`/`tier`/capability entries
- **Delegation V2 shadow** (`engineVersion: v2-shadow`): returns the V1 delegation recommendation while recording the V2 candidate comparison; `v2-active` enables V2 only for opted-in task classes
- **Stream shadow** (`shadow: true`): a separate auxiliary-stream control that records the hypothetical route without switching the original stream's model
- **Task-tier mapping**: `retrieval`/`format`/`summary` → `cheap`, `edit` → `mid`, `plan`/`review`/`unknown` → `frontier`
- **Delegation trace**: `delegation-recommendation → delegation-start → delegation-turn` rows link the suggested model to the child session's actual model
- **Routing page**: shows the current `policyId`, loaded candidates, and host subagent-model authorization status (marked as bypassed when `respectHostAuthorization: false`)

**Configuration Options**:
| Field | Default | Description |
|---|---|---|
| `routes` | `[]` | Candidate models: `{ provider, model, tier, tools?, images?, local?, contextWindow?, description? }` |
| `engineVersion` | `v2-shadow` in the bundle; `v1` without a configured value | Delegation selector mode; shadow returns V1 and records V2, active uses V2 for opted-in tasks |
| `shadow` | `true` | Auxiliary stream shadow only; do not confuse with delegation V2 shadow |
| `localOnly` | `false` | Only route to local models |
| `jev` | `false` | Judgment-of-efficiency-based variance (currently unused) |
| `respectHostAuthorization` | `true` | `false` = selector uses only the configured routes (single-point configuration); `true` = intersect with the host subagent-model allow-list |
| `databasePath` | `~/.dsh/dsh-model-routing/routing.sqlite3` | SQLite routing-event log |

---

### 6. @local/dsh-observability

**Description**: Local session diagnostics. Observes the durable session event feed and records a whitelisted scalar subset of turn/step/model/tool/error/subagent telemetry into a local SQLite database (WAL mode, `node:sqlite`).

**Features**:
- Owner-only HTTP routes: `GET /observability/overview` (turn/attempt/token/cost/latency stats), `GET /observability/timeline` (per-session span timeline with cross-span links), `GET /observability/status` (writer queue/drop/retention)
- Cost estimation from configured `pricing` rates when the provider reports no explicit charge

**Configuration Options**:
| Field | Default | Description |
|---|---|---|
| `enabled` | `true` | Disable the whole plugin with `false` |
| `databasePath` | `~/.dsh/dsh-observability/observability.sqlite3` | SQLite path |
| `retentionDays` | `30` | Completed-turn retention |
| `pricing` | pre-filled (see below) | Per-1M-token rates: `{ provider, model, currency, effectiveFrom, input, output, cacheRead?, cacheWrite? }` |

The bundled patch ships one configured `pricing` entry, effective `2026-12-06` (USD per 1M tokens): `deepseek-official/deepseek-v4-pro` (input `1.32`, cache read `0.044`, output `3.96`). The unused legacy Kimi entry has been removed. Other models, including Kimi K3.1, have no bundled price estimate; cost remains unknown unless a provider-reported charge is available. See [Observability details](./dsh-observability/README.md#configured-pricing).

---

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

- All local plugins follow the DSH 0.2.3-alpha.2 plugin protocol
- Plugins are installed and configured via `cordis.patch.yml` configuration files
- Each plugin has its own `package.json` and source code structure
- See the [documentation index](docs/README.md) for regression commands.

## Reference Documentation

- [Airtable Plugin Details](./dsh-airtable/README.md)
- [OpenRouter Plugin Details](./dsh-openrouter/README.md)
- [Memory Plugin Architecture](docs/plugins/memory.md)
- [Model Routing](./dsh-model-routing/README.md) · [Implementation guide](docs/plugins/model-routing.md)
- [Observability](./dsh-observability/README.md) · [Implementation guide](docs/plugins/observability.md)
