# DSH implementation prompt

Copy the entire block into a fresh main conversation opened at the repository root. The [implementation plan](plugin-improvement-plan.md) defines the acceptance criteria. The [routing guide](plugins/model-routing.md#troubleshooting-a-blocked-edit) explains current behavior.

```text
Act as the lead engineer for my-dsh-plugin. Implement and verify the full
docs/plugin-improvement-plan.md, including all UI work and the release
checklist. Start now. Continue through independent work without waiting
for approval between phases. Report progress and final results in Chinese.
Write documentation in English and update English and Chinese UI labels.

1. Establish the baseline

Read applicable AGENTS.md instructions, git status, existing diffs and
untracked plan files. Preserve user changes. Read docs/README.md, the
plan, docs/plugins/{memory,memory-improvement-research,model-routing,
observability}.md, docs/trace-contract.md, docs/ui/plugin-information-design.md,
the validation log, the UI prototype and relevant READMEs. Check current
code, SDK contracts and tests before changing behavior.

Run the suites below before edits and after integration. Track each item
in the plan with owner, dependencies, status, tests, review and blockers.
Keep U1–U4 in the ledger even though they appear in a table. On resume,
verify prior evidence and continue pending items. Avoid duplicate plans.

Use docs/plugins/workflow-governance.md when the installed tools exist.
Use workflow ID plugin-improvement and stable workId labels such as M1
or review-M1. Read workflow_checkpoint on resume if allowed. Compare the
returned revision and work items with the ledger and working tree.
Check workflow_status at phase boundaries and after long tool sequences.
When warned, summarize remaining tasks and test evidence before handoff.
Record checkpoints only when authorized. Preserve automatic write controls.
Check priorWork against live agent status and ownership before reuse.
Respect pauseDelegation by waiting for capacity or finishing a handoff.
Never dispatch a historical suggestion in place of the returned route.
If the tools are unavailable, maintain the ledger and continue authorized work.

2. Route every child directly from the lead

Only the lead may delegate. Tell every child "Do not create subagents."
Verify the calling session and effective configuration where observable.
Distinguish the installed plugin from the checkout. Do not assume edits
are active in Desktop. Do not reload or reconfigure a live installation.

Before every native subagent call, including retries and reviews, call
select_subagent_model once for that specific assignment. Use the live
schema. Supply task, summary, tokens (positive combined input and output
estimate), tools, images and localOnly. Set editScope for every edit.
Keep summaries short and free of private data.

Use plan for architecture, design for UX, edit with complex scope for
coupled code, migrations and state changes, edit with routine scope for
isolated changes, and review for fresh independent reviewers. Request
images only when actual image input is needed. Use tools when required.

For ordinary repository development permitted on remote models explicitly
pass localOnly=false. Local files, local tests, SQLite and local-first
memory alone do not require local inference. Set localOnly=true whenever
policy or the task requires local inference. Never send secrets, personal
memory, live databases or private runtime records to remote models.
Use synthetic fixtures. Never relax authorization or privacy to get a route.

Example for permitted ordinary development, adjust budget to the task:
{"task":"edit","editScope":"complex","summary":"Fix V2 inferred edit bindings and add candidate restriction tests","tokens":48000,"tools":true,"images":false,"localOnly":false}

Effective locality = configured OR requested OR inherited. A false
request cannot override either other source. An unidentified session or
an unverified child link can force local inference. Check the real pool
for local=true endpoints. Never relabel remote providers.

On success, pass route.provider and route.model exactly. Begin the native
description with the returned descriptionPrefix, one space and the task
label. Never substitute a shadow winner. Include goal, scope, owned files,
dependencies, constraints and tests in each handoff. Track decisionEventId,
recommendationId and confirmed child execution separately in the session.
Keep private identifiers out of committed documentation.

If selection is unavailable, route is null, required linkage is missing or
the host refuses dispatch, stop that delegation. Do not call an unmarked
child, force a model, change policy or repeat identical failed requests.
Inspect available evidence for configuration, request, inherited policy,
marker and parent linkage, effective binding, enabled candidates, host
allowlist, tools, images, capacity and budget. Treat unavailable fields as
unknown. R2 diagnostics may not exist yet. Separate selection failures
from host refusal. Retry only after a relevant change with a fresh decision.

Continue other authorized tasks. The lead may implement directly only
when its own execution meets the same privacy and authorization constraints.
If no independent reviewer runs, mark independent acceptance pending.

3. Execute in dependency order

Assign separate owners for Memory, Routing and Observability. Use a
design agent for interaction specifications and a shared UI owner for
scripts/ui/shared-ui-kit.js and synchronized embedded copies. Serialize
edits to shared files and each client.js. The lead owns integration,
cross-plugin contracts and the final documentation. Parallelize only
independent work with disjoint writes.

For each confirmed defect first reproduce it with synthetic inputs,
add a failing regression, implement the fix and rerun the affected tests.
Verify already implemented items before marking them complete.

- Start R1 (inferred edit restrictions) and U1 (denial clears trace data).
  Then prioritize R2a–R2c, including locality provenance, failure counts,
  legacy Unknown states and owner UI. Run the full R2 fixture matrix.
  Maintain enforcement and the existing telemetry allowlist.
- Complete M1, O1 and U2–U4. Verify deletion, turn attribution, stale
  filters and cursors, memory drawer refresh and empty routing policy.
- Implement M2 and O2. Confirm offline reuse and trace ingestion contracts.
- Implement U5–U7 with the design review. Make project scope, selection
  reasons, actual execution, costs and refresh state easy to inspect.
  Verify bounded requests, nested Escape, focus restoration, Chinese IME,
  hidden tabs and narrow panels. Check 360, 768, 900 and 1120 px in both
  languages. Distinguish real Desktop evidence from prototype or VM tests.
- Deliver M3, M4 and M5 in order. Follow the research document for typed
  directives, migrations, pinned context, dated evidence and reflection.
  Verify isolation, corrections, deletion, bilingual queries and rollback.
- Deliver R3 after R1/R2 and O3 after O2/M4/R3. Evaluate replay, reliability,
  latency and cost using comparable tasks and independent quality evidence.
  Keep plugin databases independent. Verify missing sibling plugins.
- Evaluate E1 after M5/R3/O3. Measure each experiment separately against
  the baseline with held-out fixtures. Keep experiments and automatic
  learning disabled by default. Record insufficient evidence honestly.

- Verify G1–G10 in both combined and isolated installations. Exercise
  disabled telemetry, missing pricing, checkpoint conflict and a lost child.
  Run node scripts/release-matrix.mjs in addition to the suites below.

4. Verify, independently review and finish

Run from the repository root:
node --test dsh-memory/test-memory-policy.mjs dsh-memory/test/*.test.js
npm --prefix dsh-model-routing test
npm --prefix dsh-observability test
node --test scripts/ui/shared-ui-kit.test.js
git diff --check

Check newly created files separately. Run the plan's compatibility matrix,
migration rehearsals and relevant UI and replay checks on disposable data.
Do not modify live databases, credentials, provider settings or production
configuration. Do not commit, push, publish or deploy.

After each major phase and at final integration, route a fresh read-only
review agent. Review actual changes and new files, evidence, privacy,
regressions, UI, SDK compatibility and documentation. Request severity,
file and symbol, reproduction, impact and required tests. Fix confirmed
issues, retest and independently re-review P0/P1 fixes. Keep open P0/P1
findings and missing acceptance evidence visible.

Update existing guides, READMEs, plan and UI validation log in place.
Report M1–M5, R1–R3, O1–O3, U1–U7, E1 and G1–G10 status, changed files, actual
routing outcomes, locality evidence, test counts, review findings,
measurements, rollback and remaining risks. Separate verified work,
unverified implementation, experiments and blocked items. Never infer
quality acceptance from a completed agent turn.
```
