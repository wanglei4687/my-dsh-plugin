# Plugin information pages — configuration audit snapshot

Date: 2026-12-10 · Status: **point-in-time snapshot (will go stale)** · Scope: personal DSH Desktop / Web

Companion to [`plugin-information-design.md`](../ui/plugin-information-design.md) (the durable specification). Values in this file describe one inspection of the working tree on the date above. Re-run the inspection before relying on any value; update this file or add a new dated snapshot rather than editing the specification.

## Inspection scope

This review used the **current working tree**, including pre-existing uncommitted changes. It did not replace those changes. This is a file/configuration audit, not proof that a running Desktop process has reloaded the configuration or can reach every provider.

Sources:

- `dsh-memory/{cordis.patch.yml,index.js,client.js}`
- `dsh-model-routing/{cordis.patch.yml,index.js,client.js,policy.js}`
- `dsh-observability/{cordis.patch.yml,index.js,client.js,writer.js}`
- `scripts/ui/shared-ui-kit.js` and existing workflow trace documents
- Desktop profile `~/.dsh/profiles/desktop/package.json`, `cordis.yml` and relevant non-secret fields in `cordis.patch.yml`

The Desktop profile links all three plugins to this checkout and includes them in its bundle list. Its root configuration describes bundle patches followed by the profile patch and optional command-line overlays. No running-process overlay or authenticated live endpoint was inspected.

## Findings

| Area | Inspected configuration | Design consequence |
| --- | --- | --- |
| Memory controls | `enabled: true`, `autoSave: false`, `autoRecall: true` | Display “Automatic save off / Automatic recall allowed”. These are tool-policy permissions, not evidence that a recall ran. |
| Embedding | Ollama default provider; `http://127.0.0.1:11434/v1`; `qwen3-embedding:0.6b`; 1024 dimensions | Keep model and dimensions in health/details. Configured endpoint does not imply connectivity or verified revision. |
| Storage | All three use explicit `~/.dsh/<plugin>/...sqlite3` paths | Full paths belong in configuration/details; main page shows status and sample time. |
| Routing | `engineVersion: v2-shadow`, `shadow: true`; learning/escalation/semantic disabled; `jev: false`; `localOnly: false` | Show V1 selection with V2 comparison separately from passive call observation. Do not label all routing “inactive”. |
| Authorization | `respectHostAuthorization: true`; host selection enabled with six matching allowed provider/model pairs | Distinguish configured, enabled, host-authorized, provider-available and request-eligible. Six allowed pairs do not prove six usable endpoints. |
| Configured models | Six enabled routes; all declare `tier: frontier` | Use readable names and full provider/model identity in details. Tier is not a price label. |
| Default main model | Desktop profile: `moonshotai/kimi-k3.1-pro` | Label “Host default”; do not imply that every session uses it. |
| Workflow traces | Enabled; 30-day retention; 256 MiB budget; queue 2048; batch 64; flush 250 ms | Show normal capture status quietly; surface dropped/stale/failed capture when present. |
| Capture controls | Tool arguments, raw prompts and raw responses disabled | Show “Not captured” when absent. Never render an empty body as successful capture. |
| Export | `exportEnabled: false`; current validator rejects true | Do not offer a functioning export control or suggest toggling it on. |
| Local price table | Contains DeepSeek V4 Pro only; unused legacy Kimi entry removed | Only **1 of 6 configured route identities** matches this table. This is table coverage, not measured cost coverage. |

The unused legacy Kimi pricing entry was removed following this review. Price-table coverage remains incomplete: the missing identities are DeepSeek Flash, Kimi K3.1 Pro, Kimi K3.1 Pro HighSpeed, GPT-6.2 Sol and Claude Sonnet 5.5 (each with its exact configured provider). Do not reuse retired-model rates for K3.1 or present the listed rates as current vendor prices. Existing captured provider costs may independently supply cost evidence; show actual per-call provenance. A later pricing update should verify rates and effective dates before editing configuration.

## Task policy mapping

Names below abbreviate the configured identities, not externally verified product capabilities.

| Task | Candidate order / pin | Strategy | Fallback |
| --- | --- | --- | --- |
| Plan | Kimi K3.1 Pro → HighSpeed → GPT-6.2 Sol | Priority | Eligible pool |
| Design | Claude Sonnet 5.5 → GPT-6.2 Sol → Kimi K3.1 Pro | Priority | None |
| Debug | GPT-6.2 Sol → DeepSeek V4 Pro → Claude Sonnet 5.5 | Ranked | Eligible pool |
| Edit / routine | DeepSeek Flash → Kimi HighSpeed | Priority | Eligible pool |
| Edit / complex | DeepSeek V4 Pro → GPT-6.2 Sol → Claude Sonnet 5.5 | Ranked | Eligible pool |
| Review / unknown | DeepSeek V4 Pro | Legacy pin | Existing pin resolution semantics |
| Vision | GPT-6.2 Sol | Legacy pin | Existing pin resolution semantics |
| Summary | Kimi HighSpeed | Legacy pin | Existing pin resolution semantics |
| Research | Kimi K3.1 Pro | Legacy pin | Existing pin resolution semantics |
| Write | Claude Sonnet 5.5 | Legacy pin | Existing pin resolution semantics |
| Retrieval / format | DeepSeek Flash | Legacy pin | Existing pin resolution semantics |

The Strategy column records the configured binding. With this `v2-shadow` configuration, V1 selects the first eligible configured candidate for both `priority` and `ranked` bindings. V2 evaluates ranked candidates for comparison. Display `configuredStrategy`, `actualStrategy`, `fallbackUsed`, rejected candidates and `pinStatus` from event evidence. `taskModel.edit`, when present, takes precedence over `editModels`.

## V2 comparison weights

| Complexity | Quality | Cost | Latency | Reliability | Preference |
| --- | ---: | ---: | ---: | ---: | ---: |
| Trivial | 25 | 30 | 20 | 10 | 15 |
| Low | 35 | 25 | 15 | 10 | 15 |
| Medium | 55 | 10 | 10 | 15 | 10 |
| High | 70 | 5 | 5 | 10 | 10 |
| Expert | 80 | 2 | 3 | 10 | 5 |

These are configured weights and capability priors, not benchmark results. In the inspected `v2-shadow` setup, the V2 comparison is not the applied selector. Missing latency, price or outcome samples must remain visible in score details.

## Reload note

A running process must reload the bundle to use the updated observability price table. The design-consequence column above is summarized as durable display rules in section 2 of the specification; this file keeps the concrete values.
