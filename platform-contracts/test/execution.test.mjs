import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import {
  TASK_STATES,
  VERIFICATION_STATUSES,
  ERROR_CATEGORIES,
  SENSITIVITY_LEVELS,
  validateContract,
} from "../src/execution.mjs";

const TIME = "2026-12-29T00:00:00Z";

function envelope(id) {
  return { schemaVersion: 1, id, revision: 1, createdAt: TIME };
}

function validSamples() {
  const objective = { ...envelope("objective-1"), statement: "Produce a verified report" };
  const constraint = { ...envelope("constraint-1"), statement: "Keep the report under one page", mandatory: true };
  const criterion = {
    ...envelope("criterion-1"),
    statement: "The report cites its source",
    required: true,
    status: "pending",
  };
  const node = {
    ...envelope("node-1"),
    objective: "Draft the report",
    dependencies: ["objective-1"],
    status: "ready",
    capability: "unknown",
    compatibility: "unknown",
  };
  const plan = { ...envelope("plan-1"), nodes: [node] };
  const attempt = {
    ...envelope("attempt-1"),
    status: "pending",
    startedAt: null,
    endedAt: null,
    error: null,
  };
  const budget = {
    ...envelope("budget-1"),
    limits: { maxAttempts: 3, maxCost: null },
    used: { attempts: 0, cost: null },
  };
  const authorization = {
    ...envelope("authorization-1"),
    decision: "allow",
    operations: ["task.execute"],
    subjectId: "subject-1",
    projectId: "project-1",
    expiresAt: null,
  };
  const artifact = {
    ...envelope("artifact-1"),
    name: "report",
    uri: null,
    mediaType: "text/markdown",
  };
  const evidence = {
    ...envelope("evidence-1"),
    source: "verification://criterion-1",
    observations: [{ result: "pending" }],
  };
  const memory = {
    ...envelope("memory-1"),
    content: { text: "A source-backed fact" },
    provenance: { sourceId: "source-1" },
    confidence: null,
    sensitivity: "internal",
  };

  return {
    TaskObjective: objective,
    TaskConstraint: constraint,
    AcceptanceCriterion: criterion,
    Task: {
      ...envelope("task-1"),
      objective,
      constraints: [constraint],
      acceptanceCriteria: [criterion],
      status: "ready",
      inputs: { topic: "platform contracts" },
      plan,
      progress: { completed: 0, total: 1, percent: 0 },
      budget,
      authorization,
      attempts: [attempt],
      outputs: null,
      artifacts: [artifact],
      evidence: [evidence],
    },
    ExecutionPlan: plan,
    PlanNode: node,
    ExecutionAttempt: attempt,
    AgentCapability: {
      ...envelope("agent-capability-1"),
      name: "coder",
      status: "available",
      optionalCapabilities: ["unknown"],
    },
    ModelCapability: {
      ...envelope("model-capability-1"),
      model: "model-x",
      status: "unknown",
      contextWindow: null,
      compatibility: "unknown",
    },
    RoutingDecision: {
      ...envelope("routing-1"),
      decision: "selected",
      selectedId: "agent-1",
      candidates: [{ id: "agent-1", score: 0.75 }],
      reasons: ["compatible capability"],
      capability: "optional",
      compatibility: "unknown",
    },
    ContextRequest: {
      ...envelope("context-request-1"),
      query: "Find the source for the report",
      limits: { maxTokens: 1000 },
      sensitivity: "internal",
    },
    ContextBundle: {
      ...envelope("context-bundle-1"),
      items: [{ sourceId: "memory-1", content: "A source-backed fact" }],
      tokenCount: null,
      truncated: false,
    },
    MemoryRecord: memory,
    RetrievalResult: {
      ...envelope("retrieval-1"),
      records: [memory],
      status: "partial",
    },
    Artifact: artifact,
    VerificationResult: {
      ...envelope("verification-1"),
      status: "passed",
      criterionId: "criterion-1",
      details: { citations: 1 },
    },
    Budget: budget,
    CostRecord: {
      ...envelope("cost-1"),
      amount: { value: 1.25, currency: "USD" },
      usage: { inputTokens: 100, outputTokens: 50, cachedTokens: null },
      status: "known",
    },
    ExecutionEvidence: evidence,
    OperationalEvent: {
      ...envelope("event-1"),
      type: "task.started",
      occurredAt: TIME,
      level: "info",
      payload: { taskId: "task-1" },
    },
    AuthorizationScope: authorization,
    ExecutionResult: {
      ...envelope("result-1"),
      taskId: "task-1",
      nodeId: "node-1",
      availability: "available",
      type: "markdown",
      content: "# Report",
      text: "# Report",
      structured: null,
      blocks: null,
      resultRef: null,
      contentSize: 8,
      truncated: false,
      partial: false,
      sensitivity: "owner",
      source: { taskId: "task-1", nodeId: "node-1" },
      verificationStatus: "PASS",
      recovery: null,
    },
  };
}

