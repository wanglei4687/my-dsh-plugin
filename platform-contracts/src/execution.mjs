export const TASK_STATES = Object.freeze([
  "draft",
  "pending",
  "ready",
  "running",
  "paused",
  "waiting",
  "blocked",
  "completed",
  "succeeded",
  "partial",
  "failed",
  "cancelled",
  "unknown",
]);

export const VERIFICATION_STATUSES = Object.freeze([
  "pending",
  "running",
  "passed",
  "failed",
  "skipped",
  "inconclusive",
  "unknown",
]);

export const ERROR_CATEGORIES = Object.freeze([
  "validation",
  "authorization",
  "capability",
  "compatibility",
  "dependency",
  "timeout",
  "cancelled",
  "execution",
  "verification",
  "budget",
  "unavailable",
  "internal",
  "unknown",
]);

export const SENSITIVITY_LEVELS = Object.freeze([
  "public",
  "internal",
  "confidential",
  "restricted",
]);

export const RESULT_AVAILABILITY = Object.freeze([
  "available",
  "empty",
  "unavailable",
  "missing",
]);

export const RESULT_TYPES = Object.freeze([
  "text",
  "markdown",
  "structured",
  "json",
  "blocks",
  "reference",
  "mixed",
  "none",
]);

const CAPABILITY_STATUSES = ["required", "optional", "available", "unavailable", "unsupported", "unknown"];
const COMPATIBILITY_STATUSES = ["compatible", "incompatible", "unknown"];
const COST_STATUSES = ["known", "partial", "unknown"];
const RETRIEVAL_STATUSES = ["complete", "partial", "unavailable", "unknown"];
const RESULT_VERIFICATION_STATUSES = ["PENDING", "PASS", "FAIL", "UNKNOWN", "PARTIAL", "NOT_APPLICABLE"];
const RESULT_SENSITIVITY_LEVELS = ["owner", ...SENSITIVITY_LEVELS];
const MAX_DEPTH = 12;
const MAX_NODES = 4096;
const MAX_ARRAY_LENGTH = 128;
const MAX_OBJECT_KEYS = 128;
const MAX_KEY_LENGTH = 256;
const MAX_STRING_LENGTH = 16384;
const MAX_TOTAL_STRING_LENGTH = 262144;
const DATE_TIME = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d{1,9})?(?:Z|[+-]\d{2}:\d{2})$/;
const SENSITIVE_KEY = /(password|passwd|secret|credential|privatekey|apikey|accesstoken|refreshtoken|sessionkey|stacktrace)/;
const hasOwn = (value, key) => Object.prototype.hasOwnProperty.call(value, key);

function failure(code, field, category = "validation") {
  return { ok: false, error: { category, code, field } };
}

