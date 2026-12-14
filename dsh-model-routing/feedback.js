// Diagnostic only. Neither the selector nor the policy loader reads these gates.
export const reviewCriteria = Object.freeze({
  minChangeCoverage: 0.8, minWeightPerArm: 20, halfLifeDays: 30,
})

export function verdictWeight(time, now, halfLifeDays = reviewCriteria.halfLifeDays) {
  const at = Date.parse(time)
  if (!Number.isFinite(at) || at > now) return 0
  return 0.5 ** ((now - at) / (halfLifeDays * 86400000))
}

// The interval describes raw observed judgments. A decayed weight is not a
// binomial sample size and must never be substituted for n.
export function acceptance(accepted, samples) {
  if (!samples) return {samples:0,acceptRate:null,wilson95:null}
  const n=samples, p=accepted/n, z=1.959963984540054
  const divisor=1+z*z/n, center=p+z*z/(2*n)
  const radius=z*Math.sqrt(p*(1-p)/n+z*z/(4*n*n))
  return {samples,acceptRate:p,wilson95:[accepted ? (center-radius)/divisor : 0,
    accepted < n ? (center+radius)/divisor : 1]}
}

export function reviewReadiness(task, quality, weights, mismatches) {
  const reasons = []
  if (task === 'unknown') reasons.push('unknownTask')
  if (mismatches) reasons.push('replayMismatch')
  if (quality.evidence !== 'bothObserved') reasons.push(quality.evidence)
  if ((quality.changeCoverage ?? 0) < reviewCriteria.minChangeCoverage) reasons.push('lowCoverage')
  if (Math.min(weights.withHealth,weights.withoutHealth) < reviewCriteria.minWeightPerArm)
    reasons.push('lowWeight')
  if (quality.evidence === 'bothObserved' &&
      quality.withHealth.wilson95[0] <= quality.withoutHealth.wilson95[1])
    reasons.push('noClearAdvantage')
  return {status:reasons.length ? 'keepShadow' : 'manualReview',reasons,weights}
}
