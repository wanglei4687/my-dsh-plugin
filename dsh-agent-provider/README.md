# DSH Agent Provider

The package combines host-neutral `agent-provider/v1` contracts with a lightweight Cordis entry for the accepted Codex and Kimi ACP adapters. The root entry composes the official native providers; it does not implement a protocol client, process manager, execution engine, transcript or database.

Import contracts from `@local/dsh-agent-provider/contracts` and shared composition from `@local/dsh-agent-provider`. The only accepted contract version is `agent-provider/v1`; legacy, missing and unknown versions fail closed. Contract modules have no external dependencies and do not perform I/O.

## Shared Host-local composition

`cordis.patch.yml` loads the shared entry with both `codex` and `kimi-acp` explicitly disabled. No Codex/ACP provider module, external process, account, runtime home or credential is resolved while every entry is disabled.

Static JSON/YAML configuration is an `agents` object keyed by exact provider ID:

```yaml
agents:
  codex:
    adapter: codex
    enabled: true
    nativeConfig:
      providerName: codex-native
      permissionMode: never
      model: null
    adapterOptions:
      inferenceLocation: remote
  kimi-acp:
    adapter: kimi-acp
    enabled: true
    adapterOptions:
      nativeProviderName: kimi-acp-native
      command: kimi
      inferenceLocation: remote
      env:
        HOME: /authorized/isolated/home
        KIMI_CODE_HOME: /authorized/isolated/kimi-code
      homeAuthorization:
        decision: allow
        owner: trusted-subject-id
        HOME: /authorized/isolated/home
        KIMI_CODE_HOME: /authorized/isolated/kimi-code
```

Configuration accepts JSON/YAML values only. Codex supports `nativeConfig`, `mountNative` and adapter options for `runtime`, `version`, `protocolVersion`, `inferenceLocation`, `capabilitiesOverride` and `staticModel`. Its permission mode is always `never`; when mounting, the adapter attests the actual registered native provider and static model. Kimi adapter options are `nativeProviderName`, `command`, `env`, `homeAuthorization`, `disposeEofGraceMs`, `disposeGraceMs`, `staticModel` and `inferenceLocation`. Its permission is always `reject`, and the two distinct absolute homes must exactly match the explicit owner authorization. No ambient environment or caller-selected workspace path is forwarded.

Enabled entries resolve the fixed official package names `@deepseek-ai/dsh-subagent-codex` and `@deepseek-ai/dsh-subagent-acp`. A trusted Host-local caller can instead supply module objects through `nativeModules` and authorization/workspace/session resolvers through `trusted` in `createAgentProviderComposition({ctx,config,nativeModules,trusted})` or the third argument to `apply(ctx,config,options)`. These options are intentionally outside static configuration. `trusted` is keyed by exact agent ID:

- Codex: `resolveSnapshots`, `resolveWorkspace`, `resolveParent` or `parent`, optional pre-registered-provider `nativeAttestation`, and testable `now`/`createRunId`.
- Kimi ACP: `resolveExecution`, `resolveWorkspace`, `resolveParent`, and testable `clock`/`createRunId`.

These trusted functions are the only route for trusted snapshots, resolved workspace paths and native parent objects. Discovery does not call them and grants no execution authority. The adapters still run the frozen begin, accepted-run, result and disclosure authorization gates for every execution.

### Enable the native delegation tools

The YAML above is the minimal two-agent enablement policy: set `enabled: true` and supply the required trusted resolvers through composition options. With the default `codex-native` and `kimi-acp-native` provider names shown there, the bundled native tool rows need no override. A custom Codex `nativeConfig.providerName` or Kimi `adapterOptions.nativeProviderName` requires a native patch that overrides the corresponding tool row's `provider` binding to the same name.

`cordis.patch.yml` also inserts two Host-owned `@deepseek-ai/dsh-tool-subagent` instances:

- `provider: codex-native`, `toolName: subagent_codex`;
- `provider: kimi-acp-native`, `toolName: subagent_kimi`.

