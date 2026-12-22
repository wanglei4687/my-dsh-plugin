# AGENT-04B Agent V2 shadow scoring evidence · 23 December 2026

**Status: accepted and integrated on local `main` at `915b906d85887ee7235368355fb414ae0c414d5c`.** This record supports the [AGENT-04B register entry](../plugins/implementation.md#agent-04b-agent-v2-shadow-scoring--23-december-2026). It authorizes no production routing or external-execution default change.

## Baseline and integration state

- Predecessors integrated on local `main` at the recorded head `df2716ad12bee4c1cacbbe15df0acb03406248a4`:
  - Shared Agent Provider composition `4f7b2daca9d14a6df37cf89385383d82ff20bbee` and real native runtime evidence `bc3875bc324dbc1d0ad257c366af0cb18cf5ee6e` ([composition evidence](agent-compose.md)).
  - AGENT-04A explicit Agent-aware routing commit `5ed62fb55bd0372caaee28c83c036302d798ed43` (Routing 305/305 and default `api` 1290/1290 at acceptance).
  - AGENT-03 execution evidence and recommendation correlation commits `d1a8ad629c7f1040b4ca969a838d37e68c361213`, `4c7bf92215c63e5e8659b7ed75889fa24d1f2b84` and `df2716ad12bee4c1cacbbe15df0acb03406248a4` (Observability 278/278, Routing 310/310 and default `api` 1336/1336 at acceptance).
- AGENT-04B commit `915b906d85887ee7235368355fb414ae0c414d5c` fast-forwarded onto that base. Independent review initially found one P1 delimiter-collision defect and two P2 alias/session/revision defects. The fixes added unambiguous JSON-tuple evidence keys, canonical resolved preferences and current-Session/revision context-reuse gates; targeted re-review found no remaining P0/P1/P2. The task worktree was removed after final main verification.

## Final verification

| Check | Recorded result | Scope note |
| --- | --- | --- |
| Focused Agent V2 shadow scoring and evidence/replay tests | 84/84 passed | External candidate scoring, collision isolation, canonical preferences, current-Session/revision reuse, cost renormalization and schemaVersion 3 replay fixtures. |
| Routing verification scope (`verify.mjs routing`) | Passed in the task worktree | Full Routing 324/324 after all review fixes. |
| Full Routing test suite on local `main` | 324/324 passed | Post-integration package regression including AGENT-04A/03 and prior Routing controls. |
| Default `api` gate on local `main` (`verify.mjs`) | 1350/1350 repository tests passed | Documentation, plan, SDK and route checks also passed; no unverified references. |
| Independent targeted re-review | No remaining P0/P1/P2 | Direct collision, alias/preference, revision and lifecycle probes passed. |

## Verified semantics and boundaries

- **Existing V2 engine reused:** external Agent/model candidates are scored by the existing V2 `scorePool`/`selectV2` path with per-Agent `scores` priors (0–100) and `revision` (default `default`). V1 neither reads Agent evidence nor scores these priors. History and feedback namespaces for external Agent runtimes/models/revisions/tasks stay separate from native provider/model history.
- **External V2 scoring is always shadow:**
  - In `v2-shadow` and `v2-active`, `agentShadow` (`mode: 'shadow'`) is advisory metadata and never overwrites the returned selection. There is no automatic promotion to an active external mode.
  - An unbound `v2-active` external preselection (`selectedAgent` external with no `strictAgent`, `preferredAgent` or `taskAgent` binding) falls through to the native V2/V1 model path: the returned result keeps its native `route` (or native V2 null result) and `agentRoute: null`.
  - Explicit `strictAgent`, `preferredAgent` and `taskAgent` external baselines that resolve to an external agent return `route: null` and their selected `agentRoute` even in `v2-active`, alongside `agentShadow`. A terminal external denial or `taskAgent` `fallback: none` exhaustion stops with both null and is never rescued by shadow scoring.
  - `agentShadow` reports `baseline`, `proposal`, `route`, `ranking`, `costComparable`, `costEvidence` and bounded evidence `status`/`coverage`. Evaluation failure reports `error: 'evaluation-unavailable'` without changing selection.
- **Evidence and quality learning:** facts come only from optional bounded `agentExecutionEvidence.inspect` calls (by parent `sessionId` and known Routing review `recommendationId`s, `limit: 100`), with cancellation and authorization rechecks. Routing joins its own owner verdicts by `recommendationId`. Operational call/latency/reliability aggregates require `executionObserved: true`, terminal status, and matching `recommendedAgent`/`recommendedModel` and agent/runtime identity (a null `actualModel` is tolerated only for these operational counts). Accepted/rework quality feedback samples additionally require `status: 'completed'` and non-null `actualModel === candidate.model`; `selectedModel` and static `model` never substitute. Resume/context-reuse credit requires explicit support, matching current-Session execution/review evidence and equal revisions.
- **Cost comparability:** external/subscription candidates carry `costUsd: null` and unknown cost evidence. Mixed with token-priced native routes, the Agent shadow excludes the cost component and renormalizes quality, latency, reliability and preference, reporting `costComparable: false` (`costEvidence` records the exclusion). Legacy native unknown-cost handling is unchanged.
- **Replay:** `agentReplay` uses `schemaVersion: 3` beside native `schemaVersion: 2` and older unversioned/1 records, which retain their existing replay paths. Only pure candidates, request fields, profile, facts, settings and timestamp are stored — never summary or prompt content.

## Remaining limitations

1. The current Observability native Host producer always writes `actualModel: null`, `externalSessionId: null`, `usage: null` and `cost: null`; `selectedModel` is only the static descriptor model. Consequently, quality feedback learning currently receives no qualifying external samples from native-produced rows, and external execution cost/token attribution is unverified.
2. External Codex and Kimi generic adapters remain one-shot with no per-call dynamic model, per-call effort or authorized session resume. External entries default `enabled: false` in both Agent Provider and Routing, and `agentExecution.enabled` defaults to `false` in Observability.
3. Live account login, subscription quota, paid endpoints, real billing and running Desktop production profiles were not exercised.