function expectError(kind, value, code, field) {
  let result;
  assert.doesNotThrow(() => {
    result = validateContract(kind, value);
  });
  assert.equal(result.ok, false);
  assert.equal(typeof result.error.category, "string");
  assert.equal(typeof result.error.code, "string");
  assert.equal(typeof result.error.field, "string");
  assert.deepEqual(Object.keys(result), ["ok", "error"]);
  assert.deepEqual(Object.keys(result.error).sort(), ["category", "code", "field"]);
  if (code) assert.equal(result.error.code, code);
  if (field !== undefined) assert.equal(result.error.field, field);
  return result;
}

test("all 22 contract kinds accept a minimal valid value without normalization", () => {
  const samples = validSamples();
  assert.equal(Object.keys(samples).length, 22);
  for (const [kind, value] of Object.entries(samples)) {
    const result = validateContract(kind, value);
    assert.deepEqual(result, { ok: true, value }, kind);
    assert.strictEqual(result.value, value, kind);
  }
});

test("exports the shared states and categories", () => {
  assert.ok(TASK_STATES.includes("unknown"));
  assert.ok(TASK_STATES.includes("running"));
  assert.ok(VERIFICATION_STATUSES.includes("inconclusive"));
  assert.ok(ERROR_CATEGORIES.includes("validation"));
  assert.ok(ERROR_CATEGORIES.includes("unknown"));
  assert.deepEqual(SENSITIVITY_LEVELS, ["public", "internal", "confidential", "restricted"]);
});

test("common optional ownership, limits, deadlines and unknown compatibility are supported", () => {
  const value = {
    ...envelope("objective-options"),
    statement: "Exercise common optional fields",
    parentId: null,
    dependencies: ["objective-1"],
    ownership: { ownerId: "owner-1", projectId: "project-1" },
    sensitivity: "restricted",
    deadline: null,
    limits: { maxAttempts: 2, maxTokens: null },
    capability: { status: "unknown" },
    compatibility: { status: "unknown" },
    optionalCapabilities: ["unknown"],
  };
  assert.deepEqual(validateContract("TaskObjective", value), { ok: true, value });
  value.capability = "unsupported";
  value.compatibility = "incompatible";
  assert.equal(validateContract("TaskObjective", value).ok, true);
});

test("unknown kinds and malformed roots return structured errors", () => {
  expectError("NotAContract", {}, "UNKNOWN_KIND", "kind");
  expectError(null, {}, "UNKNOWN_KIND", "kind");
  for (const value of [null, [], "value", 1, true, undefined, 1n, Symbol("id"), () => {}]) {
    expectError("TaskObjective", value);
  }
  expectError("TaskObjective", { ...envelope("bad-schema"), statement: "x", schemaVersion: 0 }, "INVALID_SCHEMA_VERSION", "schemaVersion");
  expectError("TaskObjective", { ...envelope("bad-schema"), statement: "x", schemaVersion: 1.5 }, "INVALID_SCHEMA_VERSION", "schemaVersion");
  expectError("TaskObjective", { ...envelope("bad-id"), statement: "x", id: "" }, "INVALID_ID", "id");
  expectError("TaskObjective", { ...envelope("bad-revision"), statement: "x", revision: 0 }, "INVALID_REVISION", "revision");
  expectError("TaskObjective", { ...envelope("bad-time"), statement: "x", createdAt: "yesterday" }, "INVALID_TIME", "createdAt");
  const missing = envelope("missing-statement");
  expectError("TaskObjective", missing, "REQUIRED_FIELD", "statement");
});