Both use `maxDepth: provider-managed` and leave `modelSelection` and `modelDiscovery` disabled. While their external agents are disabled, the providers do not exist, so the native tools remain absent without process or account side effects. When enabled, the Host owns each tool and managed activation. A successful tool call returns an activation acknowledgement; the later completion notice carries the external run's final result.

Codex and Kimi ACP are one-shot: neither accepts follow-up messages or resume, and neither supports per-call model or effort selection. Codex permission remains `never`; Kimi permission remains `reject`. Real-account authentication and execution are not verified by this package's composition tests.

## Public Host-local services

The root entry provides two independent services; it does not require Routing, Observability, Context, Memory or Model Provider.

`agentProviders` is advisory discovery:

- `list()` returns frozen descriptors `{id,adapter,runtime,provider,staticModel,enabled,advisory:true,execution,fallback:'none'}` for enabled and disabled configured IDs. `runtime` comes from the loaded provider for enabled entries; disabled entries use their adapter's default. `provider` is the native `ctx.subagents` registry name. `staticModel` is the fixed configuration validated during enabled composition: Codex uses `nativeConfig.model` when mounted or the trusted `nativeAttestation.model` for a pre-registered provider; Kimi uses `adapterOptions.staticModel`. Native defaults and disabled entries report `null`. This field is neither a provider-reported nor an actual executed model. `execution` is `requires-adapter-authorization` or `disabled`.
- `discover(id, signal)` returns that descriptor plus validated `capabilities` for the exact enabled ID. Unknown and disabled IDs fail closed. Capabilities are data only and never authorize a start.

`agentExecution` is the execution boundary:

- `start(id, request, signal)` requires `request.agentId === id` and delegates only to that exact enabled adapter. Unknown, disabled, mismatched or disposed selections reject without trying another provider.
- `control(id, {action:'cancel'|'dispose',run,runId})` requires the exact run object returned by this service's `start`, registered in a composition-local `WeakMap` with its provider and run ID. It then applies the frozen run-control decision before invoking cancellation or disposal. Clones, relabelled runs, cross-agent objects and run-ID mismatches return `{ok:false,error,fallback:'none'}` without invoking a run closure.

Both services fail closed when their composition is disposed. Root disposal and Cordis unload share one idempotent cleanup transaction that awaits every accepted adapter composition, including active startup/run settlement and native fiber teardown, plus both possibly asynchronous service disposers. Both disposers are attempted; any adapter or service-removal failure produces one fixed `cleanup` error after cleanup finishes. A partial configuration, load or service-registration failure awaits the same rollback before rejecting. The original startup error is rethrown only after successful cleanup; any rollback failure instead exposes the fixed `cleanup` error. A fresh mount creates fresh providers and services.

## Data contracts

`ContentBlock` is one of:

```text
{ type:'text', text }
{ type:'image', mediaType, data }       // base64
{ type:'resource', uri, mimeType }
```

`ScopeTicket` contains only trusted identity and revisions:

```text
{
  contractVersion, operation:'agent.execute',
  platform:{ name, instanceId, generation },
  principal:{ issuer, subjectId, profileId },
  project:{ originInstanceId, key },
  workspaceId,
  parentSession:{ id, revision },
  bindingId, bindingRevision, authorizationRevision
}
```

It has no filesystem path. `scopeTicketFromTrustedBinding({ binding, authorization })` projects the trusted Host snapshot and drops `workspace.normalizedPath`. A request must independently carry matching `workspaceBinding:{bindingId,revision,workspaceId}` and `parentSessionBinding:{id,revision}`; neither can select authority.

```text
AgentRequest = {
  contractVersion, requestId, agentId, scopeTicket,
  task:ContentBlock[], workspaceBinding, parentSessionBinding,
  model:string|null, deadlineMs,
  limits:{ maxTaskBytes, maxOutputBytes, maxEvents,
           maxEventMetadataBytes, maxDisclosureBytes },
  disclosurePolicy:{ content:{ text, image, resource },
                     includeUsage, includeCost },
  contextSnapshot:{ snapshotId, revision, content }|null,
  memoryGrant:{ grantId, revision, content }|null,
  locality:{ execution:'local'|'remote'|null,
             inference:'local'|'remote'|'mixed'|null }
}
```

