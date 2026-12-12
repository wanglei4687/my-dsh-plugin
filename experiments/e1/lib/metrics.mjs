// Aggregation of per-query outcomes into headline metrics.

export function p95(values) {
  if (!values.length) return 0;
  const s = [...values].sort((a, b) => a - b);
  const idx = Math.ceil(0.95 * s.length) - 1;
  return s[Math.max(0, idx)];
}

export function mean(values) {
  if (!values.length) return 0;
  return values.reduce((a, b) => a + b, 0) / values.length;
}

function setEqual(a, b) {
  const sa = [...new Set(a)].sort();
  const sb = [...new Set(b)].sort();
  return sa.length === sb.length && sa.every((v, i) => v === sb[i]);
}

export function aggregate(outcomes, queries) {
  const byQ = new Map(queries.map((q) => [q.id, q]));
  const answerable = outcomes.filter((o) => byQ.get(o.queryId)?.answerId != null);
  const unsupported = outcomes.filter((o) => byQ.get(o.queryId)?.answerId == null);
  const evidence = answerable.filter(
    (o) => byQ.get(o.queryId).intent === 'why' || byQ.get(o.queryId).intent === 'evidence',
  );

  let recall1Hit = 0;
  let recall5Hit = 0;
  let taskHit = 0;
  let staleCount = 0;
  for (const o of answerable) {
    const q = byQ.get(o.queryId);
    if (o.coverTop1.includes(q.answerId)) recall1Hit++;
    if (o.top5CoverIds.includes(q.answerId)) recall5Hit++;
    if (o.answered && o.coverTop1.includes(q.answerId)) taskHit++;
    if (o.top1StaleItem || o.top1HasStaleSource) staleCount++;
  }

  let evidenceHit = 0;
  let hypothesisContam = 0;
  for (const o of evidence) {
    const q = byQ.get(o.queryId);
    if (o.answered && setEqual(o.citedIds, q.supports || [])) evidenceHit++;
    if (o.answered && o.top1CoversHypothesis) hypothesisContam++;
  }

  let unsupportedAnswered = 0;
  for (const o of unsupported) if (o.answered) unsupportedAnswered++;

  // Whether this experiment emits citations at all (one-hop evidence /
  // evidence-position routing). Evidence correctness is only a number when the
  // experiment BOTH emits citations AND the split has at least one evidence
  // query to grade; otherwise it is null ("0% correct" would be misleading:
  // either no citation was attempted, or there is nothing to grade).
  const emitsCitations = outcomes.some((o) => o.emitsCitations);

  const latencies = outcomes.map((o) => o.cost.latencyMs);
  const cost = {
    p95LatencyMs: p95(latencies),
    meanLatencyMs: mean(latencies),
    meanScoringOps: mean(outcomes.map((o) => o.cost.scoringOps)),
    meanShortlistOps: mean(outcomes.map((o) => o.cost.shortlistOps)),
    meanRerankOps: mean(outcomes.map((o) => o.cost.rerankOps)),
    invocations: outcomes.reduce((s, o) => s + o.cost.invocations, 0),
    extraOps: outcomes.reduce((s, o) => s + o.cost.extraOps, 0),
  };

  return {
    nQueries: outcomes.length,
    nAnswerable: answerable.length,
    nUnsupported: unsupported.length,
    nEvidence: evidence.length,
    recallAt1: answerable.length ? recall1Hit / answerable.length : 0,
    recallAt5: answerable.length ? recall5Hit / answerable.length : 0,
    taskSuccess: answerable.length ? taskHit / answerable.length : 0,
    evidenceCorrectness: emitsCitations && evidence.length
      ? evidenceHit / evidence.length
      : null,
    hypothesisContamination: evidence.length ? hypothesisContam / evidence.length : 0,
    staleRate: answerable.length ? staleCount / answerable.length : 0,
    unsupportedRate: unsupported.length ? unsupportedAnswered / unsupported.length : 0,
    cost,
    counts: {
      recall1: [recall1Hit, answerable.length],
      recall5: [recall5Hit, answerable.length],
      taskSuccess: [taskHit, answerable.length],
      evidenceCorrectness: emitsCitations && evidence.length
        ? [evidenceHit, evidence.length]
        : null,
      hypothesisContamination: [hypothesisContam, evidence.length],
      stale: [staleCount, answerable.length],
      unsupported: [unsupportedAnswered, unsupported.length],
    },
  };
}
