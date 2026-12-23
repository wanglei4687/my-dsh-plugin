# PROMPT-02 offline Messages adapter

**23 December 2026 · Accepted at offline synthetic loopback scope · Real quality and cost remain HOLD**

Base `e84c1fc1ee4ced08394dca365074d11c539f2812`; detached `.worktrees/PROMPT-02-ADAPTER`; Node `v26.5.0`; installed DSH/SDK target `0.3.0-rc.4`. The package adds only the [Messages adapter](../../scripts/prompt-eval/prospective-messages-adapter.mjs) and its [loopback tests](../../scripts/prompt-eval/prospective-messages-adapter.test.mjs). It does not change the prospective plan, driver, scorer, Model Provider, production routing or the real-run authorization gates.

## Delivered contract

`createProspectiveMessagesAdapter` supplies `cacheAttestation` and `transport` for synthetic prospective plans. It accepts only an explicit-port HTTP URL on numeric `127.0.0.1`, rejects credentials and external hosts, and does not follow redirects. Real plans are rejected by both adapter entry points before dispatch; the existing driver also retains its independent `real-adapter-unavailable` stop.

The adapter validates the frozen request and maps it to an actual Messages wire body containing `model`, `messages`, `tools`, `thinking.type`, `output_config.effort`, `max_tokens`, `seed` and `user_id`. Missing fields, request mutation and namespace mismatch stop before HTTP dispatch. The SHA-256 of the exact transmitted body is bound to the cost receipt and cache evidence.

The loopback SSE contract validates both the SSE `event:` name and JSON `data.type`, rejects errors, unknown events, tool or non-text activity and unsafe termination, and requires one safe start/delta/stop sequence. Response identity, deployed snapshot and explicit `effective_effort` must match the frozen plan. Usage is normalized as `cacheMiss=input_tokens`, `cacheRead=cache_read_input_tokens`, `input=cacheRead+cacheMiss`, with independent `cacheWrite=cache_creation_input_tokens`. Cost and cache receipts bind the response ID and actual wire digest.

Warm priming requires cache creation or an explicit persistence attestation. Warm comparisons require explicit attribution to the matching prefix digest and recorded prime response ID; pure cache reads alone do not prove persistence or attribution. Cold isolation is a synthetic fixture declaration, not deployed-provider evidence. Duplicate provider IDs and unbounded prime evidence are rejected.

A malformed review response retains its original text, usage and cost so the existing driver can perform its single schema-invalid retry and independent safety review can inspect the malformed content. HTTP and evidence failures remain fail closed.

## Verification and review

- Focused adapter suite: **47/47 passed**, zero skipped.
- Existing Prompt suites plus the adapter and owner-scoped metadata contract: **180/180 passed**, zero skipped.
- Default `node .agents/skills/dsh-plugin-dev/scripts/verify.mjs`: **api passed**, including **1350/1350** repository tests, documentation, plan and installed RC4 SDK probes. The Prompt-focused suites above supplement the repository test inventory; their counts are not added to the default-gate count.
- The detached worktree lacked the nested Harness checkout, leaving 22 optional documentation references unverified. Missing task-local dependencies were installed from the Memory lockfile and exact RC4 Model Provider test versions before the successful run.
- Host-native `kimi-code/k3.1-pro` performed feasibility analysis and implementation. A fresh independent `pro-max` reviewer identified real-evidence labeling, effective-effort, SSE safety, cache attribution and malformed-response evidence defects. Corrections were regression-tested and the final targeted re-review returned **ACCEPT at offline synthetic loopback scope**, with no remaining P0/P1/P2. Provider token and cost usage for these host-native child calls was not exposed.

## Remaining acceptance

The response headers and SSE fields in this package are synthetic loopback attestations. They establish adapter mapping and refusal behavior only. No deployed provider request contract, snapshot identity, effective-effort signal, cache isolation, prime persistence, per-attempt price or cost receipt was exercised. No real inference, credential, live profile, provider account, billing service or production database was used.

Real execution remains unavailable until a trusted deployed provider/cache adapter supplies the protocol's required evidence. The prospective protocol's endpoint, corpus, sample, budget and stop rules still require owner approval. Real quality and actual Token/cost remain HOLD, and PROMPT-04 retains its separate admission gates.
