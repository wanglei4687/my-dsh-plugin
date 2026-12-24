# Agent Provider prompt example

Source: `dsh-agent-provider/adapters/host.js`

Agent Provider does not inject a `systemPrompt` section. Instead, it exposes capability descriptions and limitations that the Host uses when composing agent tools.

## Adapter limitation strings

These strings describe what each adapter supports and are surfaced to the Host and calling agent:

### Codex adapter limitations

```text
text-only
instance-static-or-default-model
no-per-call-model-or-effort
no-resume
no-structured-events
no-usage-or-cost
fresh-ephemeral-thread-per-run
```

### Host adapter limitations

```text
host-owned-execution
```

### Kimi adapter limitations

```text
Generic ACP accepts text prompts and returns final text only.
Explicit model, resume, structured events, usage and cost are unsupported.
The selected model is null for a native default unless staticModel is configured.
```

## Purpose

Rather than a static system-prompt fragment, Agent Provider communicates constraints through structured capability metadata. A calling agent should use `list_available_agents` to discover these capabilities before selecting an external agent.
