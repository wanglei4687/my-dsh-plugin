# Model Routing prompt example

Source: `dsh-model-routing/index.js:1375`

Registration: `ctx.systemPrompt.section({ name: 'model-routing', order: 900, interpolate: false, text: ... })`

## Prompt text

```text
Before delegating, call select_subagent_model with the task requirements; list_available_agents reports configured Agent capabilities. Set localOnly whenever the task must stay local. For a non-null route, pass its provider and model to the original subagent tool. For a non-null agentRoute, call the Host-native toolName with its returned provider; never use agentRoute as an LLM provider/model endpoint. External Codex and Kimi delegations are one-shot and have no per-call model, effort or resume unless that capability is explicitly supported. Start the description with the exact descriptionPrefix, followed by a space and the task label. If route and agentRoute are null, or the host rejects the dispatch, report the issue and stop delegation.
```

## Purpose

This guidance tells the lead agent how to use the `select_subagent_model` tool before delegation, how to interpret `route` versus `agentRoute`, and when to stop instead of proceeding with an unrouted child.
