# Agent Provider prompt example

Sources: `dsh-agent-provider/index.js`, `dsh-agent-provider/adapters/host.js`

When at least one external Agent is enabled, Agent Provider registers the Host `systemPrompt` section `agent-provider:prompt-handoff`. Empty and all-disabled configurations register no section, and composition disposal removes it. Adapter capabilities and limitations remain available through discovery.

## Prompt handoff guidance

The registered guidance is:

```text
When delegating to subagent_codex or subagent_kimi, write any structured handoff directly into the tool prompt argument; adapters forward prompt verbatim.
Use these headings in order when a handoff needs structure: Objective, Relevant files, Current state, Constraints, Acceptance, then Task.
Include only task-needed information and keep ordinary prompts unchanged when no handoff is needed.
Keep Routing's exact descriptionPrefix in the tool description (followed by a space and a short task label), never moved into the handoff.
Rely on the existing caller cwd and cite task-relevant file paths rather than serializing project trees or full parent history; external calls are one-shot and run to completion under the same parent.
```

The lead owns selection and construction of the handoff. Agent Provider performs no automatic parent Session, Context, Memory or filesystem reads and adds no tool arguments.

## Adapter limitation strings

These strings describe what each adapter supports and are surfaced to the Host and calling agent:

### Codex adapter limitations

```text
text-only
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

The prompt section gives the lead a compact handoff convention, while structured capability metadata communicates runtime constraints. A calling agent should use `list_available_agents` to discover those capabilities before selecting an external agent.
