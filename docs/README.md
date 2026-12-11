# Project documentation

| Guide | Contents |
| --- | --- |
| [Memory](plugins/memory.md) | Storage, recall, tool permissions and dashboards |
| [Model Routing](plugins/model-routing.md) | Model eligibility, task bindings, V1/V2, audit and replay |
| [Observability](plugins/observability.md) | Event capture, SQLite, cost and Workflow Trace |
| [Workflow Trace contract](trace-contract.md) | Cross-plugin producer, storage and read contracts |
| [Plugin UI specification](ui/plugin-information-design.md) | Interaction and data display across all three plugins |
| [Plugin UI prototype](ui/plugin-information-prototype.html) | Offline interaction demo with synthetic data |
| [Plugin UI validation](ui/plugin-information-validation-log.md) | Automated tests, independent review and remaining host checks |
| [Workflow Trace visual reference](ui/workflow-trace-ui-design.html) | Trace tree layout, icons and state examples |
| [Archive](archive/README.md) | Earlier proposals, plans and configuration snapshots |

From the repository root, run the plugin and shared UI tests with:

```sh
node --test dsh-memory/test-memory-policy.mjs dsh-memory/test/*.test.js
npm --prefix dsh-model-routing test
npm --prefix dsh-observability test
node --test scripts/ui/shared-ui-kit.test.js
```

The shared UI kit lives in [`scripts/ui/`](../scripts/ui). Keep its three embedded copies synchronized when changing shared UI behavior. The same directory holds the optional browser checks for the offline prototype.
