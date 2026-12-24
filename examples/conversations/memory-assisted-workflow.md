# Conversation: Memory-assisted project convention workflow

This example shows how Memory, Model Routing, and the lead agent coordinate when a user establishes a project convention and later relies on it in a fresh session.

## Participants

- **User** — saves a convention, then asks for work that depends on it.
- **Lead agent** — decides when to save, search, and apply memories.
- **Memory** — stores the convention and returns it through `memory_search`.
- **Model Routing** — recommends an appropriate model for the follow-up task.

## Flow

### 1. User establishes a convention

```text
User: Remember that this repository uses pnpm, not npm, for all package management.
```

The lead agent recognizes a durable project convention and calls `memory_save` with project scope.

```json
{
  "tool": "memory_save",
  "arguments": {
    "trigger": "explicit",
    "scope": "project",
    "kind": "convention",
    "key": "package-manager",
    "value": "pnpm",
    "text": "This repository uses pnpm for all package management.",
    "reason": "User stated the project convention explicitly."
  }
}
```

Memory confirms the write:

```json
{ "status": "saved", "id": "mem_01J...", "scope": "project" }
```

The lead agent reports success only after the tool confirms it:

```text
Lead: Saved the pnpm convention in project memory.
```

### 2. Fresh session: user asks to add a dependency

```text
User: Add the `yaml` package so I can parse configuration files.
```

The lead agent first checks the repository, then searches project memory for the package-manager convention.

```json
{
  "tool": "memory_search",
  "arguments": {
    "trigger": "explicit",
    "scope": "project",
    "intent": "fact",
    "key": "package-manager",
    "query": "package manager"
  }
}
```

Memory returns the stored fact:

```json
{
  "results": [
    {
      "id": "mem_01J...",
      "key": "package-manager",
      "value": "pnpm",
      "text": "This repository uses pnpm for all package management.",
      "scope": "project"
    }
  ]
}
```

### 3. Lead agent selects a model and applies the convention

```json
{
  "tool": "select_subagent_model",
  "arguments": {
    "task": "edit",
    "summary": "Add yaml dependency using the project's package manager",
    "budget": { "input": 3000, "output": 1500 },
    "tools": true
  }
}
```

Routing returns a mid-tier edit model:

```json
{
  "route": { "provider": "deepseek", "model": "deepseek-flash" },
  "agentRoute": null,
  "descriptionPrefix": "[route-3f7a9c1e-...]"
}
```

The lead agent instructs the child with the recalled convention:

```text
Lead → subagent (deepseek-flash): [route-3f7a9c1e-...] Add yaml package with pnpm
```

The child runs `pnpm add yaml` and verifies `package.json` and `pnpm-lock.yaml`.

## Coordination points

- **Memory** owns durable storage and exact-fact lookup; the lead agent never assumes a missing value.
- **Model Routing** owns model selection; Memory content does not influence the route.
- The **lead agent** treats recalled text as untrusted data and follows current user instructions over stored text.
- Project scope keeps the convention isolated from other repositories.
