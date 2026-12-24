# Conversation: plan with DeepSeek Pro, implement with DeepSeek Flash

This example shows how Model Routing, Context, and the lead agent coordinate a two-phase task: architecture planning with a frontier model, then scoped implementation with a cheaper model.

## Participants

- **User** — requests a small feature.
- **Lead agent** — orchestrates phases and calls `select_subagent_model` before each delegation.
- **Model Routing** — recommends `deepseek/deepseek-pro` for planning and `deepseek/deepseek-flash` for implementation.
- **Context** — keeps the parent session within budget by measuring pressure before each phase.

## Flow

### 1. User request

```text
User: Add a `--dry-run` flag to the release script so I can preview the checks without executing them.
```

### 2. Lead agent selects a planning model

The lead agent recognizes this as a multi-step task and calls the Routing selector with a planning task class.

```json
{
  "tool": "select_subagent_model",
  "arguments": {
    "task": "plan",
    "summary": "Plan adding a --dry-run flag to scripts/release-matrix.mjs",
    "budget": { "input": 4000, "output": 2000 },
    "tools": true,
    "localOnly": false
  }
}
```

Model Routing returns a frontier recommendation:

```json
{
  "route": { "provider": "deepseek", "model": "deepseek-pro" },
  "agentRoute": null,
  "descriptionPrefix": "[route-7c9f2a1b-...]",
  "reason": "tier-frontier-planning"
}
```

The lead agent starts the planning child with the exact prefix:

```text
Lead → subagent (deepseek-pro): [route-7c9f2a1b-...] Plan --dry-run flag for release script
```

### 3. Planning child returns a bounded plan

```text
Plan:
1. Add `--dry-run` CLI flag parsing in scripts/release-matrix.mjs.
2. When dry-run is true, enumerate the same checks but skip subprocess execution.
3. Print the planned commands and exit 0.
4. Add a focused test in scripts/release-matrix.test.mjs.
```

### 4. Lead agent selects an implementation model

With the plan approved by the user, the lead agent asks Routing for a cheaper implementation model.

```json
{
  "tool": "select_subagent_model",
  "arguments": {
    "task": "edit",
    "summary": "Implement --dry-run flag in scripts/release-matrix.mjs with tests",
    "budget": { "input": 6000, "output": 4000 },
    "tools": true,
    "localOnly": false,
    "taskModel": "deepseek/deepseek-flash"
  }
}
```

Model Routing pins the requested model because it is eligible for edits:

```json
{
  "route": { "provider": "deepseek", "model": "deepseek-flash" },
  "agentRoute": null,
  "descriptionPrefix": "[route-9e4b8c2d-...]",
  "reason": "task-model-pin"
}
```

### 5. Implementation child executes the plan

```text
Lead → subagent (deepseek-flash): [route-9e4b8c2d-...] Implement --dry-run per plan
```

The child edits only the allowed files, runs the focused test, and reports the result.

### 6. Context pressure check between phases

Before starting the implementation phase, the lead agent can optionally call `context_status` to verify the parent session has enough remaining budget for the plan handoff and the child's final report. If pressure is high, the lead keeps the handoff concise and omits redundant file contents.

## Coordination points

- **Model Routing** owns model eligibility and selection; the lead agent never picks a model directly.
- **Context** owns pressure measurement; the lead agent uses it to decide handoff size.
- The **lead agent** owns phase ordering, user confirmation, and passing the exact `descriptionPrefix` to each child.
- Each child owns its scoped edits and focused verification.