test("non-plain prototypes, unsafe keys and prototype pollution are rejected", () => {
  const objective = validSamples().TaskObjective;
  const customPrototype = Object.assign(Object.create({ inherited: true }), objective);
  expectError("TaskObjective", customPrototype, "INVALID_PROTOTYPE");
  expectError("TaskObjective", JSON.parse('{"__proto__":{"polluted":true}}'), "UNSAFE_KEY");
  expectError("TaskObjective", { ...objective, constructor: "unsafe" }, "UNSAFE_KEY");
  expectError("TaskObjective", { ...objective, nested: { prototype: {} } }, "UNSAFE_KEY");
  expectError("TaskObjective", new Error("sensitive exception"), "INVALID_PROTOTYPE");
  assert.equal({}.polluted, undefined);
});

test("accessors, throwing proxies, sensitive fields and exception details never escape", () => {
  const getter = validSamples().TaskObjective;
  Object.defineProperty(getter, "statement", {
    enumerable: true,
    get() {
      throw new Error("getter must not execute");
    },
  });
  expectError("TaskObjective", getter, "ACCESSOR_NOT_ALLOWED");

  const proxy = new Proxy({}, {
    ownKeys() {
      throw new Error("sensitive proxy failure");
    },
  });
  const result = expectError("TaskObjective", proxy, "MALFORMED_INPUT");
  assert.equal(JSON.stringify(result).includes("sensitive proxy failure"), false);

  expectError("TaskObjective", { ...validSamples().TaskObjective, apiKey: "do-not-disclose" }, "SENSITIVE_FIELD");
  expectError("TaskObjective", { ...validSamples().TaskObjective, nested: { password: "do-not-disclose" } }, "SENSITIVE_FIELD");
  expectError("TaskObjective", { ...validSamples().TaskObjective, stack: "private path" }, "SENSITIVE_FIELD");
});

test("strict JSON rejects cycles, non-finite numbers, symbols and sparse arrays", () => {
  const cyclic = validSamples().TaskObjective;
  cyclic.self = cyclic;
  expectError("TaskObjective", cyclic, "CIRCULAR_REFERENCE");
  expectError("TaskObjective", { ...validSamples().TaskObjective, score: NaN }, "NON_FINITE_NUMBER");
  expectError("TaskObjective", { ...validSamples().TaskObjective, score: Infinity }, "NON_FINITE_NUMBER");
  expectError("TaskObjective", { ...validSamples().TaskObjective, score: undefined }, "NOT_JSON");
  expectError("TaskObjective", { ...validSamples().TaskObjective, score: 1n }, "NOT_JSON");
  expectError("TaskObjective", { ...validSamples().TaskObjective, score: Symbol("score") }, "NOT_JSON");
  const symbolKey = validSamples().TaskObjective;
  symbolKey[Symbol("hidden")] = "value";
  expectError("TaskObjective", symbolKey, "NOT_JSON");
  const sparse = validSamples().TaskObjective;
  sparse.dependencies = new Array(2);
  expectError("TaskObjective", sparse, "INVALID_ARRAY_ELEMENT");
});

test("size, depth, array and object bounds are enforced", () => {
  const longArray = validSamples().TaskObjective;
  longArray.dependencies = Array.from({ length: 129 }, (_, index) => `dependency-${index}`);
  expectError("TaskObjective", longArray, "LIMIT_EXCEEDED");

  const deep = validSamples().TaskObjective;
  let cursor = deep;
  for (let index = 0; index < 14; index += 1) {
    cursor.nested = {};
    cursor = cursor.nested;
  }
  expectError("TaskObjective", deep, "LIMIT_EXCEEDED");

  expectError(
    "TaskObjective",
    { ...validSamples().TaskObjective, statement: "x".repeat(16385) },
    "LIMIT_EXCEEDED",
  );

  const wide = validSamples().TaskObjective;
  wide.metadata = Object.fromEntries(Array.from({ length: 129 }, (_, index) => [`key${index}`, index]));
  expectError("TaskObjective", wide, "LIMIT_EXCEEDED");
});

