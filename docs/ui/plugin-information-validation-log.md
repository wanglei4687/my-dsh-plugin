# Plugin information pages — validation and change log

Status: **append-only record** · Companion to [`plugin-information-design.md`](plugin-information-design.md) and [`plugin-information-config-audit-2026-12-10.md`](../archive/plugin-information-config-audit-2026-12-10.md)

Add a new dated entry for each validation pass or change. Do not rewrite earlier entries.

> **Open gate before implementation approval:** a scripted Chrome pass now covers P0 behavior (see the P0 entry), but a human review of visuals, screen-reader behavior, 200% zoom, real IME input and stale-conversation behavior is still outstanding.

## 2026-12-10 — initial design deliverable and pricing cleanup

### Validation

- Ran `node --test dsh-model-routing/test/shipped-config.test.js`: **13 passed, 0 failed**. These tests validate shipped routing constraints and deterministic test environments, not live provider connectivity.
- Compared six configured route identities with Desktop's six allowed model pairs: matched by static inspection.
- After the requested cleanup, the observability price table contains one matching route identity; five configured route identities still have no matching table entry.
- Prototype JavaScript parsed successfully with `node --check`; the file has no external assets, imports or network dependencies.
- **25 prototype logic checks passed** using Node VM and minimal DOM stubs: all three activity pages in four preview states, scope/search/archive filters, detail content, missing execution evidence, policy weights, period/status filters, missing cost display, configuration audit, theme and state changes. These checks do not validate browser layout or accessibility behavior. **The check script was not saved**, so the result is not reproducible; see follow-ups.
- Browser visual/interaction verification was **not completed**: the environment denied opening a local HTTP listener, and the available browser rejected `file:` navigation. No screenshot or responsive-layout pass is claimed.

### Changes

- The initial design deliverable changed no production source, configuration or database.
- The follow-up cleanup removed only the unused legacy Kimi pricing entry from the bundle configuration and updated its documentation. Kimi K3.1 routes and existing stored costs are unchanged.

### Follow-ups

- [ ] Save the prototype logic-check script in the repository (e.g. `docs/prototype-checks.mjs`) so the count is reproducible.
- [ ] Open the HTML locally; verify keyboard focus, dialog focus return, 200% zoom and widths below 760px.
- [ ] Prototype P0 fixes from the 2026-12-10 design review (partial re-render and IME-safe search, font-size and target-size floors, desktop drawer, `prefers-color-scheme`).

## 2026-12-10 — documentation split

- Split the single design document into: specification (`plugin-information-design.md`), configuration audit snapshot, and this log.
- Specification gained: data freshness table, privacy rules, large-data rules, cross-page links, localization labels, and an acceptance-to-fixture map. No behavior or configuration changed.

## 2026-12-10 — prototype P0 fixes and first browser pass

Changes to `plugin-information-prototype.html`:

- Re-render preserves focus, caret and scroll position; the search ignores IME composition until `compositionend`. Navigation buttons are built once.
- No text below 12px; body-level text raised to 14px; interactive targets at least 36px (segmented controls, text buttons, preview select).
- Detail opens as a right-hand, non-modal drawer at 900px and wider (page content shifts at 1440px and wider) and as a full-screen modal below 900px. Escape closes it; focus returns to the trigger. Crossing the breakpoint while open switches mode.
- Theme follows `prefers-color-scheme` until the user toggles it.

Verification: `scripts/ui/prototype-browser-check.mjs` drives headless Google Chrome over the DevTools protocol (macOS path and `/tmp` user-data dir are hard-coded; adjust locally). Observed on 2026-12-10: typing "conv" keeps focus and caret 4; drawer opens non-modal at x=1060, width 440; another list row opens while the drawer is open; Escape closes and focus returns to the row (and to the Configuration audit button); at 700px the detail is a modal; resizing to 1500px converts it to a drawer; no visible text under 12px; no button/select/input under 36px. Screenshots were reviewed at 1500px (drawer) and 700px (modal).

Not covered: real IME composition (script uses `insertText`), screen readers, 200% zoom, Safari/Firefox, and the P1 items (missing states, routing labels, metric changes). The script is a smoke check, not the earlier 25 Node-VM logic checks, which remain unsaved.

## 2026-12-10 — prototype P1 changes

Changes to `plugin-information-prototype.html`:

- **States:** added Refreshing (stale data kept, button `aria-disabled`, “Sampled HH:MM”), Fetch failure (stale label, `role="alert"`, Retry), Partial (“Load more”) and Tracing disabled (Observability). “Refresh demo” now simulates a 0.9 s refresh and updates the sample time.
- **Routing:** headline metrics are now the evidence funnel (Recommendations, Launch evidence, Response model known, each with its denominator). Detail uses Requested / Recommended / Dispatched / Responded. Status text “Recommended · No launch evidence” and “Dispatched · Response unknown”. Record-type filter separates observed calls from recommendations. Accepted / Rework feedback shows pending, saved and failed states and sends nothing.
- **Observability:** “Sum of run durations” replaced by “Median run time”. Run 1 now counts one unpriced call (its main agent uses a model with no price-table entry), so the known cost reads as a subtotal.
- **Semantics:** memory, routing and run lists use `role="list"`/`listitem` with accessible row names and `aria-haspopup="dialog"`; decorative column headers are `aria-hidden`. Titles and tags are escaped.
- **Reset** also clears record type, routing view, complexity and open run.

