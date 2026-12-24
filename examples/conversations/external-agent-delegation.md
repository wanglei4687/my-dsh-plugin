# Conversation: external Agent delegation through Agent Provider

This example shows how Model Routing, Agent Provider, and the Host-native subagent tools coordinate a one-shot external delegation.

## Participants

- **User** — asks for a code review using an external agent.
- **Lead agent** — calls `list_available_agents` and `select_subagent_model`.
- **Agent Provider** — exposes enabled Codex and Kimi ACP descriptors and their limitations.
- **Model Routing** — returns an `agentRoute` with the Host-native tool name and dispatch provider.
- **Host subagent tool** — owns activation, workspace binding, and final result delivery.

## Flow

### 1. User request

```text
User: Have Codex review the changes in dsh-context/engine/search.js for correctness.
```

### 2. Lead agent discovers available agents

```json
{ "tool": "list_available_agents", "arguments": {} }
```

Agent Provider returns enabled descriptors:

```json
{
  "agents": [
    {
      "id": "codex",
      "runtime": "codex",
      "enabled": true,
      "provider": "codex-native",
      "toolName": "subagent_codex",
      "staticModel": null,
      "capabilities": { "content": { "text": true }, "operations": { "submit": "supported", "finalResult": "supported" } },
      "limitations": ["text-only", "no-resume", "no-per-call-model-or-effort"]
    },
    {
      "id": "kimi-acp",
      "runtime": "kimi-acp",
      "enabled": true,
      "provider": "kimi-acp-native",
      "toolName": "subagent_kimi",
      "staticModel": null,
      "capabilities": { "content": { "text": true }, "operations": { "submit": "supported", "finalResult": "supported" } },
      "limitations": ["Generic ACP accepts text prompts and returns final text only.", "no-resume"]
    }
  ]
}
```

### 3. Lead agent requests an external route

```json
{
  "tool": "select_subagent_model",
  "arguments": {
    "task": "review",
    "summary": "Review dsh-context/engine/search.js for correctness",
    "budget": { "input": 5000, "output": 2000 },
    "tools": true,
    "strictAgent": "codex"
  }
}
```

Model Routing validates that Codex is enabled and supports the request, then returns an `agentRoute`:

```json
{
  "route": null,
  "agentRoute": {
    "agentId": "codex",
    "providerId": "codex",
    "provider": "codex-native",
    "toolName": "subagent_codex",
    "runtime": "codex",
    "model": null,
    "modelSource": "native-default",
    "staticModel": null
  },
  "descriptionPrefix": "[route-b2c8f4a1-...]"
}
```

### 4. Lead agent calls the Host-native tool

The lead agent must use the returned `toolName` and dispatch `provider`, not an LLM endpoint:

```json
{
  "tool": "subagent_codex",
  "arguments": {
    "description": "[route-b2c8f4a1-...] Review dsh-context/engine/search.js",
    "prompt": "Review the changes in dsh-context/engine/search.js for correctness. Focus on authorization boundaries and native session query reuse.",
    "workspace": "/Users/lei/my-dsh-plugin"
  }
}
```

The Host acknowledges activation and later delivers the final text in the same parent session.

### 5. Final result

```text
Codex: The native readEvent/readSurface path preserves owner checks. No P0/P1 findings.
```

The lead agent reports the result to the user. Because Codex is one-shot, the lead does not attempt resume or per-call model overrides.

## Coordination points

- **Agent Provider** owns adapter discovery and limitation metadata; it never executes a run.
- **Model Routing** owns the external recommendation and returns `agentRoute` separately from `route`.
- The **Host subagent tool** owns activation, workspace, and final result delivery.
- The **lead agent** must call the returned `toolName` with the dispatch `provider` and stop if `agentRoute` is null.