test("invalid task and verification states are rejected", () => {
  const task = validSamples().Task;
  task.status = "finished-ish";
  expectError("Task", task, "INVALID_STATE", "status");

  const verification = validSamples().VerificationResult;
  verification.status = "completed";
  expectError("VerificationResult", verification, "INVALID_STATE", "status");

  const attempt = validSamples().ExecutionAttempt;
  attempt.status = "sleeping";
  expectError("ExecutionAttempt", attempt, "INVALID_STATE", "status");

  const sensitivity = validSamples().MemoryRecord;
  sensitivity.sensitivity = "secret";
  expectError("MemoryRecord", sensitivity, "INVALID_SENSITIVITY", "sensitivity");
});

test("Task requires its execution shape and distinguishes null from unknown", () => {
  const requiredFields = [
    "objective",
    "constraints",
    "acceptanceCriteria",
    "status",
    "inputs",
    "plan",
    "progress",
    "budget",
    "authorization",
    "attempts",
    "outputs",
    "artifacts",
    "evidence",
  ];
  for (const field of requiredFields) {
    const task = validSamples().Task;
    delete task[field];
    expectError("Task", task, "REQUIRED_FIELD", field);
  }

  const nullable = validSamples().Task;
  Object.assign(nullable, {
    inputs: null,
    plan: null,
    progress: null,
    budget: null,
    authorization: null,
    outputs: null,
    artifacts: null,
    evidence: null,
  });
  assert.equal(validateContract("Task", nullable).ok, true);

  const unknown = validSamples().Task;
  Object.assign(unknown, {
    inputs: "unknown",
    plan: "unknown",
    progress: "unknown",
    budget: "unknown",
    authorization: "unknown",
    outputs: "unknown",
    artifacts: "unknown",
    evidence: "unknown",
  });
  assert.equal(validateContract("Task", unknown).ok, true);

  const progress = validSamples().Task;
  progress.progress = { percent: 101 };
  expectError("Task", progress, "OUT_OF_RANGE", "progress.percent");
});

test("CostRecord requires amount and usage and preserves unknown as null", () => {
  const unknown = {
    ...envelope("cost-unknown"),
    amount: null,
    usage: null,
    status: "unknown",
  };
  assert.deepEqual(validateContract("CostRecord", unknown), { ok: true, value: unknown });

  for (const field of ["amount", "usage"]) {
    const missing = { ...unknown };
    delete missing[field];
    expectError("CostRecord", missing, "REQUIRED_FIELD", field);
  }

  for (const [field, value] of [
    ["amount", 0],
    ["amount", { value: 0.01, currency: "USD" }],
    ["usage", { inputTokens: 0 }],
    ["usage", { inputTokens: 1 }],
  ]) {
    const nonzeroOrZero = { ...unknown, [field]: value };
    expectError("CostRecord", nonzeroOrZero, "UNKNOWN_COST_MUST_BE_NULL", field);
  }

  expectError("CostRecord", { ...unknown, amount: undefined }, "NOT_JSON");
  expectError("CostRecord", { ...unknown, usage: 0 }, "INVALID_FIELD", "usage");
});

test("null-prototype JSON records are accepted", () => {
  const value = Object.assign(Object.create(null), validSamples().TaskObjective);
  const result = validateContract("TaskObjective", value);
  assert.equal(result.ok, true);
  assert.strictEqual(result.value, value);
});