`model` is an exact external-runtime model reference. `null` requests the authorized static/default model. Locality nulls impose no additional caller constraint; the trusted composition still owns its own restrictions. Execution and inference locations are separate facts.

```text
AgentCapabilities = {
  contractVersion, providerId, runtime, protocol, protocolVersion,
  operations:{ submit, finalResult, structuredEvents, cancel, dispose,
               explicitModel, resume, usage, cost },
  content:{ text, image, resource },
  executionLocation:'local'|'remote'|'unknown',
  inferenceLocation:'local'|'remote'|'mixed'|'unknown',
  eventKinds:('started'|'progress'|'completed'|'failed'|'cancelled')[],
  limitations:string[]
}
```

Every operation state is `supported`, `unsupported`, `unknown` or `denied`. Discovery supplies capabilities only and grants no execution or disclosure authority.

`AgentProvider` is the host-local interface `{contractVersion,id,runtime,version,discover,start}`. `discover(signal)` returns capabilities and `start(request,signal)` returns a run. Validation checks this surface without invoking either function.

```text
AgentRun = {
  contractVersion, runId, requestId, agentId, nativeRunId|null,
  acceptedScope:ScopeTicket,
  result:Promise<AgentResult>,
  events:AsyncIterable<AgentEvent>|{ status:'unsupported' },
  cancel(), dispose()
}

AgentResult = {
  contractVersion, runId, requestId, agentId, nativeRunId|null,
  status:'completed'|'failed'|'cancelled'|'timeout',
  stopReason:'completed'|'denied'|'cancelled'|'deadline'|'error'|
             'cleanup'|'refusal'|'remote-limit',
  output:ContentBlock[],
  requestedModel:string|null, selectedModel:string|null, reportedModel:string|null,
  usage:Usage, cost:Cost,
  externalSession:ExternalSession|null,
  error:AgentError|null,
  cleanup:'quiescent'|'incomplete'|'unknown'
}

ExternalSession = {
  sessionId, runId, requestId, agentId, nativeRunId|null,
  model:string|null, scopeTicket:ScopeTicket
}

AgentEvent = {
  contractVersion, runId, sequence, occurredAtMs,
  kind:'started'|'progress'|'completed'|'failed'|'cancelled',
  metadata:{ phase?, status?, stopReason?, cleanup?, coverage? }
}
```

Event metadata values are fixed enums. Event batches start at sequence 1, remain contiguous and belong to one run. Events cannot carry prompts, responses, tool arguments, environment values, credentials, filesystem contents, private paths or arbitrary metadata keys.

`AgentError` is `{category,operation,retryable,details:[{field,reason}]}`. Categories are `denied`, `agent-unauthorized`, `model-unauthorized`, `unsupported`, `invalid-request`, `unavailable`, `timeout`, `cancelled`, `protocol`, `transport`, `process`, `remote-limit`, `refusal`, `invalid-result`, `cleanup` and `unknown`. Detail fields and reasons are bounded allowlisted contract vocabulary; raw provider messages are not representable.

## Validation

The following validators return `{ok:true,value}` or `{ok:false,error}` and do not invoke provider methods:

- `validateAgentProvider`, `validateAgentCapabilities`, `validateAgentRequest`
- `validateAgentRun`, `validateAgentResult`, `validateAgentEvent`
- `validateScopeTicket`, `validateExternalSession`
- `validateAgentEvents(events, {maxEvents,maxEventMetadataBytes})`
- `validateUsage`, `validateCost`

`contentBytes(content)` and `utf8ByteLength(string)` expose the same UTF-8 accounting used by validators. Invalid contract-shaped inputs return fixed diagnostics; unknown fields are rejected.

## Authorization and lifecycle decisions

