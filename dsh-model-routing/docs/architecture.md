# DSH model routing architecture

The plugin advises the lead agent on child model selection, observes ordinary DSH streams, and can dispatch selected auxiliary requests itself. The [bundle configuration](../cordis.patch.yml) starts with shadow observation enabled and an empty route list. In that state, requests still produce audit rows and the Routing tab can read them. Adding routes registers the delegation selector. Active auxiliary dispatch requires a separate opt-in.

## Runtime paths

| Entry point | Decision and effect | Source |
| --- | --- | --- |
| Cordis plugin activation | Validates configuration, fingerprints it, installs global stream and session listeners, and registers the state endpoint when the web server is available. Opens one store lazily per plugin instance and closes it on disposal. | [index.js](../index.js) |
| Lead agent calls `select_subagent_model` | Intersects configured routes with the host's live allowed pairs, checks requirements, chooses a tier, and persists the recommendation before returning the provider, model and description prefix. The lead agent passes these to the native subagent tool, which owns child creation. | [index.js](../index.js), [policy.js](../policy.js) |
| DSH emits `llm/stream` | Active auxiliary dispatch runs first for configured text-only purposes. Other requests pass the linked-child locality check before reaching the original stream. Shadow mode forwards original chunks and evaluates proposals during stream finalization. | [index.js](../index.js), [auxiliary.js](../auxiliary.js) |
| DSH emits `session/event` | For a linked child, its own descriptor and turn-end events produce start and outcome records joined to the recommendation. | [index.js](../index.js) |
| Owner opens the Routing tab | The web client fetches the owner-only state endpoint, displays session or global totals and pages backwards by sequence number. | [client.js](../client.js), [routing-store.js](../routing-store.js) |

## Selection and dispatch

Delegation takes a caller-supplied combined token budget. Retrieval, formatting and summary start at cheap, edits at mid, and planning, review and unknown tasks at frontier. The first eligible tier at or above the floor wins. Configuration order breaks ties. Optional Jev selection sends the summary and candidate descriptions to OpenRouter only for a non-local-only decision with multiple eligible candidates in that tier. An unavailable or low-confidence decision falls back to the first candidate.

Auxiliary routing uses its configured routes as its candidate list. Its default purposes are session title, compaction and timeline report. A supplied purpose map replaces those defaults. Both stream paths use token-meter message estimates, add system and tool overhead, reserve 25% input headroom, and include the requested output allowance. Images leave the combined budget unknown. Active routing passes those requests to the original stream subject to the child locality check.

Candidate resolution checks locality before contacting an adapter, intersects available configured and runtime context limits, and checks requested capabilities and reasoning effort. Active dispatch tries eligible routes in tier order. A WeakSet identifies the replacement request on stream-hook reentry. An error finish carrying 429 or 5xx can advance to the next candidate before any chunk reaches the caller. Exhausting eligibility before dispatch yields a terminal routing error. Shadow mode records hypothetical choices for each floor and leaves generation with the original adapter.

## Session identity and locality

The selector returns a marker containing a recommendation UUID. On each child lookup, the listener reads the child's own projected descriptor and checks the issuing session in SQLite against the child's recorded parent. This lets a resumed child recover its policy. A linked private child's original calls, including authorization reviews, require an exact configured local pair. A recognizable tag with a missing or mismatched record also pins the child to local models. An untagged child or unidentified session gets only local candidates for new decisions while ordinary passthrough remains under host control. Locality depends on the operator's route declarations.

## Audit storage and read model

The default database is `~/.dsh/dsh-model-routing/routing.sqlite3`. On first open, storage can snapshot a previous default database, including committed WAL entries, and import legacy JSONL records in batches. Event IDs deduplicate imports. A source size and modification-time stamp avoids rescanning unchanged logs. Each event stores a JSON payload and indexed fields for queries and recommendation lookup.

A recommendation write must succeed before the selector returns. Stream and lifecycle audit writes are best effort. Join child events using `recommendationId` and distinguish retries by `logicalId` and attempt number. The owner endpoint at `/model-routing/state` reads totals and rows in one transaction. Session scope applies to both. Kind and cursor filters apply only to the event page. A shadow proposal expresses policy eligibility. Assessing model quality or savings requires independent outcome and cost measurements.

See the [review recommendations](recommendations.md) for observed failure cases and verification criteria.