Verification: `scripts/ui/prototype-browser-check-states.mjs` (same headless-Chrome approach as the P0 script). Observed: routing (conversation A, after the entry below added a fourth decision) shows 4 / 3 of 4 / 2 of 3; the “All records” filter lists 6 rows; detail labels are Requested, Recommended, Dispatched, Responded; feedback goes Saving… then Saved with focus kept on the pressed button; error state shows the alert and Retry, which refreshes and returns to normal with a new sample time; Refreshing, Partial and Disabled states render; no JS errors; no control under 36px. P0 script re-run: unchanged results.

See the next entry for the items that were still open here.

## 2026-12-10 — conversation switching, fallback evidence, Chinese UI

Changes to `plugin-information-prototype.html`:

- **Stale-conversation protection:** a Conversation A / B selector on Routing. Selecting B starts a 1.5 s load; switching back to A before it ends keeps A on screen and shows “Late response for conversation B ignored · a newer request superseded it”. Each request carries a sequence number and only the latest one may render.
- **Fallback fixtures:** “Debug the capture queue” has `Fallback used: Yes · eligible pool` and a rejected candidate (GPT-6.2 Sol · provider unavailable). Conversation B adds two more decisions.
- **Chinese UI:** a 中 / EN button in the top bar (default follows `navigator.language`; `?lang=zh|en` overrides it for tests). Implementation is a dictionary plus regex rules applied to rendered text and `aria-label` / `title` / `placeholder` attributes, re-applied after each render, drawer open, feedback update and toast. Terms with evidence meaning follow the table in section 12 of the design doc. Fixture content (task titles, memory text, model and route identifiers, task kinds) is deliberately not translated, because it stands in for user data.

Verification (all run headless, results below):

- `scripts/ui/prototype-browser-check-session.mjs`: B's loading state appears; after switching back to A the list stays A; the late-response toast appears; B's own load finishes with 2 decisions (stats 2 / 1 / 1); the fallback detail lists the fallback and the rejected candidate.
- `scripts/ui/prototype-browser-check-i18n.mjs`: `lang="zh-CN"`, title and button switch; headline, nav, filters, status pills, detail labels and aria names render in Chinese; no JS errors.
- `scripts/ui/prototype-i18n-coverage.mjs`: walks every page, scenario, drawer and feedback state in English then Chinese and records all visible strings and ARIA names. After the dictionary was filled in, the only strings left in English were fixture content, model names and the endpoint `POST /model-routing/outcome`.
- P0 and P1 scripts re-run with `?lang=en`: unchanged results.

Still open: reviewing the Chinese wording with a native reviewer, real IME input, screen readers, 200% zoom, Safari and Firefox; cursor pagination against a real endpoint; server-side search. The dictionary approach is a prototype convenience, not the production localization design; production should use message keys with plural and number formatting.

## 2026-12-10 — review corrections

- Corrected both V1 debug examples. Conversation A skips one unavailable candidate and selects the next eligible configured candidate without fallback. Conversation B exhausts all configured candidates and selects a model from the remaining pool by tier. The details show the configured strategy, actual strategy, fallback and exclusions separately.
- Separated run pagination, event pagination and the current 500-span limit. The Partial example shows span truncation inside the expanded run and keeps the run pagination control in the list footer.
- Limited run counts and elapsed-time statistics to loaded runs. The model call cost section uses a separate overview fixture for the active profile and selected time window. A run status change leaves this cost scope intact.
- Protected memory content, tags, sources, routing titles and identifiers from the prototype's DOM translation. UI labels remain translatable, and list buttons derive their accessible names from their displayed content.

Verification: JavaScript syntax and targeted Node checks passed. The checks compared both debug fixtures with the real V1 selector, inspected span truncation and run pagination markup, exercised independent run and cost filters, and checked verbatim text and ARIA handling with DOM stubs. The existing routing, trace and observability suites passed all 46 tests. This pass did not rerun the browser visual, keyboard or screen-reader checks.

## 2026-12-11 — Phase 1 implementation and integration validation

### Prototype

- Re-ran `scripts/ui/prototype-browser-check.mjs` and `scripts/ui/prototype-browser-check-states.mjs`: the P0 search/caret, wide drawer, narrow modal, Escape/focus-return, routing evidence, state/error/retry and independent cost checks passed.
- Re-ran `scripts/ui/prototype-browser-check-session.mjs` and `scripts/ui/prototype-browser-check-i18n.mjs`, plus `scripts/ui/prototype-i18n-coverage.mjs`: the synthetic Conversation A/B late-response guard, fallback evidence and English/Chinese prototype coverage passed. These are prototype results, not DSH host results.

### Automated plugin and shared-UI checks

