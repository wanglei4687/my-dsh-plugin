# Conversation: external Agent delegation through Agent Provider

This example shows the verified one-shot flow: Host-native `list_available_agents` discovery, strict Model Routing selection, dispatch through `subagent_codex` or `subagent_kimi`, and final completion in the same parent Session and caller workspace.

The tool names, argument names and field meanings come from current source and tests. All identifiers, model names, paths and responses below are synthetic, and abbreviated or representative outputs are illustrative rather than an executed transcript. VAL-01 executed the original one-shot flow against disposable loopback runtimes in the installed Host SDK; AGENT-HANDOFF-01 adds exact multiline/Unicode handoff delivery assertions for both runtimes. Neither used a real account or paid endpoint. See [VAL-01 evidence](../../docs/plugins/implementation.md#val-01-external-agent-offline-acceptance--24-december-2026), [prompt-handoff evidence](../../docs/plugins/implementation.md#agent-handoff-01-external-agent-prompt-handoff--24-december-2026) and [external agent operations](../../docs/plugins/operations.md#external-agent-routing-and-execution).

## Prerequisites and defaults

External Agents are opt-in; Kimi Code remains disabled by default:

- Agent Provider `agents.codex.enabled` ships as `true` and `agents["kimi-code"].enabled` as `false`. While an entry is disabled, neither native provider nor external process starts and its `subagent_*` tool remains unregistered.
- Model Routing `agents[].enabled` ships as `true` for `codex` and `false` for `kimi-code` (the shipped Kimi Routing ID; its Agent Provider `providerId` is `kimi-code`). Enable matching Routing entries only alongside the Agent Provider entries and Host-native tool bindings.
- For Kimi ACP, opt-in also requires two distinct absolute isolated `HOME` and `KIMI_CODE_HOME` directories matching explicit `homeAuthorization`; Kimi permission mode is fixed to `reject`. Codex permission mode is fixed to `never`.
- Observability `agentExecution.enabled` defaults to `false` and is optional. External selection and dispatch work without it.

Both external Host tools are configured with model selection and model discovery disabled. Their parameters are `description` (required) and `prompt` (required), plus optional `name`; they do **not** accept `workspace`, `model`, `provider` or `reasoning_effort` tool arguments.

## Participants

- **User** — asks for a review and supplies the target repository workspace.
- **Lead agent** — discovers Agents, requests a strict selection, verifies the route, and calls only the returned Host-native tool.
- **Agent Provider** — supplies advisory descriptors and limitations; it never executes a run.
- **Model Routing** — selects an authorized Agent and records a recommendation; it never dispatches the child itself.
- **Host subagent tool and native provider** — own workspace binding, external process/run lifecycle, activation acknowledgement and final completion delivery.

## Flow

### 1. Set the parent workspace

The user starts or switches the parent Session to a synthetic workspace such as `/workspace/project-a` through the Host Session working-directory control (for example, the Host `session/working-directory/set` operation in an in-process SDK harness). The Host binds the external child to that caller workspace.

Do not pass a filesystem path to `subagent_codex` or `subagent_kimi`. The selector's optional `workspace` argument narrows selection to an already configured workspace ID in `capabilities.workspaces`; this minimum flow omits it.

### 2. Discover configured Agents

```json
{ "tool": "list_available_agents", "arguments": {} }
```

`list_available_agents` takes an empty object and returns `{ "agents": [...] }`. The excerpt below shows illustrative enabled external rows after the opt-in above; native `dsh`, unrelated response fields and some nested capability/limitation entries are omitted:

```json
{
  "agents": [
    {
      "id": "codex",
      "aliases": [],
      "runtime": "codex",
      "enabled": true,
      "providerId": "codex",
      "provider": "codex-native",
      "toolName": "subagent_codex",
      "advisory": true,
      "staticModel": null,
      "discovery": "available",
      "execution": "requires-adapter-authorization",
      "capabilities": {
        "content": { "text": true, "image": false, "resource": false },
        "operations": {
          "submit": "supported",
          "finalResult": "supported",
          "explicitModel": "unsupported",
          "resume": "unsupported",
          "usage": "unsupported",
          "cost": "unsupported"
        },
        "inferenceLocation": "remote"
      },
      "limitations": ["text-only", "host-owned-execution", "one-shot", "no-resume"]
    },
    {
      "id": "kimi-code",
      "aliases": [],
      "runtime": "acp",
      "enabled": true,
      "providerId": "kimi-code",
      "provider": "kimi-acp-native",
      "toolName": "subagent_kimi",
      "advisory": true,
      "staticModel": null,
      "discovery": "available",
      "execution": "requires-adapter-authorization",
      "capabilities": {
        "content": { "text": true, "image": false, "resource": false },
        "operations": {
          "submit": "supported",
          "finalResult": "supported",
          "explicitModel": "unsupported",
          "resume": "unsupported",
          "usage": "unsupported",
          "cost": "unsupported"
        },
        "inferenceLocation": "remote"
      },
      "limitations": ["host-owned-execution", "one-shot", "resume-unsupported"]
    }
  ]
}
```

Discovery is advisory and grants no execution authorization. `execution: "requires-adapter-authorization"` is legacy readiness metadata for an enabled Host-bound adapter, not an `agentExecution` service. While an external entry is disabled, its rows report `enabled: false`, `discovery: "disabled"`, `execution: "disabled"` and `agent-disabled` in `limitations`.

### 3. Request a strict external selection

Call `select_subagent_model` with its six required fields (`task`, `summary`, `tokens`, `tools`, `images`, `localOnly`) plus `strictAgent`. `tokens` is one positive combined input-plus-output integer budget; `budget` is not a valid selector field.

```json
{
  "tool": "select_subagent_model",
  "arguments": {
    "task": "review",
    "summary": "Review the workspace search module for authorization bugs",
    "tokens": 8192,
    "tools": false,
    "images": false,
    "localOnly": false,
    "strictAgent": "codex"
  }
}
```

Illustrative selected fields for a native-default static model (other advisory and persistence fields are omitted):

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
    "modelSource": "runtime-default",
    "staticModel": null,
    "revision": "default"
  },
  "selectedAgent": "codex",
  "selectedModel": null,
  "recommendationId": "00000000-0000-4000-8000-000000000001",
  "descriptionPrefix": "[route-00000000-0000-4000-8000-000000000001]"
}
```

For Kimi instead of Codex, repeat the same call with `"task": "plan"` and `"strictAgent": "kimi-code"`. A matching selection has `agentRoute.agentId: "kimi-code"`, `providerId: "kimi-code"`, `provider: "kimi-acp-native"`, `toolName: "subagent_kimi"` and `runtime: "acp"`.

`strictAgent` is exact-or-null. If Codex is still disabled, unavailable, unauthorized or fails a hard constraint, Routing returns no selection and substitutes no other Agent. For example, the relevant failure fields look like this (illustrative excerpt; `descriptionPrefix` is absent):

```json
{ "route": null, "agentRoute": null, "selectedAgent": null, "recommendationId": null, "reason": "agent-disabled" }
```

A strict model or effort request that the static runtime cannot support (for example, `strictModel` on a fixed-only external adapter or `reasoningEffort: "high"`) also returns null `route` and `agentRoute` with no external process activity. Stop on null selection, configured denial (`reason: "unauthorized"` or `"operation-denied"`) or any later Host rejection. Never substitute native `dsh` or Kimi for a denied Codex request, and never pass `model`, `provider` or `reasoning_effort` to the external Host tool.

### 4. Dispatch the returned Host-native tool

Call only the returned `agentRoute.toolName`, with `description` set to the returned exact `descriptionPrefix`, one space, and a short 3–5 word label. Put the complete self-contained task in `prompt` because external calls are one-shot and cannot resume or continue. When structure helps, use Agent Provider's ordered prompt-handoff fields: `work_id`, `role`, `objective`, `allowed_files`, `relevant_references`, `current_state`, `verified_evidence`, `constraints`, `acceptance`, `next_action`, `output_contract`. The synthetic read-only review prompt below is illustrative; its `allowed_files` value is empty/read-only and executable provider, model and effort settings stay outside the prompt content.

```json
{
  "tool": "subagent_codex",
  "arguments": {
    "description": "[route-00000000-0000-4000-8000-000000000001] Review search module",
    "prompt": "work_id: review-search-scope-1\nrole: review\nobjective: Review owner and project-scope checks in the workspace search module for authorization bugs.\nallowed_files: none (read-only)\nrelevant_references:\n- src/search.js\n- test/search.test.js\ncurrent_state: Existing tests cover same-project reads; cross-project denial is unverified.\nverified_evidence:\n- src/search.js:40-88 (owner and project-scope checks)\n- test/search.test.js:12-64 (same-project read assertions)\nconstraints:\n- Keep this review read-only; do not edit files or read outside the caller workspace.\n- Use only cited references and report unverified cases explicitly.\nacceptance:\n- Report concrete findings with file and line references, or state that none were found.\n- Separate verified references from remaining test gaps.\nnext_action: Return the review report to the lead and stop without follow-up calls.\noutput_contract: Concise text report with Findings, Evidence references and Remaining gaps sections."
  }
}
```

The structured handoff is optional; keep ordinary prompts unchanged when no structure is needed. Include only task-needed values and accessible evidence references, citing paths under the Host-bound caller `cwd` instead of copying project trees or full parent history. Do not assume shared parent history, session state or continuation; the one-shot run completes under the same parent Session and returns its final notice there. The exact `descriptionPrefix` stays in `description` with one space and a short label, never in the handoff or other routing parameters. Adapters forward `prompt` verbatim; the convention performs no automatic Session, Context, Memory or filesystem reads and adds no tool arguments. `allowed_files` bounds scope rather than granting permission, and the handoff neither enables a disabled Agent nor overrides Host or adapter authorization.

For the Kimi branch, call `subagent_kimi` instead, with its own returned `descriptionPrefix` and a self-contained planning brief in `prompt`. `agentRoute.provider` (`codex-native` or `kimi-acp-native`) identifies the already configured native Host provider that must match the tool binding; it is not passed as a tool `provider` argument and is never an LLM endpoint.

### 5. Receive final completion and stop

The Host tool returns an activation acknowledgement immediately (illustrative text):

```text
started subagent agent-1
```

Later, the Host delivers a separate completion notice to the same parent Session, associated with that child and its bound caller workspace (in acceptance evidence, a `user/message` event with source kind `subagent-settled` and `stopReason: "completed"`). Illustrative final text:

```text
Its closing message:
Reviewed the search module in /workspace/project-a; owner checks hold and no P0/P1 issue was found.
```

The lead reports that result to the user and does not send follow-up messages or attempt resume on the one-shot external run.

### 6. Optional evidence inspection and clean opt-out

When Observability was separately opted in with `agentExecution.enabled: true`, an authorized in-process context can inspect stored evidence by recommendation ID:

```json
{ "recommendationId": "00000000-0000-4000-8000-000000000001" }
```

Pass that object to `agentExecutionEvidence.inspect(query)` (in-process service, not a JSON tool). The only other accepted query fields are `runId`, `sessionId` and `limit`; at least one identifier is required and `limit` defaults to 50 with allowed range 1–100. Check `executionObserved`, `status` and `cleanup` rather than treating a Routing recommendation as proof of execution. For native-produced external rows, `actualModel`, `externalSessionId`, `usage` and `cost` remain `null`; unknown usage or cost is never converted to zero. Observability HTTP diagnostics remain owner-only and return HTTP 403 to non-owner callers.

To restore default-disabled state or unload cleanly, set both Agent Provider and Routing external `enabled` flags back to `false` (and optional Observability `agentExecution.enabled` to `false`) and reload, or unload the plugin composition. Clean teardown unregisters `subagent_codex` and `subagent_kimi`, removes native providers and services, waits for external processes to quiesce, and rejects later tool calls. Real account credentials, paid endpoints and live-profile rollout (AGENT-02D) remain conditional and unverified; external `compress` acceptance and `CG-01` are not delivered by this flow.

## Coordination points

- **Agent Provider** owns adapter composition, discovery metadata and limitations; it never executes a run.
- **Model Routing** owns external selection policy and recommendation persistence; `route` is null for external selections and `agentRoute` is non-null.
- The **Host subagent tool and native provider** own the bound provider, caller workspace, external lifecycle and same-parent final completion.
- The **lead agent** owns strict-target fidelity, stopping on null/denial/Host rejection, constructing only the task-needed prompt handoff, preserving `descriptionPrefix`, and never inventing an actual model, token usage or cost.
