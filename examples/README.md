# Example prompts and conversations

These examples collect source-managed prompt fragments and end-to-end interaction flows used across the DSH plugin ecosystem.
They serve as references for the prompt-optimization direction and for understanding how components coordinate; they do not authorize runtime adoption or inference.

## Registry example

- `prompt-registry-v1.json` — a complete registry following the [PROMPT-01 offline registry contract](../scripts/prompt-eval/registry.mjs), with bilingual task templates, model profiles, and task-model overrides.

A registry has a top-level `revision` plus three collections:

- **templates**: task-scoped guidance fragments keyed by `task` / `locale` / `baseline` / `contract`.
- **profiles**: endpoint-scoped presentation style (`concise` or `direct`).
- **overrides**: optional task + endpoint + profile combination that replaces the profile presentation for that binding.

Load it with `compileRegistry` from `scripts/prompt-eval/registry.mjs`; see `scripts/prompt-eval/registry.test.mjs` for runnable examples.

## Component prompt examples

The `components/` directory captures the actual prompt text each plugin registers through the Host `systemPrompt` service or exposes as capability metadata:

- `components/model-routing.md` — delegation guidance for `select_subagent_model` and Agent-aware routing.
- `components/memory.md` — durable-memory contract, scope rules, and configuration-dependent lines.
- `components/airtable.md` — dynamic Airtable MCP connection-state guidance and usage limits.
- `components/agent-provider.md` — conditional prompt-handoff guidance plus adapter capability descriptions and limitations.

## Conversation examples

The `conversations/` directory shows how the lead agent, Model Routing, Memory, Agent Provider, and Context coordinate in typical workflows:

- `conversations/intelligence-task.md` — an owner runs simple (`DIRECT`) and research/multi-Agent DAG tasks through static or programmatic composition, uses strict start/resume/retry/repair/reverify/reconcile/restart controls, explicit cross-session Memory with locality keyword fallback, verified artifact reuse, result paging, active token/cost budgets, and owner routes plus local health/recovery/backup/restore commands.
- `conversations/plan-and-implement.md` — DeepSeek Pro plans, DeepSeek Flash implements; Routing selects each model and Context checks pressure between phases.
- `conversations/memory-assisted-workflow.md` — a project convention is saved in one session and recalled in a fresh session before a scoped edit.
- `conversations/external-agent-delegation.md` — after explicit default-disabled opt-in, the lead runs `list_available_agents` → strict `select_subagent_model` → `subagent_codex` or `subagent_kimi` → same-parent/workspace final completion, with no-route/denial stops, unknown actual model/usage/cost, and clean opt-out.
