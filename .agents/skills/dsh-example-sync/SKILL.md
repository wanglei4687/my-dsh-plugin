---
name: dsh-example-sync
description: Sync a delivered DSH feature's verified usage into source-managed examples. Use when adding or updating component prompts, capability metadata, prompt registry fixtures, or end-to-end conversation examples after a feature change.
---

# Feature usage examples

Apply the shared [project rules](../../../AGENTS.md) and [documentation checks](../../../docs/development.md#choose-the-checks). Use this Skill after the feature's behavior is implemented and verified. A request to synchronize examples authorizes documentation changes only; keep production source, runtime configuration and feature acceptance unchanged. Write repository documentation in English and answer the user in their language.

## Establish the feature contract

1. Identify the exact feature and delivered revision or task diff. Read its current public registration, focused tests, README or operations section, and existing examples that cover the same workflow. Treat current source and tests as the behavioral authority; dated evidence establishes only its recorded scope.
2. Record the public entry points, prerequisites, defaults, minimal call sequence, expected result, relevant denial or failure behavior, and explicit limitations. Separate source behavior, installed-SDK observations, live Host results and illustrative output.
3. Define one primary user goal and the smallest useful workflow. If a public argument, result or prerequisite is unclear, inspect its schema or test. Stop and report the missing contract instead of inventing usage or presenting a proposed feature as delivered.

## Choose the smallest example surface

| Surface | Use when | Required companion update |
| --- | --- | --- |
| `examples/components/` | The feature changes registered prompt text or exposed capability metadata | Link the component document from `examples/README.md` and identify its current source |
| `examples/conversations/` | A user-facing workflow needs ordered calls across one or more components | Link the conversation from `examples/README.md` with a concise flow summary |
| `examples/prompt-registry-v1.json` | The offline prompt registry contract or a source-managed template changes | Preserve the registry schema and run its focused tests |
| An existing example | The feature changes a workflow that is already documented | Refresh affected text, calls, outputs and limitations in place |

Create a new document only for a distinct user goal. Update an existing example when it already owns the workflow. Keep unrelated examples and historical evidence unchanged. Every new example must be reachable from `examples/README.md`.

## Write the usage flow

- Use exact public tool, service, configuration and argument names from the current implementation. Show the minimum required arguments and only optional fields needed by the scenario. Keep JSON valid and paths repository-relative unless an absolute path is essential.
- Use synthetic users, projects, identifiers and generic workspaces. Exclude credentials, private provider data, live-profile paths and personal information.
- Show the user goal, participants, ordered calls, representative results and coordination points needed to reproduce the workflow. Label mock or abbreviated responses as illustrative; never present them as executed verification.
- State opt-in prerequisites and defaults before the first call. Include a denial, unavailable-capability or no-route stop where it is part of safe ordinary use. Do not demonstrate an undocumented fallback.
- Preserve existing authorization, locality, read-only, automatic-write and external-Agent boundaries. Examples explain delivered behavior; they do not authorize inference, provider spending, production adoption or live-profile changes.
- Keep component prompt excerpts faithful to the registered text. For capability-only components, document metadata and limitations without inventing a `systemPrompt` registration.

## Verify and report

1. Compare every call, argument, result field and limitation with current source or focused tests. Check that the index links to each new document and that existing links and summaries still describe the workflow.
2. Run the focused checks from the repository root:

```sh
node .agents/skills/dsh-plugin-dev/scripts/verify.mjs docs
git diff --check -- examples .agents/skills/dsh-example-sync
```

When `examples/prompt-registry-v1.json` changes, also run:

```sh
node --test scripts/prompt-eval/registry.test.mjs
```

3. Follow the shared default integration gate before merging. Report changed examples, the verified source scope, actual commands and any remaining runtime acceptance separately. Do not execute provider calls or mutate a live profile merely to validate documentation.
