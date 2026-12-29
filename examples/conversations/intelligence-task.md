# Conversation: Managed intelligence task with verification and recovery

This example shows one synthetic task flowing through the owner API, Task Kernel, acceptance verification, Desktop views, and local recovery tooling. It uses the real public entry points; response values below are illustrative, not a live Desktop result.

## Prerequisites

- Trusted Agent Graph composition supplies `authorize`, `authorizeTask`, `resolveParent`, and a `task.answer` operation in its operation registry.
- `ownerRoutes: true`, Host `webServer`, and `resolveOwnerKey(peer)` enable `/intelligence/*` routes.
- The native Client adds an **Intelligence** Sidebar tab. Tasks, Artifacts, Memory, and Settings read the same owner routes.
- The database and workspace are disposable. No automatic Memory write or real Provider call is needed for the deterministic `task.answer` operation.

## 1. Create and start a verified task

The owner posts an objective and a single registered tool step:

```http
POST /intelligence/tasks
Content-Type: application/json

{
  "objective": "Produce a verified answer",
  "steps": [
    { "id": "execute", "objective": "Produce the answer", "type": "tool", "action": "task.answer" }
  ],
  "acceptanceCriteria": [
    { "id": "answer", "description": "The answer is exact", "type": "required_output", "nodeId": "execute", "path": "answer", "expected": 42 }
  ],
  "policy": { "maxReplans": 1, "maxRetries": 1, "maxAttempts": 3 },
  "start": true
}
```

The owner identity comes from the authenticated peer. A body `ownerKey` is ignored. After the operation returns `{status:"SUCCEEDED",structured:{answer:42}}`, the illustrative task projection contains:

```json
{
  "task": {
    "taskId": "task-synthetic-1",
    "status": "COMPLETED",
    "verificationStatus": "PASS",
    "progress": { "total": 1, "finished": 1, "ratio": 1 },
    "outputs": { "execute": { "answer": 42 } }
  }
}
```

A required `FAIL` or `UNKNOWN` prevents `COMPLETED`. When a criterion names `nodeId`, bounded repair reruns only that node and its downstream dependents, then rechecks acceptance.

## 2. Inspect, pause, resume, and checkpoint

Use the same authenticated owner session:

```http
GET /intelligence/tasks/inspect?taskId=task-synthetic-1
POST /intelligence/tasks/pause
Content-Type: application/json

{"taskId":"task-synthetic-1"}
```

For a multi-step running task, pause stops new dispatch and lets accepted in-flight work settle. Resume uses:

```http
POST /intelligence/tasks/resume
Content-Type: application/json

{"taskId":"task-synthetic-1"}
```

`POST /intelligence/tasks/checkpoint` creates a compact revisioned checkpoint. The full trusted recovery plan and checkpoints survive database reopen. An UNKNOWN attempt requires `tasks.reconcile()` with its exact `nodeRunId` and `attemptId`; pause, resume, or approval cannot replay it blindly.

## 3. Retrieve project knowledge and artifacts

With `memoryKnowledge` mounted and its explicit authorization boundary configured, the owner can search without enabling automatic writes:

```http
GET /intelligence/memory?layer=project&query=deployment%20decision&limit=5
```

`GET /intelligence/tasks/artifacts?taskId=task-synthetic-1` lists registered result references. Deterministic non-side-effecting tool steps with `output.reuse: true` reuse only an exact authorized identity; semantic similarity is not reuse evidence.

## 4. Inspect diagnostics and operate locally

`GET /intelligence/diagnostics?taskId=task-synthetic-1` returns owner-scoped progress, attempts, resources, failures, and repairs. The optional `taskDiagnostics` service adds timelines, routing, context/retrieval/reuse evidence, and redacted export.

For an explicit local database:

```sh
node scripts/intelligence.mjs inspect task-synthetic-1 --db /absolute/disposable/graph.db --owner synthetic-owner
node scripts/intelligence.mjs recovery task-synthetic-1 --db /absolute/disposable/graph.db --owner synthetic-owner
node scripts/intelligence.mjs backup --db /absolute/disposable/graph.db --output /absolute/new-backup.db
node scripts/intelligence.mjs restore --backup /absolute/new-backup.db --output /absolute/new-restored.db
```

Recovery prints the required API action without executing it. Restore refuses existing outputs and verifies integrity and task/run counts.

## Verified source scope

The executable source fixtures are `dsh-agent-graph/test/task-kernel.test.js`, `dsh-agent-graph/test/task-routes.test.js`, `dsh-agent-graph/test/client.test.js`, `platform-contracts/test/intelligence-knowledge.test.mjs`, and `scripts/intelligence.test.mjs`. They use synthetic operations, owner/guest peers, temporary SQLite, and a fake Client runtime. Real account execution, live Desktop rendering, and production rollout remain separate acceptance.