All three execution gates consume current trusted snapshots. `nowMs` is a required, trusted, non-negative safe integer and must be earlier than `request.deadlineMs`; missing, null, unknown and invalid values are rejected.

```text
beginAgentRun({
  request, runId, binding, authorization,
  agentAuthorization:{ strictAgent, state, authorizationRevision },
  modelAuthorization:{ strictModel, state, authorizationRevision },
  localityPolicy:{
    execution:{ location:'local'|'remote'|null, state },
    inference:{ location:'local'|'remote'|'mixed'|null, state },
    authorizationRevision
  },
  capabilities, lifecycle:{ cancelled, disposed }, nowMs
})

authorizeDisclosure({
  ...sameSnapshots, accepted, disclosure:ContentBlock[]
})

authorizeResume({
  ...sameSnapshots, accepted, externalSession
})
```

`accepted` is the opaque record returned by `acceptAgentRun`, never a caller request, provider `AgentRun` or structurally similar object. Disclosure consumes the record from the original begin or latest resume decision. Resume consumes the original record and produces a fresh decision and fresh run/request identity for the new execution. Its trusted `externalSession` must match the original accepted run/request/agent/native identity and scope.

`decideAgentExecution({phase:'begin'|'disclose'|'resume',...})` is the common entry point. Success returns direct `runId`, `requestId`, `agentId`, their matching `runIdentity`, trusted `scopeTicket`, `selectedAgent`, `selectedModel`, optional authorized disclosure and `fallback:'none'`. Begin/resume decisions are deeply frozen, and their frozen snapshots are stored in a module-private `WeakMap` keyed by the exact returned object. No Symbol or other provenance property is attached. JSON clones, own-Symbol copies and self-consistent lookalikes are not accepted. Failure returns a classified error and `fallback:'none'`, with no ticket or disclosed content.

The gates enforce:

1. Matching scope denial first, followed by terminal cancellation/disposal, required clock/deadline checks, missing authority, full identity/revision freshness, agent authorization, model authorization, trusted and caller locality, operation support, content admission and accepted-run checks.
2. Full principal, platform instance/generation, project, workspace, parent Session, binding ID/revision and authorization revision equality at every gate.
3. Exact-or-null `strictAgent` and `strictModel`. Null is an exact constraint, never a wildcard. Agent and model denial are independent and never select another runtime, model, credential or approval mode.
4. Owner/composition `localityPolicy` independently at begin, disclose and resume. Its authorization revision must be current; each axis has a four-state decision. Null caller locality cannot relax this policy. Policy denial, unsupported, unknown, malformed or mismatched location fails closed.
5. `submit` plus `finalResult` at begin, `resume` plus `finalResult` at resume, and `finalResult` at disclosure. Non-null models additionally require `explicitModel`. Unsupported, unknown and denied states stop before adapter calls.
6. Rejection of every unsupported task/snapshot/grant content block. Disclosure is separately bounded and restricted by `disclosurePolicy.content`; `includeUsage` and `includeCost` govern the adapter's result projection.
7. Exact provider identity as well as exact run identity for `decideRunControl({action,run,runId,capabilities})`; cross-provider cancel/dispose is `agent-unauthorized`.

### Unique trusted-record and result flow

```text
beginDecision = beginAgentRun({ ...beginInput })
accepted = acceptAgentRun({
  decision:beginDecision, request:originalRequest, run:providerRun
}).value

authorizeDisclosure({ ...currentSnapshots, accepted, disclosure })

resumeDecision = authorizeResume({
  ...currentSnapshots, accepted, request:newRequest, runId:newRunId, externalSession
})
nextAccepted = acceptAgentRun({
  decision:resumeDecision, request:newRequest, run:newProviderRun
}).value

acceptAgentResult({ result, accepted:nextAccepted })
```

`acceptAgentRun` requires the same-object begin/resume decision recognized by its module-private `WeakMap` and compares its direct identity, `runIdentity`, scopeTicket and selected agent/model with both the original request and actual provider run. It captures native identity from that provider run. A resume decision also carries a deep snapshot of its original accepted run as `resumeFrom`; acceptAgentRun verifies fresh current identity and unchanged agent/scope.

