# DSH model routing design

The plugin targets DSH Desktop `0.2.3-alpha.2` in a single-user setup with local and cloud models. Its goal is to spend less on routine delegated work while preserving reasoning quality on difficult tasks. DSH owns the main session's model and starts each subagent. The plugin recommends a child model and can dispatch a small set of explicitly enabled background calls. Installation and configuration examples are in the [project README](../README.md).

## Where selection happens

| Request | Behavior | Reason |
|---|---|---|
| Main conversation | Forward the original request and chunks. With shadow observation enabled, record a hypothetical choice for an ordinary turn using a frontier floor. | Ordinary loop requests lack a reliable task label. Copying a loop request also loses the object identity DSH uses to recognize it. |
| Child task | The lead agent calls `select_subagent_model` before native delegation. DSH checks the selected provider and model when starting the child. | The delegation prompt identifies the task. One selection can cover an entire multi-step task. |
| Session title, compaction, timeline report | With `routeAuxiliary` enabled, choose an eligible route at or above the purpose's minimum tier. An explicit `auxiliaryTiers` map replaces the default map, which assigns all three purposes to `cheap`. | These callers provide an explicit purpose, so the plugin can apply a rule without inferring intent from prompt length. |
| Tool authorization review | Preserve the host-selected reviewer. A linked private child blocks a reviewer outside its declared local routes. | Changing the reviewer changes who decides whether a pending tool may execute. |

The shipped configuration enables shadow observation with an empty route list. Add concrete routes to expose the delegation tool. Both active auxiliary routing and Jev selection require opt-in. See the [bundle defaults](../cordis.patch.yml) and [DSH integration](../index.js).

## How a child model is chosen

1. Read the current Host `subagentModelSelection` allowlist and intersect it with the configured provider/model pairs. A missing or invalid allowlist produces an empty pool.
2. Apply locality, tool, image and combined context requirements. Locality and tool support require explicit configuration. Use the smaller of the configured and adapter-reported context windows when both exist. A candidate needs a known window large enough for the requested budget.
3. Start retrieval, formatting and summaries at `cheap`, edits at `mid`, and planning, review and unknown tasks at `frontier`. Move upward until a tier has an eligible candidate. Configuration order breaks ties. An empty pool returns a null route and the lead agent is instructed to stop delegation.
4. If `jev` is enabled, the task permits cloud decisions, and the chosen tier has multiple eligible candidates, send the short task summary and candidate descriptions to the OpenRouter Decisions API. Accept a valid choice from `typesafe/jev-1.14` with confidence of at least 0.7. An unavailable key, failed request, five-second request timeout or uncertain answer falls back to configuration order. Caller cancellation propagates.
5. Pass the selected pair to the native subagent tool and prepend the returned `descriptionPrefix` to the child description. DSH persists this marker in the child's descriptor.

For example, a review with one eligible frontier model goes directly to that model. A second eligible frontier model makes Jev selection possible. A cheap model remains ineligible for that review regardless of its price. See the [selection policy](../policy.js).

## Locality and session recovery

The marker contains a recommendation ID. The plugin checks that the descriptor belongs to the child, looks up the issued recommendation and verifies its parent session ID. It can recover that record from the SQLite recommendation index after a restart. A linked local-only child uses declared local routes for its calls and nested selections, and skips Jev. A tagged child with a missing or mismatched record also blocks remote original calls.

For unidentified sessions and unlinked children, new plugin routing decisions are limited to local candidates. An independently created child without the marker still uses DSH's ordinary dispatch for original calls. Device-wide locality therefore also depends on host configuration. Keep the database available across restarts, and set `local: true` only for endpoints that actually run locally.

## Context limits and stream failures

Delegation uses the combined input and output budget supplied by the lead agent. For auxiliary requests, the plugin estimates message tokens with DSH's token meter and includes the system text, tool schemas and tool history. It rounds up the input estimate with 25% headroom and adds the requested output limit, defaulting to 4,096 tokens when omitted. This is a heuristic. Chinese text and model-specific tokenizers can exceed the estimate. Image-bearing auxiliary requests have an unknown visual budget: they pass through to the original model unchanged instead of entering active routing, and their observation row records null proposals. A linked private child's locality check still applies to the passthrough.

