# Agent Provider prompt example

Sources: `dsh-agent-provider/index.js`, `dsh-agent-provider/adapters/host.js`

When at least one external Agent is enabled, Agent Provider registers the Host `systemPrompt` section `agent-provider:prompt-handoff`. Empty and all-disabled configurations register no section, and composition disposal removes it. Adapter capabilities and limitations remain available through discovery.

## Prompt handoff guidance

The registered guidance is:

```text
When delegating to subagent_codex or subagent_kimi, write any structured handoff directly into the tool prompt argument; adapters forward prompt verbatim.
When structure helps, use these fields in order: work_id, role, objective, allowed_files, relevant_references, current_state, verified_evidence, constraints, acceptance, next_action, output_contract.
Include only task-needed values and accessible evidence references; keep ordinary prompts unchanged when no handoff is needed.
Keep Routing's exact descriptionPrefix in the tool description, never in the handoff or other routing parameters.
Use the existing caller cwd and task-relevant path citations instead of project trees or full parent history. Do not assume shared history or continuation; external calls remain one-shot under the same parent.
```

In tool calls, `description` starts with Routing's exact `descriptionPrefix`, followed by one space and a short task label. The child receives only the task prompt without shared parent conversation history or continuation/resume; it runs once under the caller `cwd` and delivers final completion to the same parent Session. `allowed_files` bounds scope rather than granting permission, and the handoff convention neither enables disabled Agents nor overrides Host or adapter authorization. The lead owns selection and construction of the handoff. Agent Provider performs no automatic parent Session, Context, Memory or filesystem reads and adds no tool arguments.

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