The returned accepted record is opaque. Its module-private `WeakMap` entry contains only deeply frozen snapshots of decision, request and run identity/scope, keyed by the exact accepted object. It shares no mutable ticket with caller input or the provider run. Later mutation of any of those objects cannot rewrite the record. Disclosure, resume and result acceptance reject missing, copied, forged or cross-module object identities.

`acceptAgentResult` binds the result to the accepted current run's scope and exact run/request/agent/native identity, preserves the original requested model and enforces the original request output limit. An explicit requested model requires a non-null, exactly equal `selectedModel`.

For an initial result, a non-null `externalSession` references the current accepted run. For a resume result, the result identity is the fresh current run while `externalSession` references the snapshotted original `resumeFrom` run. A null external session explicitly represents unavailable or unsupported continuity. Rewriting the request and current workspace, binding or revision cannot move an old accepted run to another scope; a new begin and fresh run ID are required.

### Outcome and cleanup consistency

The host adapter owns real clocks, abort signals and native operations. `classifyAgentOutcome({cancelled,deadlineExceeded,errorCategory,cleanup})` preserves caller cancellation and deadline classification. Result status, stop reason and error category must match its complete mapping: completed/completed/null, cancelled/cancelled/cancelled, timeout/deadline/timeout, cleanup failure, and the denied/refusal/remote-limit or generic failed/error mappings.

`classifyCleanup({cancelRequested,cancelConfirmed,disposeCompleted,processExitObserved})` uses `cancelConfirmed:'not-applicable'` when no cancel was requested. A requested cancel requires confirmation for quiescence; false confirmation is `incomplete`, while missing or unknown confirmation is `unknown`. Failed disposal or process-exit observation is `incomplete`. An ordinary completed result requires quiescent cleanup.

## Usage and cost

```text
Usage = {
  coverage:'full'|'partial'|'unknown',
  sources:[{ source:SourceIdentity,
             inputTokens:number|null, outputTokens:number|null,
             cachedTokens:number|null }]
}
Cost = {
  coverage:'full'|'partial'|'unknown',
  sources:[{ source:SourceIdentity, currency:string|null, amount:string|null }]
}
SourceIdentity = {
  kind:'parent-model-attempt'|'child-model-attempt'|'provider-billing',
  providerId, attemptId
}
```

`normalizeUsage` deduplicates exact repeated source identities. `normalizeCost` deduplicates repeated source/currency identities. Conflicting duplicates return `invalid-result`. Parent attempts, child attempts and billing observations remain distinct; currencies remain separate. Null metrics, amounts and currencies stay unknown and never become zero.

## Hard limits

Requests may lower these limits but cannot raise them.

| Limit | Maximum |
| --- | ---: |
| Content blocks per task/result/disclosure | 32 |
| Combined task, snapshot and grant bytes | 65,536 |
| Result output and disclosure bytes | 65,536 |
| One content block | 16,384 bytes |
| Resource URI | 2,048 bytes |
| Ordinary identifier/string field, including runId and cost amount | 256 UTF-8 bytes |
| Events per batch | 1,024 |
| Event metadata | 1,024 bytes |
| Capability event kinds / limitations | 16 / 16 |
| Usage or cost source entries before deduplication | 128 |
| Error details | 8 |

## Verification and adapter boundary

```sh
npm test --prefix dsh-agent-provider
node .agents/skills/dsh-plugin-dev/scripts/verify.mjs agent-provider
```

`createContractFixtures()` supplies synthetic valid objects for conformance tests. The adapters retain only the opaque record returned by `acceptAgentRun`, supply fresh trusted clocks and locality/authorization revisions, call `acceptAgentResult` before releasing results, validate emitted events, enforce event stream bounds, apply disclosure projection flags, and compose native cancellation, deadline and cleanup evidence. Shared composition tests use fake Host/native modules only; real provider authentication, external protocol execution and live acceptance remain the separate AGENT-02A/02B evidence.
