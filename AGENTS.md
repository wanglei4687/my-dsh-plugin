# my-dsh-plugin

Use [dsh-plugin-dev](.dsh/skills/dsh-plugin-dev/SKILL.md) for project planning, development, review, debugging, documentation, and verification. Open the file directly if the host does not list it. Follow narrower instructions for affected paths.

- Check Git status, relevant staged and unstaged changes, and affected untracked files. Preserve unrelated work. Use a [dedicated worktree](docs/development.md#isolate-development-tasks) for each new development task and resume in the same worktree. Unless the user opts out, authorized development includes committing the verified task changes and [integrating them into local `main`](docs/development.md#integrate-completed-tasks) after required checks and reviews pass. This standing authorization excludes read-only requests, unrelated changes, snapshots, branch creation or deletion, pushes and worktree removal. Treat the local Harness checkout as a read-only reference.
- Keep work within the user's scope. The [roadmap](docs/roadmap.md) owns active work; the [implementation register](docs/plugins/implementation.md) owns delivery evidence. Neither a specification nor a historical result authorizes new work.
- Keep Context read-only by default, Memory automatic writes opt-in, Routing authorization and locality intact, and Observability optional and owner-scoped. Use disposable fixtures. Keep live profiles, private provider data, Desktop processes, and publishing outside test side effects.
- Use the current host for direct work. Follow the [delegation and review procedure](docs/development.md#delegate-and-review) for authorized children. Never bypass required routing or a host denial.
- Use English for repository instructions and documentation. Match the user's language in updates and synchronize English and Chinese UI text.
- Run the [applicable checks](docs/development.md#choose-the-checks) from the repository root. Report actual evidence and pending acceptance.
