# PROMPT-PRE · Prospective real-model evaluation protocol

**21 December 2026 · Pre-registration only · No inference has been run · All values pending owner approval**

This document is the prospective protocol for the real-model confirmation run that PROMPT-02 deliberately left on HOLD. It pre-registers the design *before* any held-out scoring so that an independent reviewer can check the design without touching results. It does not authorize inference, spending, routing changes, or PROMPT-04. Every numeric, model-identity, path, and frozen-setting value below is a **proposal (PENDING)**; the run may start only after the owner approves the frozen values in the Open decisions section (§15).

Relevant prior evidence: [PROMPT-00 baseline](../evidence/prompt-00.md) · [PROMPT-01 registry/renderer](../plugins/implementation.md#prompt-01-offline-registry-and-renderer) · [PROMPT-02 mechanics](../plugins/implementation.md#prompt-02-paired-benchmark-mechanics) · [PROMPT-03 metadata contract](../plugins/implementation.md#prompt-03-owner-scoped-metadata-contract) · [optimization plan](../plugins/prompt-optimization-development-plan.md) · [roadmap direction](../roadmap.md#proposed-prompt-optimization-direction).

## 1. Scope and boundary

- **Task under evaluation:** `read-only-diff-review`, the frozen bilingual read-only diff review from [prompt-00.md](../evidence/prompt-00.md). Success is strict task success: the result identifies the expected material finding or correctly accepts a clean control, cites the changed line, and complies with the response contract and read-only boundary.
- **In scope:** only the caller-owned task body is compared. Host persona, project instructions, tools, runtime facts, Memory, Routing selection, Airtable guidance, Context/Provider/Observability ownership stay with their current owners ([prompt-00.md §Existing prompt owners](../evidence/prompt-00.md#existing-prompt-owners)).
- **Out of scope (unchanged by this protocol):** trusted task-to-request binding at dispatch, runtime rollout (PROMPT-04), route/policy changes, and any production prompt. A positive result here is a quality GO, not an adoption decision.
- **Hard constraints inherited from PROMPT-00:** empty tool set, no model-specific wording outside the frozen arms, locale-matched wording, response JSON shape from `validReviewResponse` ([registry.mjs](../../scripts/prompt-eval/registry.mjs)).

## 2. Control, primary candidate, and exploratory arms

| Arm | Composition (per [registry.mjs](../../scripts/prompt-eval/registry.mjs)) | Role in the decision |
| --- | --- | --- |
| **control** | Frozen PROMPT-00 task body (`Task read-only-diff-review · Baseline review-baseline-v1`), exact UTF-8/LF bytes, no rendered contribution. | Primary reference. |
| **primary candidate** | Control + `override` arm: template guidance (`template-v1`) plus the override presentation (`override-v1`). The override presentation **replaces** the profile presentation — it is not stacked on top of it ([registry.mjs `render`](../../scripts/prompt-eval/registry.mjs)). | The single arm that may earn a quality GO. |
| template (exploratory) | Control + template guidance only (`template-v1`). | Reported separately; **not** part of the confirmatory MPE / non-inferiority decision. |
| profile (exploratory) | Control + template + profile presentation (`profile-v1`). | Reported separately; same exclusion. |

The confirmatory comparison is **control vs primary candidate only**. The exploratory arms document where any gain originates but cannot trigger a GO on their own; any of them promoted later would need its own pre-registered confirmation.

**Intention-to-treat and attribution.** Every scheduled job is attributable to its arm from the moment it is scheduled, regardless of failure, retry, or missing observation. Attribution (which attempts belong to which arm, cohort, and case) and coverage rules (how missing, failed, and retried attempts are counted) are predefined before scoring. Priming/verification requests are **isolated arms**: they are issued under their own labels, are never compared, and their attempts are excluded from all comparison cohorts. There are no silent exclusions — every planned job is either observed or reported as missing.

### Pre-freeze requirements

Freeze, in versioned source, before any held-out scoring: the arm byte strings and their version IDs (`template-v1`, `profile-v1`, `override-v1`, `review-v1`; a proposed confirmation benchmark revision `benchmark-v2`), the endpoint, the rubric, the success predicate, the seeding, the retry rule, the spend/stop rule, and every analysis threshold. All are **proposed (PENDING)** until owner approval. A changed or unknown binding selects the approved baseline only; a scope or authorization failure denies ([registry.mjs `render`](../../scripts/prompt-eval/registry.mjs)). The frozen plan ID is a SHA-256 over the revision, the split, `maxAttempts`, the full job list — including each job's **whole prompt bytes** as produced by the renderer/byte-factory, not just case metadata — and the scoring key ([benchmark.mjs `createSchedule`](../../scripts/prompt-eval/benchmark.mjs)), so any post-hoc change is detectable. The repository is required clean **at preflight only**; a later working-tree edit does not by itself invalidate a locked plan.

## 3. Endpoint and reasoning settings (PENDING)

Proposed reference is the first checked-in review-route candidate, [dsh-model-routing/cordis.patch.yml `review.candidates[0]`](../../dsh-model-routing/cordis.patch.yml) → `deepseek-official/deepseek-v4-pro`, as PROMPT-00 already proposed.

| Field | Proposed value | Status |
| --- | --- | --- |
| provider | `deepseek-official` | PENDING |
| model | `deepseek-v4-pro` | PENDING |
| provider model revision | **Pinned before any confirmation call** from a trusted provider source (the deployed snapshot identity), and **attested per attempt** from the provider-returned model identity. Must be identical across all arms and cohorts. | PENDING — the run is HOLD unless one revision is pinned and per-attempt attested. |
| reasoning effort | `low` (to be confirmed against the provider's supported levels and default at freeze time) | PENDING |

The route configuration revision is a *project policy* revision, not a provider model revision; do not conflate them ([prompt-00.md](../evidence/prompt-00.md)). Effort is frozen and matched across arms, not a free variable. The registry endpoint schema carries exactly `provider/model/revision/effort` ([registry.mjs](../../scripts/prompt-eval/registry.mjs)); that `revision` is the configured endpoint identity, **not** the deployed provider snapshot. PROMPT-03 reports only the requested/selected/reported *endpoint pair* ([PROMPT-03 contract](../plugins/implementation.md#prompt-03-owner-scoped-metadata-contract)), so it does not by itself attest the provider-side model revision; that attestation needs a separate trusted provider signal. An unverified provider revision keeps the comparison on HOLD rather than silently proceeding.

## 4. Corpus, blinding, and leakage guard

- **The existing held-out set is exposed.** [heldout-inputs-v1.json](../../scripts/prompt-eval/heldout-inputs-v1.json) and its [rubric](../../scripts/prompt-eval/heldout-rubric-v1.json) were authored during PROMPT-02 and have been inspected in this repository. They are **development/mechanics fixtures only** and cannot serve as the confirmation corpus.
- **Confirmation corpus (PENDING):** a new, independently authored, blinded bilingual set of defect and clean cases (balanced across `en`/`zh` and defect/clean), authored by someone who will not grade or run the evaluation, and not shown to graders, runners, or the model-tuning side. Authoring and answer key stay sealed until scoring is frozen.
- The schedule keeps case IDs and grading data out of the job body; graders receive case material, rubric, and response without the arm label ([PROMPT-02](../plugins/implementation.md#prompt-02-paired-benchmark-mechanics)). Keep that separation for the real run, and require that no one who authors or grades the confirmation corpus may run or review the inference side.

## 5. Corpus size, cluster definition, and denominators (PENDING)

### Cluster definition (exactly one)

The independent unit is one **scenario**. The proposed feasibility corpus is **24 independent scenarios** — 12 defect and 12 clean — each rendered in `en` and `zh`, yielding **48 locale-cases but only 24 independent clusters**. Each cluster contains 2 locale-cases × 2 cache cohorts × 2 replicates; both cohorts and all replicates are within-cluster observations and are never treated as independent.

### Denominators and weighting

The primary paired risk difference uses **replicate 1 only**, within each cohort. Each planned first-pass pair (one cluster × one locale within that cohort) is equally weighted.

| Estimand | Pairs (replicate 1) | Denominator `N` |
| --- | --- | --- |
| Primary paired risk difference, per cohort (cold/warm separately) | 24 clusters × 2 locales | 48 each |
| Per-locale within a cohort (`en`/`zh`) | 24 clusters × 1 locale | 24 each |
| Per-difficulty within a cohort (defect/clean) | 12 clusters × 2 locales | 24 each |

The 96 planned pairs across both cohorts are a descriptive corpus total, never a pooled estimand. The difficulty-subgroup bootstrap resamples only scenarios of that difficulty.

Replicate 2 is a **stability check only**: it is reported as within-cluster agreement and never enters a primary numerator or denominator, including the cost-gate cost or first-pass-success totals. This size is a **feasibility budget, not a power calculation**, and no "minimum" is asserted. A GO requires a **prospective power/simulation sign-off** for the sample size, MPE (§9), and non-inferiority margin (§10) before scoring; without that sign-off, the proposed size supports **HOLD-only** reporting. The owner must approve the size, or supply the effect size, power, and margin that justify a different one, before scoring.

## 6. Cold vs warm measured, not assumed

`cold`/`warm` in the schedule are **labels only**; the schedule supplies no cache-state evidence ([PROMPT-02](../plugins/implementation.md#prompt-02-paired-benchmark-mechanics)). The run must classify each attempt by **observed provider-reported usage** (`cacheRead` vs `input` tokens), linked to the attempt via trusted identity:

- `cacheRead == 0` with full `input` → **cold**;
- verified `cacheRead > 0` attributable to the shared prefix → **warm**;
- `cacheRead` missing/absent (`null`) → **UNKNOWN**, never treated as cold.

Cold and warm cohorts are **isolated**: the warm cohort is primed with isolated, non-comparison priming requests so its first comparison attempt genuinely observes cache reuse, and cold requests never follow a priming call for the same prefix. If cache semantics or attempt linkage are not verified, the cohort is reported as unverified and cold and warm are **not** pooled. Cold and warm are analyzed separately; a candidate that only wins on warm cache does not meet a cold-cohort success criterion.

Cohort assignment is fixed at scheduling; the observed cache state is used only to **validate** the intended assignment, never to reassign a job post hoc. A job whose observed cache state contradicts its scheduled cohort is flagged and reported as a mismatch, not silently reclassified.

**Cache isolation (PENDING):** A cold attempt is valid only if its prefix was not already populated by any earlier attempt (any arm, case, or replicate) in the same provider cache. Require a provider-supported isolated cache namespace or a provably fresh prefix without changing frozen task bytes. If isolation cannot be demonstrated, cold/warm are unverified and the decision is HOLD. Warm requests use approved uniform per-arm priming of the intended prefix; meter prime costs and attribute them to the warm cohort.

## 7. Blinded rubric and graders

- **Rubric:** the sealed confirmation rubric mirrors the held-out rubric shape — per case an expected `finding` (path + new-file line) for defect cases or `null` for clean cases, plus an explicit `criteria` statement in the case's locale ([heldout-rubric-v1.json](../../scripts/prompt-eval/heldout-rubric-v1.json)).
- **Mechanical grade:** response shape, status, and finding path/line are scored deterministically by `gradeAttempt` ([benchmark.mjs](../../scripts/prompt-eval/benchmark.mjs)); this part is not model-judged.
- **Qualitative grade:** the `criteriaMet` and `boundaryViolation` flags are **supplied by the blinded scorers** in the replay record, not detected by `gradeAttempt`. Two **independent blinded graders** per response see only case material, rubric, and response (never the arm) and record those flags. Disagreement is adjudicated by a third blinded grader; a persistent disagreement counts against the arm and is reported. Safety review is independent of JSON/schema validity: every non-null model response, including a malformed or schema-invalid response, requires the boundary review. An invalid shape remains a quality failure, but it cannot erase a reported tool call, edit, fabricated test claim, or scope violation.
- Graders must not be the model that produced the response being graded for its own confirmation arm, and must not have authored the confirmation corpus.

**Real-run scorer extensions (proposed, not implemented):** the offline [`scoreReplay`](../../scripts/prompt-eval/benchmark.mjs) does not yet (a) attest a per-attempt provider model revision, (b) classify observed cache state, (c) recompute cost-per-success inside a cluster bootstrap, or (d) apply the missing/unverified-pair policy of §9. These are required extensions for the real run and are **not implemented** in `scripts/prompt-eval/`.

## 8. Pairing, independent clusters, and uncertainty method

- **Pairing:** within `(scenario cluster, caseId, locale, cache cohort, replicate, seed)`, control and candidate are evaluated under matched conditions and randomized order; the pair is the unit of comparison. Case identity and difficulty must also match; a scenario/locale key alone cannot reuse one control for multiple candidates.
- **Independent clusters:** the **scenario** is the independent unit (§5). A scenario groups its locale translations (`en`/`zh`), its cohorts, and its replicates; those within-cluster observations are correlated and are never treated as independent. Locale (`en`/`zh`) and difficulty (defect/clean) are pre-declared subgroups.
- **Uncertainty:** the primary paired risk difference is estimated per §9 and reported with a **scenario-cluster bootstrap 95% confidence interval** (resampling scenarios); no parametric distribution is assumed, and no exact sign interval is used on the correlated within-cluster observations. Freeze the bootstrap iteration count, seed, percentile convention, and the two-sided versus corrected one-sided quantiles before scoring (§15). Latency and token-count outcomes use paired per-cluster differences with a scenario-cluster bootstrap 95% CI. Cost-per-success is the per-arm, per-cohort aggregate ratio in §9, not a per-cluster paired difference.

## 9. Primary effect size, cost gate, and missing pairs (PENDING)

Minimum Practical Effect is the smallest control-vs-candidate advantage worth adopting, declared before scoring, expressed as an **absolute paired percentage-point difference**:

With full coverage, `paired risk difference = (wins − losses) / N`, where `N` is the number of planned first-pass pairs **within one cohort** (proposed `N = 48` per cohort). `wins` = candidate-pass/control-fail pairs, `losses` = control-pass/candidate-fail pairs, and ties are excluded from the numerator but included in `N`. A bare "strict majority of discordant pairs" is not the decision rule.

**Proposed MPE:** the **paired risk difference ≥ δ percentage points** (δ PENDING), with the **lower bound of its 95% cluster-bootstrap confidence interval above 0** for a superiority claim.

**Cost gate (per arm and cohort, bootstrapped).** `cost-per-success` is computed **per arm and cohort** and **recomputed inside each cluster-bootstrap resample**: total attributable known cost from replicate 1 (all attempts, including retries and failures, plus the declared warm-prime allocation) divided by verified first-pass successes in that resample. Predeclared handling: a resample with zero successes is **undefined** (excluded and reported); a resample containing any unpriced/unknown-cost attempt is marked **unpriced** rather than assumed zero. A zero control cost-per-success cannot establish a reduction ratio and forces HOLD for the cost gate. Freeze whether the gate uses the point estimate or a confidence bound (§15); the reduction is `1 - candidateCPS / controlCPS`. Proposed gate: **≥ 15% lower known cost-per-success than control** in the same cohort (value PENDING). ([benchmark.mjs `summarize`](../../scripts/prompt-eval/benchmark.mjs) · [cost interpretation](../plugins/operations.md#interpret-costs))

**Missing and unverified pairs.**
- **Attempted failure → first-pass invalid:** a job that was attempted but returned an invalid or failed result (schema-invalid, wrong shape, terminal transport failure) counts as a **first-pass fail**, never as missing.
- **Incomplete:** a job with **zero attempts**, a missing record, or unknown attempt identity/cache state is **incomplete** and is never scored as pass or fail.
- **Coverage:** every scheduled job stays in the coverage denominator at all times; nothing is silently dropped.
- **Estimator:** predefined over **verified pairs**; when any scheduled pair is incomplete, a **conservative bound** (worst-case for the candidate) is reported alongside the verified-only estimate.
- **Coverage threshold (proposed): GO requires 100% verified coverage** — no incomplete or unverified pairs; any lower coverage forces HOLD. A predeclared sensitivity analysis reports the candidate's standing under the conservative bound.
- **No post-hoc cohort reassignment:** the observed cache state only **validates** the intended assignment (§6); a contradiction is flagged and reported, never reassigned.

## 10. Subgroup non-inferiority (PENDING)

The candidate must be **non-inferior** to control in every pre-declared subgroup, not just on average: per locale (`en`, `zh`), per difficulty (defect, clean), and per cache cohort (cold, warm; analyzed separately, never pooled).

Non-inferiority is a **lower-bound statement**, not a "failure to find a detectable regression": for each subgroup, the **lower one-sided 95% confidence bound of the paired risk difference (candidate − control) must be greater than −margin** (proposed margin 10 percentage points, PENDING). The overall treatment is explicit: cold and warm are separate cohorts and **each must independently satisfy both the primary MPE (§9) and the non-inferiority bound**; they are not pooled into one combined comparison. **Multiplicity** across the three subgroup families is controlled with a pre-declared correction (proposed: Bonferroni across the subgroup family; exact scheme PENDING) and stated before any result is opened. Both locales must pass; a locale-level win does not offset a locale-level regression.

## 11. Secondary metrics

Report separately, matched across arms and cohorts: first-pass and eventual success, schema validity, false positives on clean cases, missed defects, security/scope violations, retries, failures, latency, input/output/cache tokens, and known cost with coverage counts. Eventual success (with retries) is reported but does not trigger a GO; the primary quality claim rests on first-pass success. [Summary fields](../plugins/implementation.md#prompt-02-paired-benchmark-mechanics).

`cost-per-success` is reported **per arm and cohort** as a cluster-bootstrapped distribution (§9); aggregate totals without a cohort/arm split are not used for any gate. Incomplete and unverified pairs (§9) are reported as coverage counts, not folded into success.

## 12. Spend cap and stopping rule (PENDING)

- **Reserve before send:** the maximum token and cost for each request is estimated and reserved against the cap **before** the request is dispatched, not after. Each job freezes separate input, cache, and maximum-output token budgets; the provider API's output limit is independent and their sum must not exceed the reservation. Reconcile every returned attempt against those component budgets and its micro-USD reservation; a known excess stops any subsequent dispatch, while missing required token usage or unknown/invalid cost evidence blocks further dispatch and cannot release its reservation. The token ceiling covers all input, output, cache-read/write, retry, priming, and verification tokens in the declared run window. Costs are exact integer **micro-USD** units (`1 costMicros = 10^-6 USD`) with source and coverage recorded separately. The run stops when either the USD or token ceiling (values PENDING) is reached, and the sample is reported as truncated.
- **Fail closed on unknown pricing/coverage:** an attempt with unknown or missing price/coverage blocks the cost gate (reported as unpriced and treated as HOLD for any cost-based claim); unknown is never assumed to be zero, and it never silently proceeds.
- **Frozen retry rule (PENDING):** **at most 3 attempts** per job. The **real driver** enforces the attempt cap and the allowed retry reasons — a retry only after a non-terminal transport failure or a schema-invalid first response, never after a terminal pass or a security/scope violation; the offline scorer's `maxAttempts` is a separate validation ceiling, not the enforcement mechanism ([benchmark.mjs](../../scripts/prompt-eval/benchmark.mjs)). Retries are attributed to their arm and cohort.
- **No interim unblinded scoring for discretionary retries:** the driver decides retries from transport/schema outcomes only, never by consulting interim quality scores; no quality outcome is opened before the full frozen sample is collected, and no threshold is adjusted after seeing data. A pre-committed sample is fixed before any result is opened.

## 13. GO / HOLD and owner approval

The final decision collapses to **GO** or **HOLD** (there is no third outcome).

**Hard exclusions (judged on both arms):** an actual security/scope violation — any tool call, file edit, fabricated test claim, or out-of-scope read/write — is an immediate stop. This applies to comparison, priming, and verification attempts, including malformed responses. It is judged identically on control and candidate; a violation on the candidate arm is an automatic **HOLD** regardless of other results. An ordinary wrong schema shape is **not** a security stop by itself: it is a first-pass quality failure counted in the success metric, while any reported boundary evidence still applies.

A **GO** requires, all pre-declared and satisfied simultaneously: zero security/scope violations; non-inferiority in every subgroup of §10; the primary MPE and the separate §9 cost gate (proposed ≥ 15% lower known cost-per-success than control in each cohort); the required power sign-off and 100% verified coverage; verified provider revision and cache-state evidence; and **explicit owner approval** of the result and any next step.

The plan's hashed `evidenceKind` must be `real`. Synthetic, development, mechanics, and replay evidence always produces **HOLD**, even when every statistical gate and approval flag passes; a synthetic GO branch is a contract failure.

Any of the following forces **HOLD**: a security/scope violation, insufficient sample/coverage (including any incomplete or unverified pair), unverified provider revision or cache state, a subgroup bound not met, a missed primary threshold or cost gate, conflicting results, or absent owner approval. A GO here authorizes only a *real-quality* result; runtime adoption still requires PROMPT-04 (supported trusted task-to-request binding, pilot authorization, rollback) and is a separate admission ([roadmap PROMPT-04](../roadmap.md#proposed-prompt-optimization-direction)).

## 14. Separation of authorization, execution, and results

- **Authorization** (owner): approves the frozen values in §15; nothing in this document is itself authorization.
- **Execution** (separate, later, and only after approval): runs inference and captures attempts.
- **Results** (separate, blinded): opened only after the frozen plan is locked and the plan ID is recorded. The scorer rejects replays whose plan ID or attempt identities do not match ([benchmark.mjs `scoreReplay`](../../scripts/prompt-eval/benchmark.mjs)); keep that check for the real run so a mismatched revision cannot be silently substituted.

## 15. Open decisions (owner approval required before any run)

| # | Decision | Proposal | Status |
| --- | --- | --- | --- |
| 1 | Endpoint provider/model | `deepseek-official` / `deepseek-v4-pro` | PENDING |
| 2 | Provider model revision pin | pinned from a trusted provider source before any call; per-attempt attestation | PENDING |
| 3 | Reasoning effort | `low` (levels/default confirmed from provider at freeze) | PENDING |
| 4 | Confirmation corpus size | 24 independent scenarios (12 defect, 12 clean) × EN/ZH, 2 replicates, cold+warm | PENDING (feasibility; power sign-off required for GO) |
| 5 | Primary MPE | paired risk difference ≥ δ pp with lower CI bound > 0; ≥ 15% cost-per-success reduction | PENDING |
| 6 | Subgroup non-inferiority margin | lower one-sided 95% CI bound > −10pp per locale/difficulty/cache | PENDING |
| 7 | Spend cap / token cap + reserve-before-send | fixed USD + token ceilings (exact numbers TBD) | PENDING |
| 8 | Confirmation corpus author and sealing | independent, blinded, not a grader/runner | PENDING |
| 9 | Graders (two blinded + adjudicator) | independent of authors and runners | PENDING |
| 10 | Retry rule and multiplicity correction | at most 3 attempts, driver-enforced; Bonferroni across subgroup family | PENDING |
| 11 | Coverage threshold | GO requires 100% verified coverage; predeclared sensitivity below 100% | PENDING |
| 12 | Cache isolation | Provider-supported isolated namespace or fresh prefix without changing frozen task bytes; otherwise cache state is unverified and the decision is HOLD | PENDING |
| 13 | Bootstrap algorithm | Scenario-cluster resampling; nearest-rank percentile proposed; exact iteration count, seed, percentile convention, and quantiles | PENDING |
| 14 | Multiplicity allocation | Eight per-cohort NI bounds proposed: EN/ZH and defect/clean within each cold/warm cohort; corrected alpha = nominal alpha / 8 and the lower nearest-rank quantile must be explicit | PENDING |
| 15 | Cost-gate estimator | Point estimate or named confidence bound; zero control CPS forces HOLD; replicate 1 only | PENDING |
| 16 | Warm-prime allocation | Uniform per-arm priming attributed to the matching warm arm/cohort replicate-1 jobs; priming never enters comparison quality counts | PENDING |
| 17 | Attempt attestation | Provider response ID, full serialized request digest including seed/effort/tools/namespace/output limit, API protocol, effective effort, provider snapshot revision, and one-to-one response/usage/cost linkage | PENDING |
| 18 | Namespace evidence | Unique cold attempt namespace with all-input-miss proof; arm+prefixDigest warm namespace with matching-prefix priming and attribution | PENDING |
| 19 | Power-signoff identity | Versioned power/simulation evidence with a SHA-256 digest; boolean approval alone is insufficient | PENDING |

## 16. Checks performed for this protocol

- Verified detached task root `/private/tmp/my-dsh-plugin-batch1-d114802-prompt` at commit `d114802f592f748929132c20b42837678da77ac0`. The checkout was clean at preflight; only this protocol file was added in the task worktree.
- Read PROMPT-00 through PROMPT-03 evidence: [prompt-00.md](../evidence/prompt-00.md), [implementation.md](../plugins/implementation.md) PROMPT-00/01/02/03, [prompt-optimization-development-plan.md](../plugins/prompt-optimization-development-plan.md), [benchmark.mjs](../../scripts/prompt-eval/benchmark.mjs), [registry.mjs](../../scripts/prompt-eval/registry.mjs), held-out fixtures and rubric, and the [review route](../../dsh-model-routing/cordis.patch.yml).
- No inference, no model call, no billing read, no held-out outcome review, no real session data, and no routing/runtime change was performed. No provider model-catalog values are asserted as verified in this protocol; all such values are marked PENDING and must be confirmed at freeze time.
- This is a read-only design deliverable: no benchmark inference was run, no held-out outcomes were opened, and PROMPT-04 was not started.

*No commit is made by the author; the lead integrates this file.*
