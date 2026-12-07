# DSH model routing

A local DSH Desktop plugin for baseline 0.2.3-alpha.2. The lead agent can select a concrete child model at delegation. An observation listener records how a tier policy would classify ordinary requests. Two optional features enable active routing for auxiliary calls and Jev-assisted child selection.

## Install and configure

Install the local bundle from the DSH Desktop plugin manager using the package directory or a tarball built with `npm pack`. The bundled Cordis patch ships two frontier routes — `deepseek-official/deepseek-v4-pro` (text-only) and `moonshotai/kimi-k3` (with vision) — plus `taskModel` pins for `plan`/`review` → `moonshotai/kimi-k3` and `edit`/`unknown` → `deepseek-official/deepseek-v4-pro`; replace these with models you have installed and authorized before use. For child selection, the default mode (`respectHostAuthorization: true`) intersects the configured routes with the Host `subagentModelSelection` authorization list: enable that setting, populate `allowedModels` with exact provider/model pairs, and enable `modelSelection` on the native subagent tool instance. With `respectHostAuthorization: false` the selector consults only the configured routes — a single point of configuration — and the host setting can stay disabled. Configure the LLM providers themselves in DSH.

Edit the routing entry's config in the bundle patch before installation, or in the installed entry. Example configuration follows. Replace the illustrative model names, provider IDs and capability declarations with those of your own installations.

```yaml
enabled: true
databasePath: "~/.dsh/dsh-model-routing/routing.sqlite3"
shadow: true
routeAuxiliary: false
auxiliaryTiers:
  session-title: cheap
  compaction: cheap
  timeline-report: cheap
localOnly: false
jev: false
# false: the selector uses only the routes below (single-point configuration).
# true (default): intersect with the host subagent-model selection allow-list.
respectHostAuthorization: false
# Pin a task class to one concrete model, independent of tier. Accepts the
# 'provider/model' shorthand (or { provider, model }). The pinned model must
# still satisfy the request; unpinned tasks fall back to the tier rule.
taskModel:
  plan: kimi/your-long-context-model
  review: kimi/your-long-context-model
  edit: deepseek/your-reasoning-model
routes:
  - provider: ollama
    model: your-local-model
    tier: cheap
    local: true
    tools: true
    contextWindow: 32768
  - provider: deepseek
    model: your-reasoning-model
    tier: frontier
    tools: true
    description: Multi-step reasoning and architecture review
  - provider: kimi
    model: your-long-context-model
    tier: frontier
    tools: true
    description: Long-context document analysis
```

## Delegation

With configured routes, the plugin registers `select_subagent_model` and adds guidance for the lead agent to call it before the native subagent tool. The input includes a short summary, task class, combined token budget, and explicit tool, image and privacy requirements. Pass the returned provider and model to DSH and prepend the returned `descriptionPrefix` to the native subagent description. The child retains this marker in its durable descriptor. The router checks the recommendation ID against its own audit record and the child's parent session, including after a plugin restart. A null route means stop delegation. The host validates the selected pair again when starting the child. This guidance depends on the lead agent calling the selector. It cannot enforce policy on independently issued DSH calls.

The Routing tab's delegation panel correlates a recommendation recorded in the parent session with the child session's `delegation-start` and `delegation-turn` events by `recommendationId`. A parent-scope view therefore shows the child's lifecycle — recommended (no start recorded yet), started, or the latest turn outcome such as `completed` — alongside the child session, the requested provider/model, the turn count and the last outcome. The recommendation record stores the task summary truncated to 120 characters for display in this panel.

Retrieval, formatting and summary tasks start at the cheap tier, edits at mid, and planning, review and unknown tasks at frontier. Selection can move up to the first eligible higher tier. Configuration order breaks ties. An explicit `taskModel` pin overrides the tier rule entirely: a task mapped to a specific model resolves to that model whenever it remains eligible (authorized, capable, within context), and falls back to the tier rule when it is not. With the default `respectHostAuthorization: true`, only host-authorized routes qualify for delegation; with `false`, every configured route qualifies (subject to capability and context checks). Runtime context capacity and configured limits are intersected. Unknown required capabilities disqualify a route. Declare tool support and local endpoint ownership explicitly. Runtime image modality declarations take precedence over a configured positive claim.