- `node --test dsh-memory/test/*.test.js`: **17 passed, 0 failed**. Coverage includes loaded-record filtering, active/archive and project/global scopes, verbatim source fields, bilingual label parity, and tool-event publication.
- `npm test` in `dsh-model-routing`: **124 passed, 0 failed**. Coverage includes the four decision-evidence cases, configured-order selection, exhausted-candidate fallback, actual/configured strategy evidence, read-only V2 comparison data and the unchanged shipped routing policy.
- `npm test` in `dsh-observability`: **47 passed, 0 failed**. Synthetic UI contract checks cover loaded-run medians and sample counts, window-only cost queries, currency/source grouping, known zero versus unknown money, owner errors, independent cursors and static span-truncation notices. The server/trace suites also passed.
- `node --test scripts/ui/shared-ui-kit.test.js`: **3 passed, 0 failed**. The tests exercise IME-safe debounced search, narrow-drawer Tab trapping and focus return, and native keyboard-operable list rows.
- `node --check` passed for all three production clients. All available `en.json` and `zh.json` files parsed successfully, `git diff --check` passed, and the canonical shared UI kit occurs exactly once in each client. Production text sizes below 12px were removed.

### DSH host verification

- Read-only `cordis_inspect` against the running host confirmed active existing entries: `memory-status` in `main` and `conversation.view`; `model-routing` in `conversation.view`; and `local-observability` in `conversation.view` and `settings.section`.
- Full visual and interactive validation of the new production pages in DSH Desktop/Web was **not completed**. The current Web URL returned HTTP 401 to an unauthenticated local request, no Vite `dev:web` listener was present on port 5173, and no real host screenshot was available. Wide/narrow layouts, light/dark themes, locale switching, real endpoint loading and keyboard/focus behavior therefore remain unverified in the host; the prototype and synthetic tests above must not be represented as host acceptance.
- No replacement server was started and no routing strategy, candidate weight, price, SQLite schema or Desktop configuration was changed for this UI integration.

### Deferred data and validation

- Policy-level sanitized effective V2 weights, server-side memory search/cursors, full-window run aggregates and span-event cursor retrieval remain Phase 2 items where the current API does not expose the required data. Unknown values remain missing/— rather than inferred.
- Real IME input, screen readers, 200% zoom, Safari/Firefox and native Chinese copy review remain outside the completed automated checks.

## 2026-12-11 — Independent review and corrections

### Read-only review

- A fresh `task=review` Agent using `deepseek-official/deepseek-v4-pro` inspected the final implementation diff, design semantics and test evidence. It reported one MEDIUM async-pagination race and one LOW pointer-target violation; it found no additional false model inference, cross-Session data mixing, owner-permission bypass, keyboard/focus regression or sub-12px text in the reviewed paths.
- **Fixed — Observability run pagination:** `loadMore` now captures the filter identity, query and cursor, aborts on query changes/unmount, and commits through `obsAppendRunPage` only when both list key and cursor still match. A late page from an old filter can neither append to the new list nor set the pagination guard. Four executable synthetic regression cases cover stale-filter rejection, valid append, cursor mismatch and empty pages; run and event cursors remain independent.
- **Fixed — shared segmented controls:** option-button `minHeight` increased from 32px to 36px in the canonical shared UI kit and all three inlined clients. A shared UI contract test now enforces the 36px floor.

### Post-fix verification

- Final full suites: Memory **17/17**, Routing **124/124**, Observability **52/52**, shared UI **4/4** passed. The five additional Observability tests include the pagination-race regressions.
- `node --check` passed for all three clients; `git diff --check` passed; the canonical shared UI kit was verified as an exact single occurrence in each client.
- These corrections were verified through source inspection and automated synthetic tests. No real DSH host screenshot or interactive host session was available, so visual/host acceptance remains explicitly unverified as recorded above.
- The independent reviewer performed a focused read-only re-check and confirmed both corrections effective and complete, with no new race or regression found in the reviewed Phase 1 paths.

## 2026-12-11 — Documentation consolidation and cleanup

- Consolidated the three implementation guides under `docs/plugins/` and added
  a navigation index. Moved the UI specification, prototypes and validation here.
  Preserved superseded plans and the dated configuration audit under `docs/archive/`.
- Moved UI verification scripts and the canonical shared kit to `scripts/ui/`.
  Resolved prototype paths relative to script locations.
- Removed the old routing delegation renderer, the unused trace selector and
  redundant trace-parent read, and the unused prototype drawer flag. Removed
  unsupported capture and export placeholders from the Observability bundle
  example. Older configs retain their validation and default behavior.
- Automated results: Memory 29/29, Routing 124/124, Observability 52/52 and shared
  UI 4/4. JavaScript syntax checks, the shared kit parity check, local Markdown
  link resolution and all three npm package dry runs passed. This pass covered
  automated regressions and packaging. Live DSH and browser visual acceptance
  remain pending.

## 2026-12-12 — Workflow usage in Sessions

The English and Chinese synthetic VM render checks passed for lead and child usage, advisory thresholds, old captures and truncation. Published locale dictionaries match the registered keys. The workflow panel reuses the owner timeline response. There is no per-child fetch during rendering. No installed Desktop screenshots, browser network measurement or physical keyboard checks were performed for this change.
