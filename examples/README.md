# Example prompts

These examples follow the [PROMPT-01 offline registry contract](../scripts/prompt-eval/registry.mjs).
They are source-managed, immutable fragments for the prompt-optimization direction; they do not authorize runtime adoption or inference.

## Files

- `prompt-registry-v1.json` — a complete registry with bilingual task templates, model profiles, and task-model overrides.

## Contract summary

A registry has a top-level `revision` plus three collections:

- **templates**: task-scoped guidance fragments keyed by `task` / `locale` / `baseline` / `contract`.
- **profiles**: endpoint-scoped presentation style (`concise` or `direct`).
- **overrides**: optional task + endpoint + profile combination that replaces the profile presentation for that binding.

The renderer returns `candidate` only when the binding matches an admitted template and profile, authorization is current, and the byte budget is sufficient; otherwise it returns `baseline` or `deny`.

## Usage

Load the registry with `compileRegistry` from `scripts/prompt-eval/registry.mjs` and pass a request containing `admitted`, `current`, and `maxBytes` snapshots. See `scripts/prompt-eval/registry.test.mjs` for runnable examples.