function isRecord(value) {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

function isId(value) {
  return typeof value === "string" && value.trim().length > 0 && value.length <= MAX_KEY_LENGTH;
}

function isPositiveInteger(value) {
  return Number.isSafeInteger(value) && value > 0;
}

function isNonNegativeInteger(value) {
  return Number.isSafeInteger(value) && value >= 0;
}

function isNonNegativeNumber(value) {
  return typeof value === "number" && Number.isFinite(value) && value >= 0;
}

function isDateTime(value) {
  return typeof value === "string" && DATE_TIME.test(value) && Number.isFinite(Date.parse(value));
}

function normalizedKey(key) {
  return key.toLowerCase().replace(/[^a-z0-9]/g, "");
}

function inspectJson(root) {
  const ancestors = new Set();
  let nodes = 0;
  let stringLength = 0;

  function visit(value, field, depth) {
    if (depth > MAX_DEPTH) return failure("LIMIT_EXCEEDED", field);
    nodes += 1;
    if (nodes > MAX_NODES) return failure("LIMIT_EXCEEDED", field);

    if (value === null) return null;
    if (typeof value === "string") {
      stringLength += value.length;
      if (value.length > MAX_STRING_LENGTH || stringLength > MAX_TOTAL_STRING_LENGTH) {
        return failure("LIMIT_EXCEEDED", field);
      }
      return null;
    }
    if (typeof value === "number") {
      return Number.isFinite(value) ? null : failure("NON_FINITE_NUMBER", field);
    }
    if (typeof value === "boolean") return null;
    if (typeof value !== "object") return failure("NOT_JSON", field);
    if (ancestors.has(value)) return failure("CIRCULAR_REFERENCE", field);

    const prototype = Object.getPrototypeOf(value);
    if (Array.isArray(value)) {
      if (prototype !== Array.prototype) return failure("INVALID_PROTOTYPE", field);
      if (value.length > MAX_ARRAY_LENGTH) return failure("LIMIT_EXCEEDED", field);
    } else if (prototype !== Object.prototype && prototype !== null) {
      return failure("INVALID_PROTOTYPE", field);
    }

    if (Object.getOwnPropertySymbols(value).length > 0) return failure("NOT_JSON", field);
    const names = Object.getOwnPropertyNames(value);
    if (!Array.isArray(value) && names.length > MAX_OBJECT_KEYS) {
      return failure("LIMIT_EXCEEDED", field);
    }

    ancestors.add(value);
    if (Array.isArray(value)) {
      for (const name of names) {
        if (name === "length") continue;
        if (!/^(0|[1-9]\d*)$/.test(name) || Number(name) >= value.length) {
          return failure("INVALID_ARRAY_PROPERTY", `${field}.${name}`);
        }
      }
      for (let index = 0; index < value.length; index += 1) {
        const childField = `${field}[${index}]`;
        const descriptor = Object.getOwnPropertyDescriptor(value, String(index));
        if (!descriptor || !descriptor.enumerable || !hasOwn(descriptor, "value")) {
          return failure("INVALID_ARRAY_ELEMENT", childField);
        }
        const error = visit(descriptor.value, childField, depth + 1);
        if (error) return error;
      }
    } else {
      for (const key of names) {
        const childField = field ? `${field}.${key}` : key;
        const normalized = normalizedKey(key);
        if (key === "__proto__" || key === "prototype" || key === "constructor") {
          return failure("UNSAFE_KEY", childField);
        }
        if (SENSITIVE_KEY.test(normalized) || normalized === "token" || normalized === "stack") {
          return failure("SENSITIVE_FIELD", childField);
        }
        if (key.length > MAX_KEY_LENGTH) return failure("LIMIT_EXCEEDED", childField);
        stringLength += key.length;
        if (stringLength > MAX_TOTAL_STRING_LENGTH) return failure("LIMIT_EXCEEDED", childField);
        const descriptor = Object.getOwnPropertyDescriptor(value, key);
        if (!descriptor.enumerable || !hasOwn(descriptor, "value")) {
          return failure("ACCESSOR_NOT_ALLOWED", childField);
        }
        const error = visit(descriptor.value, childField, depth + 1);
        if (error) return error;
      }
    }
    ancestors.delete(value);
    return null;
  }

  return visit(root, "", 0);
}

function required(value, fields) {
  for (const field of fields) {
    if (!hasOwn(value, field)) return failure("REQUIRED_FIELD", field);
  }
  return null;
}

function enumField(value, field, choices) {
  return choices.includes(value[field]) ? null : failure("INVALID_STATE", field);
}

function nullableId(value, field) {
  return value[field] === null || value[field] === "unknown" || isId(value[field])
    ? null
    : failure("INVALID_FIELD", field);
}

function optionalId(value, field) {
  if (!hasOwn(value, field) || value[field] === null) return null;
  return isId(value[field]) ? null : failure("INVALID_FIELD", field);
}

function optionalDate(value, field, nullable = true) {
  if (!hasOwn(value, field) || (nullable && value[field] === null)) return null;
  return isDateTime(value[field]) ? null : failure("INVALID_TIME", field);
}

function validateResourceMap(value, field) {
  if (value === null) return null;
  if (!isRecord(value)) return failure("INVALID_FIELD", field);
  for (const [key, entry] of Object.entries(value)) {
    if (entry !== null && !isNonNegativeNumber(entry)) {
      return failure("INVALID_FIELD", `${field}.${key}`);
    }
  }
  return null;
}

function validateCapability(value, field) {
  if (typeof value === "string") {
    return CAPABILITY_STATUSES.includes(value) ? null : failure("INVALID_STATE", field);
  }
  if (!isRecord(value)) return failure("INVALID_FIELD", field);
  const missing = required(value, ["status"]);
  if (missing) return missing.field === "status" ? failure("REQUIRED_FIELD", `${field}.status`) : missing;
  if (!CAPABILITY_STATUSES.includes(value.status)) return failure("INVALID_STATE", `${field}.status`);
  return null;
}

function validateCompatibility(value, field) {
  if (typeof value === "string") {
    return COMPATIBILITY_STATUSES.includes(value) ? null : failure("INVALID_STATE", field);
  }
  if (!isRecord(value)) return failure("INVALID_FIELD", field);
  if (!hasOwn(value, "status")) return failure("REQUIRED_FIELD", `${field}.status`);
  return COMPATIBILITY_STATUSES.includes(value.status)
    ? null
    : failure("INVALID_STATE", `${field}.status`);
}

function validateEnvelope(value, sensitivityLevels = SENSITIVITY_LEVELS) {
  if (!isRecord(value)) return failure("INVALID_OBJECT", "");
  const missing = required(value, ["schemaVersion", "id", "revision", "createdAt"]);
  if (missing) return missing;
  if (!isPositiveInteger(value.schemaVersion)) return failure("INVALID_SCHEMA_VERSION", "schemaVersion");
  if (!isId(value.id)) return failure("INVALID_ID", "id");
  if (!isPositiveInteger(value.revision)) return failure("INVALID_REVISION", "revision");
  if (!isDateTime(value.createdAt)) return failure("INVALID_TIME", "createdAt");

  let error = optionalDate(value, "updatedAt", false);
  if (error) return error;
  error = optionalId(value, "parentId");
  if (error) return error;
  if (hasOwn(value, "dependencies")) {
    if (!Array.isArray(value.dependencies)) return failure("INVALID_FIELD", "dependencies");
    const ids = new Set();
    for (let index = 0; index < value.dependencies.length; index += 1) {
      if (!isId(value.dependencies[index])) return failure("INVALID_FIELD", `dependencies[${index}]`);
      if (ids.has(value.dependencies[index])) return failure("DUPLICATE_DEPENDENCY", `dependencies[${index}]`);
      ids.add(value.dependencies[index]);
    }
  }
  if (hasOwn(value, "ownership")) {
    if (!isRecord(value.ownership)) return failure("INVALID_FIELD", "ownership");
    if (!hasOwn(value.ownership, "ownerId")) return failure("REQUIRED_FIELD", "ownership.ownerId");
    if (!isId(value.ownership.ownerId)) return failure("INVALID_FIELD", "ownership.ownerId");
  }
  if (hasOwn(value, "sensitivity") && !sensitivityLevels.includes(value.sensitivity)) {
    return failure("INVALID_SENSITIVITY", "sensitivity");
  }
  error = optionalDate(value, "deadline");
  if (error) return error;
  if (hasOwn(value, "limits")) {
    error = validateResourceMap(value.limits, "limits");
    if (error) return error;
  }
  if (hasOwn(value, "capability")) {
    error = validateCapability(value.capability, "capability");
    if (error) return error;
  }
  if (hasOwn(value, "compatibility")) {
    error = validateCompatibility(value.compatibility, "compatibility");
    if (error) return error;
  }
  if (hasOwn(value, "optionalCapabilities")) {
    if (!Array.isArray(value.optionalCapabilities)) return failure("INVALID_FIELD", "optionalCapabilities");
    for (let index = 0; index < value.optionalCapabilities.length; index += 1) {
      if (!isId(value.optionalCapabilities[index])) {
        return failure("INVALID_FIELD", `optionalCapabilities[${index}]`);
      }
    }
  }
  return null;
}

function validateStatement(value) {
  const error = validateEnvelope(value);
  if (error) return error;
  const missing = required(value, ["statement"]);
  if (missing) return missing;
  return isId(value.statement) || (typeof value.statement === "string" && value.statement.trim().length > 0)
    ? null
    : failure("INVALID_FIELD", "statement");
}

function validateTaskObjective(value) {
  return validateStatement(value);
}

function validateTaskConstraint(value) {
  const error = validateStatement(value);
  if (error) return error;
  if (hasOwn(value, "mandatory") && typeof value.mandatory !== "boolean") {
    return failure("INVALID_FIELD", "mandatory");
  }
  return null;
}

function validateAcceptanceCriterion(value) {
  const error = validateStatement(value);
  if (error) return error;
  if (hasOwn(value, "required") && typeof value.required !== "boolean") {
    return failure("INVALID_FIELD", "required");
  }
  if (hasOwn(value, "status")) return enumField(value, "status", VERIFICATION_STATUSES);
  return null;
}

function validatePlanNode(value) {
  const error = validateEnvelope(value);
  if (error) return error;
  const missing = required(value, ["objective"]);
  if (missing) return missing;
  if (typeof value.objective !== "string") {
    const objectiveError = validateTaskObjective(value.objective);
    if (objectiveError) return objectiveError;
  } else if (!isId(value.objective) && value.objective.trim().length === 0) {
    return failure("INVALID_FIELD", "objective");
  }
  if (hasOwn(value, "status")) return enumField(value, "status", TASK_STATES);
  return null;
}

function validateExecutionPlan(value) {
  const error = validateEnvelope(value);
  if (error) return error;
  const missing = required(value, ["nodes"]);
  if (missing) return missing;
  if (!Array.isArray(value.nodes)) return failure("INVALID_FIELD", "nodes");
  for (let index = 0; index < value.nodes.length; index += 1) {
    if (isId(value.nodes[index])) continue;
    const nodeError = validatePlanNode(value.nodes[index]);
    if (nodeError) return nodeError;
  }
  return null;
}

function validateBudget(value) {
  const error = validateEnvelope(value);
  if (error) return error;
  const missing = required(value, ["limits", "used"]);
  if (missing) return missing;
  let resourceError = validateResourceMap(value.limits, "limits");
  if (resourceError) return resourceError;
  resourceError = validateResourceMap(value.used, "used");
  if (resourceError) return resourceError;
  return null;
}

function validateAuthorizationScope(value) {
  const error = validateEnvelope(value);
  if (error) return error;
  const missing = required(value, ["decision", "operations"]);
  if (missing) return missing;
  if (!["allow", "deny", "unknown"].includes(value.decision)) {
    return failure("INVALID_STATE", "decision");
  }
  if (!Array.isArray(value.operations)) return failure("INVALID_FIELD", "operations");
  for (let index = 0; index < value.operations.length; index += 1) {
    if (!isId(value.operations[index])) return failure("INVALID_FIELD", `operations[${index}]`);
  }
  return optionalDate(value, "expiresAt");
}

function validateExecutionAttempt(value) {
  const error = validateEnvelope(value);
  if (error) return error;
  const missing = required(value, ["status", "startedAt"]);
  if (missing) return missing;
  let fieldError = enumField(value, "status", TASK_STATES);
  if (fieldError) return fieldError;
  if (value.startedAt !== null && !isDateTime(value.startedAt)) {
    return failure("INVALID_TIME", "startedAt");
  }
  fieldError = optionalDate(value, "endedAt");
  if (fieldError) return fieldError;
  if (hasOwn(value, "error") && value.error !== null) {
    if (!isRecord(value.error)) return failure("INVALID_FIELD", "error");
    const errorMissing = required(value.error, ["category", "code"]);
    if (errorMissing) return failure("REQUIRED_FIELD", `error.${errorMissing.field}`);
    if (!ERROR_CATEGORIES.includes(value.error.category)) return failure("INVALID_ERROR_CATEGORY", "error.category");
    if (!isId(value.error.code)) return failure("INVALID_FIELD", "error.code");
  }
  return null;
}

function validateTask(value) {
  let error = validateEnvelope(value);
  if (error) return error;
  const fields = [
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
  const missing = required(value, fields);
  if (missing) return missing;
  if (typeof value.objective !== "string") {
    error = validateTaskObjective(value.objective);
    if (error) return error;
  } else if (value.objective.trim().length === 0) {
    return failure("INVALID_FIELD", "objective");
  }
  error = enumField(value, "status", TASK_STATES);
  if (error) return error;

  const lists = [
    ["constraints", validateTaskConstraint],
    ["acceptanceCriteria", validateAcceptanceCriterion],
    ["attempts", validateExecutionAttempt],
    ["artifacts", validateArtifact],
    ["evidence", validateExecutionEvidence],
  ];
  for (const [field, validator] of lists) {
    if (value[field] === null || value[field] === "unknown") {
      if (field === "constraints" || field === "acceptanceCriteria" || field === "attempts") {
        return failure("INVALID_FIELD", field);
      }
      continue;
    }
    if (!Array.isArray(value[field])) return failure("INVALID_FIELD", field);
    for (let index = 0; index < value[field].length; index += 1) {
      if (isId(value[field][index])) continue;
      const itemError = validator(value[field][index]);
      if (itemError) return itemError;
    }
  }
  if (!isRecord(value.inputs) && !Array.isArray(value.inputs) && value.inputs !== null && value.inputs !== "unknown") {
    return failure("INVALID_FIELD", "inputs");
  }
  if (value.plan !== null && value.plan !== "unknown" && !isId(value.plan)) {
    error = validateExecutionPlan(value.plan);
    if (error) return error;
  }
  if (value.progress !== null && value.progress !== "unknown") {
    if (typeof value.progress === "number") {
      if (value.progress < 0 || value.progress > 1) return failure("OUT_OF_RANGE", "progress");
    } else if (isRecord(value.progress)) {
      if (hasOwn(value.progress, "percent") && value.progress.percent !== null &&
          (typeof value.progress.percent !== "number" || value.progress.percent < 0 || value.progress.percent > 100)) {
        return failure("OUT_OF_RANGE", "progress.percent");
      }
      for (const field of ["completed", "total"]) {
        if (hasOwn(value.progress, field) && value.progress[field] !== null && !isNonNegativeInteger(value.progress[field])) {
          return failure("INVALID_FIELD", `progress.${field}`);
        }
      }
    } else {
      return failure("INVALID_FIELD", "progress");
    }
  }
  if (value.budget !== null && value.budget !== "unknown" && !isId(value.budget)) {
    error = validateBudget(value.budget);
    if (error) return error;
  }
  if (value.authorization !== null && value.authorization !== "unknown" && !isId(value.authorization)) {
    error = validateAuthorizationScope(value.authorization);
    if (error) return error;
  }
  if (!isRecord(value.outputs) && !Array.isArray(value.outputs) && value.outputs !== null && value.outputs !== "unknown") {
    return failure("INVALID_FIELD", "outputs");
  }
  return null;
}

function validateAgentCapability(value) {
  const error = validateEnvelope(value);
  if (error) return error;
  const missing = required(value, ["name", "status"]);
  if (missing) return missing;
  if (!isId(value.name)) return failure("INVALID_FIELD", "name");
  return ["available", "unavailable", "unknown"].includes(value.status)
    ? null
    : failure("INVALID_STATE", "status");
}

function validateModelCapability(value) {
  const error = validateEnvelope(value);
  if (error) return error;
  const missing = required(value, ["model", "status"]);
  if (missing) return missing;
  if (!isId(value.model)) return failure("INVALID_FIELD", "model");
  if (!["available", "unavailable", "unknown"].includes(value.status)) {
    return failure("INVALID_STATE", "status");
  }
  if (hasOwn(value, "contextWindow") && value.contextWindow !== null && !isPositiveInteger(value.contextWindow)) {
    return failure("INVALID_FIELD", "contextWindow");
  }
  return null;
}

function validateRoutingDecision(value) {
  const error = validateEnvelope(value);
  if (error) return error;
  const missing = required(value, ["decision", "selectedId", "candidates", "reasons"]);
  if (missing) return missing;
  if (!["selected", "unavailable", "denied", "unknown"].includes(value.decision)) {
    return failure("INVALID_STATE", "decision");
  }
  let fieldError = nullableId(value, "selectedId");
  if (fieldError) return fieldError;
  if (!Array.isArray(value.candidates) || !Array.isArray(value.reasons)) {
    return failure("INVALID_FIELD", !Array.isArray(value.candidates) ? "candidates" : "reasons");
  }
  for (let index = 0; index < value.reasons.length; index += 1) {
    if (typeof value.reasons[index] !== "string") return failure("INVALID_FIELD", `reasons[${index}]`);
  }
  if (value.decision === "selected" && !isId(value.selectedId)) {
    return failure("INVALID_SELECTION", "selectedId");
  }
  if (value.decision !== "selected" && value.selectedId !== null && value.selectedId !== "unknown") {
    return failure("INVALID_SELECTION", "selectedId");
  }
  return null;
}

function validateContextRequest(value) {
  const error = validateEnvelope(value);
  if (error) return error;
  const missing = required(value, ["query"]);
  if (missing) return missing;
  return typeof value.query === "string" && value.query.trim().length > 0
    ? null
    : failure("INVALID_FIELD", "query");
}

function validateContextBundle(value) {
  const error = validateEnvelope(value);
  if (error) return error;
  const missing = required(value, ["items", "tokenCount"]);
  if (missing) return missing;
  if (!Array.isArray(value.items)) return failure("INVALID_FIELD", "items");
  if (value.tokenCount !== null && !isNonNegativeInteger(value.tokenCount)) {
    return failure("INVALID_FIELD", "tokenCount");
  }
  if (hasOwn(value, "truncated") && typeof value.truncated !== "boolean") {
    return failure("INVALID_FIELD", "truncated");
  }
  return null;
}

function validateMemoryRecord(value) {
  const error = validateEnvelope(value);
  if (error) return error;
  const missing = required(value, ["content", "provenance", "confidence"]);
  if (missing) return missing;
  if (value.provenance !== null && value.provenance !== "unknown" &&
      typeof value.provenance !== "string" && !isRecord(value.provenance)) {
    return failure("INVALID_FIELD", "provenance");
  }
  if (value.confidence !== null &&
      (typeof value.confidence !== "number" || value.confidence < 0 || value.confidence > 1)) {
    return failure("OUT_OF_RANGE", "confidence");
  }
  return optionalDate(value, "expiresAt");
}

function validateRetrievalResult(value) {
  const error = validateEnvelope(value);
  if (error) return error;
  const missing = required(value, ["records", "status"]);
  if (missing) return missing;
  if (!Array.isArray(value.records)) return failure("INVALID_FIELD", "records");
  let fieldError = enumField(value, "status", RETRIEVAL_STATUSES);
  if (fieldError) return fieldError;
  for (let index = 0; index < value.records.length; index += 1) {
    if (isId(value.records[index])) continue;
    fieldError = validateMemoryRecord(value.records[index]);
    if (fieldError) return fieldError;
  }
  return null;
}

function validateArtifact(value) {
  const error = validateEnvelope(value);
  if (error) return error;
  const missing = required(value, ["name"]);
  if (missing) return missing;
  if (!isId(value.name)) return failure("INVALID_FIELD", "name");
  for (const field of ["uri", "mediaType"]) {
    if (hasOwn(value, field) && value[field] !== null && typeof value[field] !== "string") {
      return failure("INVALID_FIELD", field);
    }
  }
  return null;
}

function validateVerificationResult(value) {
  const error = validateEnvelope(value);
  if (error) return error;
  const missing = required(value, ["status", "criterionId"]);
  if (missing) return missing;
  const statusError = enumField(value, "status", VERIFICATION_STATUSES);
  if (statusError) return statusError;
  return nullableId(value, "criterionId");
}

function validateCostRecord(value) {
  const error = validateEnvelope(value);
  if (error) return error;
  const missing = required(value, ["amount", "usage"]);
  if (missing) return missing;
  if (value.amount !== null) {
    if (isRecord(value.amount)) {
      const amountMissing = required(value.amount, ["value", "currency"]);
      if (amountMissing) return failure("REQUIRED_FIELD", `amount.${amountMissing.field}`);
      if (!isNonNegativeNumber(value.amount.value)) return failure("INVALID_FIELD", "amount.value");
      if (!isId(value.amount.currency)) return failure("INVALID_FIELD", "amount.currency");
    } else if (!isNonNegativeNumber(value.amount)) {
      return failure("INVALID_FIELD", "amount");
    }
  }
  const usageError = validateResourceMap(value.usage, "usage");
  if (usageError) return usageError;
  if (hasOwn(value, "status") && !COST_STATUSES.includes(value.status)) {
    return failure("INVALID_STATE", "status");
  }
  if (value.status === "unknown" && (value.amount !== null || value.usage !== null)) {
    return failure("UNKNOWN_COST_MUST_BE_NULL", value.amount !== null ? "amount" : "usage");
  }
  return null;
}

function validateExecutionEvidence(value) {
  const error = validateEnvelope(value);
  if (error) return error;
  const missing = required(value, ["source", "observations"]);
  if (missing) return missing;
  if (typeof value.source !== "string" || value.source.trim().length === 0) {
    return failure("INVALID_FIELD", "source");
  }
  if (value.observations !== null && value.observations !== "unknown" &&
      !Array.isArray(value.observations) && !isRecord(value.observations)) {
    return failure("INVALID_FIELD", "observations");
  }
  return null;
}

function validateExecutionResult(value) {
  const error = validateEnvelope(value, RESULT_SENSITIVITY_LEVELS);
  if (error) return error;
  const missing = required(value, [
    "taskId",
    "nodeId",
    "availability",
    "type",
    "content",
    "text",
    "structured",
    "blocks",
    "resultRef",
    "contentSize",
    "truncated",
    "partial",
    "sensitivity",
    "source",
    "verificationStatus",
    "recovery",
  ]);
  if (missing) return missing;
  if (!isId(value.taskId)) return failure("INVALID_FIELD", "taskId");
  if (!isId(value.nodeId)) return failure("INVALID_FIELD", "nodeId");
  if (!isId(value.source) && !isRecord(value.source)) return failure("INVALID_FIELD", "source");
  if (isRecord(value.source)) {
    for (const key of ["taskId", "nodeId"]) {
      if (hasOwn(value.source, key) && !isId(value.source[key])) {
        return failure("INVALID_FIELD", `source.${key}`);
      }
    }
  }
  if (!RESULT_AVAILABILITY.includes(value.availability)) return failure("INVALID_STATE", "availability");
  if (!RESULT_TYPES.includes(value.type)) return failure("INVALID_STATE", "type");
  if (value.text !== null && typeof value.text !== "string") return failure("INVALID_FIELD", "text");
  if (value.blocks !== null && !Array.isArray(value.blocks)) return failure("INVALID_FIELD", "blocks");
  if (value.resultRef !== null && !isId(value.resultRef)) return failure("INVALID_FIELD", "resultRef");
  if (value.contentSize !== null && !isNonNegativeInteger(value.contentSize)) {
    return failure("INVALID_FIELD", "contentSize");
  }
  if (typeof value.truncated !== "boolean") return failure("INVALID_FIELD", "truncated");
  if (typeof value.partial !== "boolean") return failure("INVALID_FIELD", "partial");
  if (!RESULT_VERIFICATION_STATUSES.includes(value.verificationStatus)) {
    return failure("INVALID_STATE", "verificationStatus");
  }
  if (value.availability === "empty" && value.content !== null && value.content !== "") {
    return failure("INVALID_FIELD", "content");
  }
  if ((value.availability === "unavailable" || value.availability === "missing") && value.content !== null) {
    return failure("INVALID_FIELD", "content");
  }
  if ((value.availability === "empty" || value.availability === "unavailable" || value.availability === "missing") &&
      value.resultRef !== null) {
    return failure("INVALID_FIELD", "resultRef");
  }
  return null;
}

function validateOperationalEvent(value) {
  const error = validateEnvelope(value);
  if (error) return error;
  const missing = required(value, ["type", "occurredAt"]);
  if (missing) return missing;
  if (!isId(value.type)) return failure("INVALID_FIELD", "type");
  if (!isDateTime(value.occurredAt)) return failure("INVALID_TIME", "occurredAt");
  if (hasOwn(value, "level") && !["info", "warn", "error"].includes(value.level)) {
    return failure("INVALID_STATE", "level");
  }
  return null;
}

const validators = {
  TaskObjective: validateTaskObjective,
  TaskConstraint: validateTaskConstraint,
  AcceptanceCriterion: validateAcceptanceCriterion,
  Task: validateTask,
  ExecutionPlan: validateExecutionPlan,
  PlanNode: validatePlanNode,
  ExecutionAttempt: validateExecutionAttempt,
  AgentCapability: validateAgentCapability,
  ModelCapability: validateModelCapability,
  RoutingDecision: validateRoutingDecision,
  ContextRequest: validateContextRequest,
  ContextBundle: validateContextBundle,
  MemoryRecord: validateMemoryRecord,
  RetrievalResult: validateRetrievalResult,
  Artifact: validateArtifact,
  VerificationResult: validateVerificationResult,
  Budget: validateBudget,
  CostRecord: validateCostRecord,
  ExecutionEvidence: validateExecutionEvidence,
  OperationalEvent: validateOperationalEvent,
  AuthorizationScope: validateAuthorizationScope,
  ExecutionResult: validateExecutionResult,
};

export function validateContract(kind, value) {
  try {
    if (typeof kind !== "string" || !hasOwn(validators, kind)) {
      return failure("UNKNOWN_KIND", "kind");
    }
    const jsonError = inspectJson(value);
    if (jsonError) return jsonError;
    const contractError = validators[kind](value);
    return contractError || { ok: true, value };
  } catch {
    return failure("MALFORMED_INPUT", "");
  }
}