Shadow and active streams share candidate resolution and ordering. A shadow decision may query adapter metadata and records what the policy would have selected. Only active auxiliary routing reissues the call. It preserves the original purpose and tracks reissued objects in a private `WeakSet` to prevent recursion.

On HTTP 429 or 5xx, the next eligible candidate can be tried only before the first chunk reaches the consumer. Each candidate gets one attempt. After any forwarded chunk, including a tool-call fragment, the plugin propagates the outcome. This prevents combining partial output from two models. An empty pool yields `NO_ELIGIBLE_ROUTE`. The host retains responsibility for loop retries. See the [auxiliary dispatcher](../auxiliary.js).

## Audit and evaluation

The plugin's `databasePath` option accepts an absolute filename or a path starting with `~/`, expanded against the DSH user's home directory. The Routing tab displays the resolved filename.

Events are stored in `~/.dsh/model-routing/routing.sqlite` by default using the DSH Node runtime’s built-in SQLite driver. The `routing_events` table stores indexed event identity, session, kind and recommendation fields alongside the complete JSON event. SQLite WAL mode supports concurrent readers. The selector persists the recommendation before returning its marker. Each row includes a unique ID and a configuration fingerprint. Raw prompts, summaries and credentials are excluded.

| Question | Evidence |
|---|---|
| Which child route did the plugin recommend, and did DSH start it? | Join `delegation-recommendation` and `delegation-start` by `recommendationId`. Check the parent and child session IDs and the route in the child's descriptor. |
| Which adapter received an auxiliary attempt, and why did it retry? | Group `auxiliary` rows by `logicalId`. Inspect the attempt number, dispatched route, outcome, retry flag and available usage. A gateway can select a further upstream model. |
| Did a linked child turn finish? | Inspect `delegation-turn` by recommendation, child session and turn. Task acceptance requires a separate test or review. |
| Would a different route have helped? | Shadow rows record the hypothetical choice at every tier floor (`proposals.cheap`/`mid`/`frontier`) alongside the operative `proposed`, so offline analysis can ask which tier would have sufficed. Measure quality and billed cost by executing comparable tasks from the same input or repository state. |

### Routing conversation tab

Open **Routing** in a DSH conversation to inspect recent events. The tab starts with the current session when a session ID is available. **All sessions** adds the session ID to each row. Use **Refresh** to read the latest records. Rows are newest first and grouped by local calendar date.

| Event | Model and action shown |
|---|---|
| Shadow | The original request model and **Observed only**. Expand the action to see the hypothetical candidate or the recorded reason for an empty choice. Historical entries without a reason display **Reason unavailable**. |
| Auxiliary | The dispatched adapter, with the requested model in the action details. An exhausted pool shows **No dispatch**. Each retry attempt has its own row. |
| Delegation | A recommendation identifies the suggested model. A child start shows the descriptor model. Calls and turn completions appear as separate events. |
| Privacy block | **Blocked** identifies the policy action. |

**Events** counts audit records. **Delegation events** includes recommendations, starts, calls and turns. **Reported tokens** sums available per-call usage across the selected session scope. **Call duration** measures the stream or dispatch attempt. **Finish reason** shows the recorded outcome, including ordinary tool calls and errors.

The owner-only `/model-routing/state` endpoint summarizes all stored records in the selected session scope. Kind filters apply before pagination. A page defaults to 200 rows (maximum 1,000). Pass `nextCursor` as the next request’s `before` value for older entries. The cursor uses insertion sequence, including for records with equal timestamps. Summary counters and rows come from a single read transaction. The client loads on mount, scope changes, filter changes and manual refresh. The host provides React, locale registration and the `conversation.view` slot.

Run `npm test` for the [regression suite](../test/routing.test.js). It covers authorization and tier floors, private delegation and recovery, reviewer pinning, shadow and active candidate agreement, context boundaries, pre-output retries, and Jev fallback behavior. The suite uses simulated services. To check the Desktop integration, delegate a read-only task and trace it from recommendation to child start and turn completion.

To evaluate the project's cost goal, compare a fixed strong model, deterministic delegation and Jev-assisted delegation on representative retrieval, editing and reasoning tasks. Track first-pass success and total cost per successful task, including decisions, retries and rework. Report elapsed time and actual billing separately from token estimates. A measured gain on those tasks is the basis for expanding routing coverage.