Set `jev: true` to use the OpenRouter Decisions API when multiple eligible candidates share the chosen tier. Supply the `OPENROUTER_API_KEY` Desktop credential. A process environment key is used only if the credentials service is absent. The request contains the task summary and candidate descriptions. The fixed Jev 1.14 decision model may choose an eligible candidate within five seconds. A missing key, error, invalid choice, or confidence below 0.7 falls back to configuration order. This threshold is an initial policy choice. Local-only tasks skip remote decisions. [Decisions API example](https://openrouter.ai/blog/insights/what-is-jev/)

## Stream behavior and privacy scope

Shadow observation forwards the original stream and evaluates the hypothetical route using the same metadata resolution, capability checks, tier floor and candidate ordering as active auxiliary routing. Metadata discovery may contact the configured adapter. The shadow selection itself makes no generation or Jev call. Ordinary turns use a hypothetical frontier floor as the operative choice; each row additionally records the hypothetical pick at every tier floor (`proposals.cheap`/`mid`/`frontier`), so the audit can answer which tier would have sufficed. Excluded purposes have no proposed model.

When enabled, active auxiliary routing handles session titles, compaction and timeline reports by default. An explicit `auxiliaryTiers` map replaces this list. Omit a purpose to keep its original model, or set its minimum tier to `cheap`, `mid` or `frontier`. Authorization reviews always retain the host's reviewer. A private child whose reviewer is outside the local allowlist receives a terminal error before dispatch.

The plugin retries another eligible route on HTTP 429 or 5xx only before forwarding the first chunk. Image-bearing requests have an unknown visual budget: they bypass active auxiliary routing and pass through to the original model unchanged (observed with null proposals), instead of failing; a linked private child's locality check still applies to the passthrough. Other auxiliary budgets use DSH token-meter message estimates, character estimates for system text, tool schemas and tool history, 25% input headroom and the requested output budget (4096 by default). These are heuristics and can underestimate tokenization on a specific model, particularly for Chinese. Child selection instead accepts the caller's estimated combined budget.

Local-only recommendations restrict their linked child's calls and nested selections to declared local routes. Unidentified sessions and unlinked children receive only local candidates for new plugin routing decisions. A lost or mismatched record for a tagged child also blocks original calls to undeclared or remote targets. Independent native delegations without the marker keep host control of ordinary calls. Configure the host separately for device-wide locality.

## Audit and verification

Routing uses SQLite through the DSH runtime's built-in `node:sqlite` module. Set `databasePath` in the model-routing plugin configuration to an absolute filename or a filename beginning with `~/`. The default is `~/.dsh/dsh-model-routing/routing.sqlite3`. For example, on macOS you can use `~/Library/Application Support/dsh-model-routing/routing.sqlite3`. Missing parent directories are created on first access. Changing the path opens the database at the new location. With a custom `logFile` and no explicit `databasePath`, the database uses that legacy filename plus `.sqlite3`.

When the new default file is missing and the previous default `.sqlite` database exists, the plugin initializes the `.sqlite3` file from a consistent SQLite snapshot, including committed WAL entries. Explicit database paths continue to take precedence.

On the first storage access, the plugin imports events from the configured `logFile` or `decisions.jsonl` in the default storage directory, falling back to the earlier `~/.dsh/model-routing/decisions.jsonl`. It preserves the source file. New events go directly to SQLite. Subsequent opens skip an unchanged source and rescan a changed source. Event IDs deduplicate repeated imports. Older records without IDs use a deterministic key derived from the source path, line number and content. Blank or malformed JSONL records are skipped. The Routing tab aggregates all saved events in scope and pages through older records.

Each row has a unique ID and policy fingerprint. Shadow records capture the requested and hypothetical routes. Active auxiliary attempts share a logical ID and identify the actual adapter dispatch, outcome, elapsed time and available usage. Use `recommendationId` to join the selector decision, child start (including parent/child session IDs and initial route), model calls and turn outcomes. Use the session ID to distinguish multiple activations. DSH turn completion records operational status. Quality acceptance, external-provider activations, and actual billed costs require separate evidence. Keep the database available at the configured path when resuming linked sessions. A gateway may route an adapter request onward. Raw prompts and credentials are excluded; task summaries are stored truncated to 120 characters.

Run `npm test` for local regression checks. For a Desktop smoke test, start with shadow enabled, send a normal message, and inspect a shadow row. Configure two authorized routes, ask the lead agent to delegate a read-only task, then compare the selector result with the native subagent tool arguments. To evaluate savings, compare matched tasks against a fixed strong model and record first-pass success, total cost including retries, and elapsed time.