test("ExecutionResult distinguishes empty output from unavailable or missing required output", () => {
  const sample = validSamples().ExecutionResult;
  for (const content of [null, ""]) {
    const empty = {
      ...sample,
      availability: "empty",
      type: "none",
      content,
      text: content,
      contentSize: content === "" ? 0 : null,
      verificationStatus: "NOT_APPLICABLE",
    };
    assert.equal(validateContract("ExecutionResult", empty).ok, true);
  }
  for (const availability of ["unavailable", "missing"]) {
    const absent = {
      ...sample,
      availability,
      type: "none",
      content: null,
      text: null,
      contentSize: null,
      verificationStatus: "PENDING",
    };
    assert.equal(validateContract("ExecutionResult", absent).ok, true);
  }

  expectError("ExecutionResult", { ...sample, availability: "unavailable", content: "# Report" }, "INVALID_FIELD", "content");
  expectError("ExecutionResult", { ...sample, availability: "missing", content: "partial" }, "INVALID_FIELD", "content");
  expectError("ExecutionResult", { ...sample, availability: "empty", content: "non-empty" }, "INVALID_FIELD", "content");
  expectError("ExecutionResult", { ...sample, availability: "empty", content: null, resultRef: "artifact-1" }, "INVALID_FIELD", "resultRef");

  for (const field of ["taskId", "nodeId", "source", "availability", "type", "content", "verificationStatus", "sensitivity"]) {
    const incomplete = { ...sample };
    delete incomplete[field];
    expectError("ExecutionResult", incomplete, "REQUIRED_FIELD", field);
  }
});

test("ExecutionResult enforces identity, enums, field types, envelope and sensitive-key boundaries", () => {
  const sample = validSamples().ExecutionResult;
  for (const availability of ["available", "empty", "unavailable", "missing"]) {
    const content = availability === "available" ? sample.content : availability === "empty" ? "" : null;
    const value = { ...sample, availability, content, text: availability === "available" || availability === "empty" ? content : null };
    assert.equal(validateContract("ExecutionResult", value).ok, true, availability);
  }
  for (const type of ["text", "markdown", "structured", "json", "blocks", "reference", "mixed", "none"]) {
    assert.equal(validateContract("ExecutionResult", { ...sample, type }).ok, true, type);
  }

  expectError("ExecutionResult", { ...sample, availability: "partial" }, "INVALID_STATE", "availability");
  expectError("ExecutionResult", { ...sample, type: "transcript" }, "INVALID_STATE", "type");
  expectError("ExecutionResult", { ...sample, verificationStatus: "passed" }, "INVALID_STATE", "verificationStatus");
  expectError("ExecutionResult", { ...sample, sensitivity: "secret" }, "INVALID_SENSITIVITY", "sensitivity");
  assert.equal(validateContract("ExecutionResult", { ...sample, sensitivity: "confidential" }).ok, true);

  expectError("ExecutionResult", { ...sample, taskId: "" }, "INVALID_FIELD", "taskId");
  expectError("ExecutionResult", { ...sample, nodeId: 1 }, "INVALID_FIELD", "nodeId");
  expectError("ExecutionResult", { ...sample, source: { taskId: 1, nodeId: "node-1" } }, "INVALID_FIELD", "source.taskId");
  expectError("ExecutionResult", { ...sample, text: 42 }, "INVALID_FIELD", "text");
  expectError("ExecutionResult", { ...sample, blocks: {} }, "INVALID_FIELD", "blocks");
  expectError("ExecutionResult", { ...sample, resultRef: "" }, "INVALID_FIELD", "resultRef");
  expectError("ExecutionResult", { ...sample, contentSize: -1 }, "INVALID_FIELD", "contentSize");
  expectError("ExecutionResult", { ...sample, contentSize: 1.5 }, "INVALID_FIELD", "contentSize");
  expectError("ExecutionResult", { ...sample, truncated: "false" }, "INVALID_FIELD", "truncated");
  expectError("ExecutionResult", { ...sample, partial: 0 }, "INVALID_FIELD", "partial");
  expectError("ExecutionResult", { ...sample, schemaVersion: 0 }, "INVALID_SCHEMA_VERSION", "schemaVersion");
  expectError("ExecutionResult", { ...sample, structured: { apiKey: "secret-value" } }, "SENSITIVE_FIELD", "structured.apiKey");
  expectError("ExecutionResult", { ...sample, recovery: { password: "secret-value" } }, "SENSITIVE_FIELD", "recovery.password");
});

test("execution module has no static or dynamic imports", () => {
  const source = readFileSync(new URL("../src/execution.mjs", import.meta.url), "utf8");
  assert.doesNotMatch(source, /^\s*import(?:\s|["']|\{|\*)/m);
  assert.doesNotMatch(source, /\bimport\s*\(/);
  assert.doesNotMatch(source, /\brequire\s*\(/);
});
