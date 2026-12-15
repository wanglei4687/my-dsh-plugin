# DSH core plugins unified UI proposal — historical record

**Superseded 15 December 2026**

The canonical [Desktop UI design](ui-design.md) and [Context conversation tab](context-ui.md) now own the supported interaction guidance and acceptance record. This proposal and the two companion HTML prototypes are historical, non-authoritative design references. They are not current Desktop screens or acceptance evidence.

## Adopted guidance

- Keep the four workflow plugins independently navigable and usable when a sibling is absent.
- Use native React Client slots, theme tokens, and locale services. Do not serve replacement HTML applications or iframe dashboards.
- Preserve explicit loading, empty, stale, denied, unavailable, partial, and unknown states. Never invent zero cost, successful execution, or complete coverage.
- Keep summary and detail reads bounded, clear protected state on denial, ignore late responses, and synchronize English and Chinese labels.
- Reuse the canonical shared kit and all four embedded copies. Verify actual panel width, keyboard/focus behavior, IME, zoom, and request volume in a disposable Desktop profile.

The supported metric wrapping, actual-panel drawer wiring, Routing loaded-record search/evidence filters, and model-mismatch semantics were already delivered and are recorded in the [implementation register](implementation.md#supported-ui-review-and-delivery).

## Not adopted

Separate Continuity, Compression, Recovery, Models, Analytics, and Settings dashboards; cross-plugin deep-link infrastructure; editable configuration screens; and new HTML prototypes are not active work. A native Host service or current user decision must justify any future view.

Live acceptance of existing views is tracked as `ACC-CORE-01` in the [roadmap](../roadmap.md). Future compression controls remain conditional on the [future-capability register](future-capabilities.md); a preview or synthetic prototype cannot authorize them.
