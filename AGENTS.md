# my-dsh-plugin

Use the project skill [dsh-plugin-dev](.dsh/skills/dsh-plugin-dev/SKILL.md) for implementation, review, debugging and verification of Context, Memory, Model Routing, Observability, Airtable and OpenRouter. Open it directly if the host does not list project skills. Keep changes scoped to the request. A reference to a plan does not authorize executing every phase.

## Start with the working tree

- Check `git status --short`, the relevant diff and untracked files. Preserve unrelated work. Follow narrower instructions in subprojects, including `dsh-context/AGENTS.md` if present. Treat a local `deepseek-harness/` checkout as a reference.
- For the next development round, select one bounded deliverable from the [roadmap](docs/roadmap.md) and check its dependencies against the [register](docs/plugins/implementation.md).
- Read the relevant guide under `docs/plugins/` and the affected entry point and tests. Use the [development guide](docs/development.md) for verification and Desktop acceptance. Recheck prior findings against the current tree.
- Use English for repository documentation. Match the user's language for progress and results. Keep English and Chinese UI text synchronized.

## Keep the plugins independently usable

- Context owns session estimates and recovery. Preserve read-only defaults and test [native compression gates](docs/plugins/native-compression-engine.md#acceptance-matrix) in disposable sessions only.
- Memory owns local data, project scope, embedding identity and checkpoints. Keep automatic writes opt-in. Exercise migrations on disposable copies and check reopen and rollback.
- Routing owns selection. Preserve host authorization, locality, disabled endpoints, strict bindings and eligibility. Recommendations and actual executions require separate evidence.
- Observability owns metadata. Keep owner checks and redact payloads. Missing, delayed or failing telemetry must leave core operations usable. Preserve unknown costs and separate currencies.
- Keep shared UI changes in `scripts/ui/shared-ui-kit.js` and all four embedded copies consistent. Validate denial, delayed responses, locale parity and narrow layouts when relevant.
- Use synthetic fixtures by default. Do not change live profiles, restart Desktop, send private records to remote providers or publish changes as a side effect of testing.

## Verify the change

Run commands from the repository root. Start with the affected suite. For example, run `node .dsh/skills/dsh-plugin-dev/scripts/verify.mjs memory`. Use `all` for integrated regression and `release` for regression, isolated packages and Desktop SDK checks. Use `sdk` after tool schema, registration or endpoint changes. See the skill for scope and prerequisites.

Use `context` for Context and `ui` for its conversation tab. The `airtable` and `openrouter` scopes run the `node --test dsh-airtable/index.test.js` or `node --test dsh-openrouter/index.test.js` suites. For documentation-only edits run the `docs` scope and review examples. Do not weaken eligibility, schema checks or access control to satisfy a fixture.

Report the behavior changed, actual tests and skips, any pre-existing failures and the remaining host checks. Separate source tests, installed SDK checks and live Desktop evidence. A green suite alone cannot establish that the running profile loaded this checkout.
