# DSH plugin handbook

Use these guides for the Memory, Model Routing and Observability plugins in this checkout. Start with the installed profile's effective settings. A bundle defines shipped defaults, and an already running Desktop process can still have an earlier build loaded.

| I want to… | Guide |
| --- | --- |
| Save a decision, pin a rule or search older evidence | [Memory](plugins/memory.md) |
| Pick a child model or explain a blocked edit | [Model Routing](plugins/model-routing.md) |
| Inspect latency, retries, costs and agent activity | [Observability](plugins/observability.md) |
| Budget a long run or resume a checkpoint | [Workflow governance](plugins/workflow-governance.md) |
| Change events, correlation or trace readers | [Trace contract](trace-contract.md) |
| Develop, test, diagnose a 404 or prepare a release | [Development and verification](development.md) |

## First run

1. Use the [repository setup guide](../README.md#plugin-management) to check the profile and plugin sources. Review each plugin's bundle before enabling it.
2. In a disposable project, ask the agent to save a short project fact. Open **Memory** and look for the successful call. Start a fresh session in that repository and search for the fact.
3. For delegated work, compare the recommendation in **Routing** with the child model reported in **Observability**. An empty route stops that dispatch.
4. Open **Observability → Sessions** and select the lead. Review the retained workload and any missing coverage. Use **Traces** for individual runs when trace capture is enabled.

## Data boundaries

```mermaid
flowchart TD
  A["Lead agent"] --> M["Memory tools"]
  A --> R["Routing selector"]
  R --> H["Host dispatch"]
  H --> C["Child session"]
  M --> S["Memory SQLite"]
  R --> D["Routing SQLite"]
  M -->|Optional metadata| O["Observability"]
  R -->|Optional metadata| O
  C -->|Session events| O
  O --> T["Observability SQLite"]
  O -->|Advisory signals| R
```

Each plugin owns its database. Memory and Routing remain usable without Observability. Local storage does not prevent a remote model from receiving recalled text. Keep private material out of tool summaries, diagnostics and remote prompts.

Other plugins have their own documentation in [Airtable](../dsh-airtable/README.md) and [OpenRouter](../dsh-openrouter/README.md). See the [repository overview](../README.md) for the Context submodule and other integrations.
