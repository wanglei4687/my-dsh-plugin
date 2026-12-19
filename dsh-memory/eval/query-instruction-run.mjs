// MEM-QUERY-01 CLI orchestration.
//
// Default run:
//   node dsh-memory/eval/query-instruction-run.mjs --backend=deterministic
//
// Every profile/variant/split gets a fresh host and temporary SQLite database.
// Variants are evaluated sequentially; deterministic runs are executed twice
// and rankings are compared for reproducibility.
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { dirname, isAbsolute, join, relative, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { createHash } from 'node:crypto'
import { execFileSync } from 'node:child_process'
import { isDeepStrictEqual } from 'node:util'
import { embeddingProfiles, getEmbeddingProfile } from '../embedding-profiles.js'
import {
  BACKEND_EVIDENCE_CLASS,
  fetchOllamaDigest,
  prepareReplayCache,
  runFixtureEvaluation,
  validateCorpus,
  warmUpOllamaProfile,
} from './query-instruction-backend.mjs'
import { queryInstructionVariantIds, queryInstructionVariants } from './query-instruction-variants.mjs'
import { DIRECTIONS, pairedComparison, summarizeCorpus } from './query-instruction-metrics.mjs'
import {
  MEM_RECALL_01_REQUIREMENTS,
  REPORT_SCHEMA_VERSION,
  REPORT_VERSION,
  buildRunReport,
  decidePromotion,
  renderMarkdown,
  validateReport,
  variantReports,
} from './query-instruction-report.mjs'

const EVAL_DIR = dirname(fileURLToPath(import.meta.url))
const DEFAULT_REPO_ROOT = resolve(EVAL_DIR, '..', '..')
const REPORT_BASENAME = 'mem-query-01-report-v1'
const MANIFEST_RELATIVE = 'dsh-memory/eval/query-instruction-manifest.json'
const MANIFEST_SCHEMA_VERSION = 'mem-query-01-manifest-v1'
const REQUIRED_MANIFEST_FILE_KEYS = Object.freeze([
  'developmentCorpus',
  'heldoutCorpus',
  'variantsModule',
  'metricsModule',
  'backendModule',
  'reportModule',
  'reportSchema',
  'runnerModule',
])
const BACKENDS = ['deterministic', 'ollama-replay', 'ollama-live']
const SPLITS = ['development', 'heldout']

function sha256Bytes(bytes) {
  return createHash('sha256').update(bytes).digest('hex')
}

function sha256File(path) {
  return sha256Bytes(readFileSync(path))
}

function repoPath(repoRoot, relative) {
  return join(repoRoot, relative)
}

function corpusPaths(repoRoot = DEFAULT_REPO_ROOT) {
  return {
    development: repoPath(repoRoot, 'dsh-memory/eval/query-instruction-corpus.development.json'),
    heldout: repoPath(repoRoot, 'dsh-memory/eval/query-instruction-corpus.heldout.json'),
    manifest: repoPath(repoRoot, MANIFEST_RELATIVE),
  }
}

export function parseArgs(argv = process.argv.slice(2)) {
  const options = {
    backend: 'deterministic',
    profiles: Object.keys(embeddingProfiles),
    variantIds: [...queryInstructionVariantIds],
    splits: [...SPLITS],
    batchSize: 4,
    outDir: null,
    manifestPath: null,
    reportBasename: null,
    write: true,
    help: false,
  }
  const list = value => value.split(',').map(item => item.trim()).filter(Boolean)
  for (const arg of argv) {
    if (arg === '--help' || arg === '-h') {
      options.help = true
      continue
    }
    if (!arg.startsWith('--')) throw new Error('Unknown argument: ' + arg)
    const equal = arg.indexOf('=')
    if (equal < 0) throw new Error('Arguments must use --name=value: ' + arg)
    const name = arg.slice(2, equal)
    const value = arg.slice(equal + 1)
    if (name === 'backend') options.backend = value
    else if (name === 'profiles') options.profiles = list(value)
    else if (name === 'variants') options.variantIds = list(value)
    else if (name === 'splits') options.splits = list(value)
    else if (name === 'batch-size') {
      const parsed = Number(value)
      if (!Number.isInteger(parsed) || parsed < 1) throw new Error('--batch-size must be a positive integer')
      options.batchSize = parsed
    } else if (name === 'out-dir') {
      options.outDir = value
    } else if (name === 'manifest') {
      options.manifestPath = value
    } else if (name === 'report-basename') {
      options.reportBasename = value
    } else if (name === 'no-write') {
      if (value !== 'true' && value !== '1') throw new Error('--no-write uses --no-write=true')
      options.write = false
    } else {
      throw new Error('Unknown option: --' + name)
    }
  }
  if (options.help) return options
  if (!BACKENDS.includes(options.backend)) throw new Error('Unknown backend: ' + options.backend)
  if (options.profiles.length === 0) throw new Error('At least one profile is required')
  for (const profile of options.profiles) {
    if (!Object.hasOwn(embeddingProfiles, profile)) throw new Error('Unknown profile: ' + profile)
  }
  if (options.variantIds.length === 0) throw new Error('At least one variant is required')
  for (const variantId of options.variantIds) {
    if (!Object.hasOwn(queryInstructionVariants, variantId)) throw new Error('Unknown variant: ' + variantId)
  }
  if (options.splits.length === 0) throw new Error('At least one split is required')
  for (const split of options.splits) {
    if (!SPLITS.includes(split)) throw new Error('Unknown split: ' + split)
  }
  if (options.manifestPath !== null && !options.manifestPath) throw new Error('--manifest requires a non-empty path')
  if (options.reportBasename !== null && !/^[A-Za-z0-9._-]+$/.test(options.reportBasename)) {
    throw new Error('--report-basename must be a safe file basename')
  }
  options.profiles = [...new Set(options.profiles)]
  options.variantIds = [...new Set(options.variantIds)]
  options.splits = [...new Set(options.splits)]
  if (options.outDir !== null) {
    options.outDir = isAbsolute(options.outDir) ? options.outDir : resolve(process.cwd(), options.outDir)
  }
  return options
}

export function verifyManifest(manifest, repoRoot = DEFAULT_REPO_ROOT) {
  const errors = []
  if (!manifest || typeof manifest !== 'object' || Array.isArray(manifest)) {
    return { ok: false, errors: ['manifest must be an object'] }
  }
  if (manifest.schemaVersion !== MANIFEST_SCHEMA_VERSION) {
    errors.push(`manifest.schemaVersion must be ${MANIFEST_SCHEMA_VERSION}`)
  }
  if (manifest.suite !== 'MEM-QUERY-01') errors.push('manifest.suite must be MEM-QUERY-01')
  if (manifest.evaluationSuite === 'MEM-EVAL-01' || Object.hasOwn(manifest, 'realEvaluation')) {
    const pin = manifest.realEvaluation
    if (typeof pin?.model !== 'string' || !pin.model.trim() ||
        typeof pin.expectedDigest !== 'string' || !/^[a-f0-9]{64}$/.test(pin.expectedDigest)) {
      errors.push('realEvaluation requires a model and a SHA-256 expectedDigest')
    }
  }
  if (!manifest.files || typeof manifest.files !== 'object' || Array.isArray(manifest.files)) {
    errors.push('manifest.files must be an object')
  } else {
    for (const key of REQUIRED_MANIFEST_FILE_KEYS) {
      if (!manifest.files[key]) errors.push(`manifest.files.${key} is required`)
    }
    for (const [key, entry] of Object.entries(manifest.files)) {
      if (!entry || typeof entry.path !== 'string' || typeof entry.sha256 !== 'string') {
        errors.push(`manifest.files.${key} must contain path and sha256`)
        continue
      }
      const absolute = repoPath(repoRoot, entry.path)
      if (!existsSync(absolute)) {
        errors.push(`manifest file is missing: ${entry.path}`)
        continue
      }
      const actual = sha256File(absolute)
      if (actual !== entry.sha256) {
        errors.push(`manifest hash mismatch for ${entry.path}: expected ${entry.sha256}, got ${actual}`)
      }
    }
  }
  if (typeof manifest.corpusVersion !== 'string' || !manifest.corpusVersion) {
    errors.push('manifest.corpusVersion is required')
  }
  if (!manifest.counts || typeof manifest.counts !== 'object') {
    errors.push('manifest.counts is required')
  }
  if (!manifest.frozenGates || typeof manifest.frozenGates !== 'object' || Array.isArray(manifest.frozenGates)) {
    errors.push('manifest.frozenGates is required')
  }
  if (manifest.files) {
    for (const split of SPLITS) {
      const key = split + 'Corpus'
      const entry = manifest.files[key]
      if (!entry || typeof entry.path !== 'string') continue
      const absolute = repoPath(repoRoot, entry.path)
      if (!existsSync(absolute)) continue
      try {
        const corpus = JSON.parse(readFileSync(absolute, 'utf8'))
        if (corpus.corpusVersion !== manifest.corpusVersion) {
          errors.push(`${entry.path}.corpusVersion differs from manifest.corpusVersion`)
        }
        if (corpus.split !== split) {
          errors.push(`${entry.path}.split must be ${split}`)
        }
        const counts = summarizeCorpus(corpus)
        if (!isDeepStrictEqual(counts, manifest.counts?.[split])) {
          errors.push(`manifest.counts.${split} does not match the frozen corpus`)
        }
      } catch (error) {
        errors.push(`${entry.path} is not valid JSON: ${error.message}`)
      }
    }
  }
  return { ok: errors.length === 0, errors }
}

function manifestPaths(repoRoot, manifestPath) {
  const absolute = manifestPath
    ? (isAbsolute(manifestPath) ? manifestPath : repoPath(repoRoot, manifestPath))
    : repoPath(repoRoot, MANIFEST_RELATIVE)
  const rel = relative(repoRoot, absolute)
  return {
    absolute,
    relative: rel && !rel.startsWith('..') && !isAbsolute(rel) ? rel : absolute,
  }
}

function loadInputs(repoRoot = DEFAULT_REPO_ROOT, manifestPath = null) {
  const manifestFile = manifestPaths(repoRoot, manifestPath)
  const manifest = JSON.parse(readFileSync(manifestFile.absolute, 'utf8'))
  const verification = verifyManifest(manifest, repoRoot)
  if (!verification.ok) throw new Error('MEM-QUERY-01 manifest verification failed:\n- ' + verification.errors.join('\n- '))
  const developmentPath = repoPath(repoRoot, manifest.files.developmentCorpus.path)
  const heldoutPath = repoPath(repoRoot, manifest.files.heldoutCorpus.path)
  const paths = {
    development: developmentPath,
    heldout: heldoutPath,
    manifest: manifestFile.absolute,
    manifestRelative: manifestFile.relative,
  }
  const corpora = {
    development: JSON.parse(readFileSync(developmentPath, 'utf8')),
    heldout: JSON.parse(readFileSync(heldoutPath, 'utf8')),
  }
  return { manifest, corpora, paths }
}

function idSets(corpus) {
  const scenarioIds = new Set()
  const fixtureIds = new Set()
  const queryIds = new Set()
  for (const project of corpus.projects ?? []) {
    for (const record of project.records ?? []) {
      if (record.scenarioId) scenarioIds.add(record.scenarioId)
      if (record.fixtureId) fixtureIds.add(record.fixtureId)
    }
  }
  for (const query of corpus.queries ?? []) {
    if (query.scenarioId) scenarioIds.add(query.scenarioId)
    if (query.queryId) queryIds.add(query.queryId)
  }
  return { scenarioIds, fixtureIds, queryIds }
}

function intersection(left, right) {
  return [...left].filter(item => right.has(item)).sort()
}

export function splitDisjointness(development, heldout) {
  const left = idSets(development)
  const right = idSets(heldout)
  const conflicts = {
    scenarioIds: intersection(left.scenarioIds, right.scenarioIds),
    fixtureIds: intersection(left.fixtureIds, right.fixtureIds),
    queryIds: intersection(left.queryIds, right.queryIds),
  }
  return {
    ok: conflicts.scenarioIds.length === 0 && conflicts.fixtureIds.length === 0 && conflicts.queryIds.length === 0,
    conflicts,
  }
}

function cleanErrorsForReport(validation) {
  return {
    ok: validation.ok,
    errors: validation.errors ?? [],
  }
}

function gitRevision(repoRoot) {
  let commit = null
  let workingTreeDirty = false
  try {
    commit = execFileSync('git', ['rev-parse', 'HEAD'], {
      cwd: repoRoot,
      encoding: 'utf8',
      stdio: ['ignore', 'pipe', 'ignore'],
    }).trim()
  } catch { /* source evidence stays explicit when Git is unavailable */ }
  try {
    const status = execFileSync('git', ['status', '--porcelain'], {
      cwd: repoRoot,
      encoding: 'utf8',
      stdio: ['ignore', 'pipe', 'ignore'],
    })
    workingTreeDirty = status.trim().length > 0
  } catch { /* leave dirty unknown as false only when Git is unavailable */ }
  return { commit, workingTreeDirty }
}

function computeReportHashes(manifest, repoRoot, manifestRelative = MANIFEST_RELATIVE) {
  const hashes = {}
  for (const [key, entry] of Object.entries(manifest.files)) {
    const absolute = repoPath(repoRoot, entry.path)
    if (!existsSync(absolute)) throw new Error('Missing manifest file while building report hashes: ' + entry.path)
    hashes[key] = { file: entry.path, sha256: sha256File(absolute) }
  }
  const manifestPath = isAbsolute(manifestRelative)
    ? manifestRelative
    : repoPath(repoRoot, manifestRelative)
  hashes.manifest = {
    file: manifestRelative,
    sha256: sha256File(manifestPath),
  }
  return hashes
}

function rankingSignature(result) {
  if (!result?.valid) {
    return {
      valid: false,
      invalidations: (result?.invalidations ?? []).map(item => `${item.code}:${item.message}`),
    }
  }
  return {
    valid: true,
    rows: result.rows.map(row => ({
      queryId: row.queryId,
      primary: row.primary.returnedIds,
      keyword: row.keyword?.returnedIds ?? null,
      semantic: row.semantic?.returnedIds ?? null,
      strict: Object.fromEntries(
        Object.entries(row.strict ?? {}).map(([floor, search]) => [floor, search.returnedIds]),
      ),
    })),
  }
}

function passSignatureDigest(results) {
  const payload = results
    .map(entry => ({
      key: `${entry.profileId}|${entry.split}|${entry.variantId}`,
      signature: rankingSignature(entry.result),
    }))
    .sort((left, right) => left.key.localeCompare(right.key))
  return sha256Bytes(JSON.stringify(payload))
}

function comparePasses(first, second) {
  const firstMap = new Map(first.map(entry => [`${entry.profileId}|${entry.split}|${entry.variantId}`, entry]))
  const secondMap = new Map(second.map(entry => [`${entry.profileId}|${entry.split}|${entry.variantId}`, entry]))
  const keys = new Set([...firstMap.keys(), ...secondMap.keys()])
  const mismatchedRuns = []
  let allValid = true
  for (const key of [...keys].sort()) {
    const left = firstMap.get(key)
    const right = secondMap.get(key)
    if (!left || !right) {
      mismatchedRuns.push(key)
      allValid = false
      continue
    }
    if (!left.result?.valid || !right.result?.valid) allValid = false
    if (!isDeepStrictEqual(rankingSignature(left.result), rankingSignature(right.result))) {
      mismatchedRuns.push(key)
    }
  }
  const digest = passSignatureDigest(first)
  return {
    applicable: true,
    ok: mismatchedRuns.length === 0 && allValid,
    checkedPasses: 2,
    comparedRuns: keys.size,
    rankingDigestSha256: digest,
    mismatchedRuns,
  }
}

function buildReportRuns(passResults) {
  const baselineByKey = new Map()
  for (const entry of passResults) {
    if (entry.variantId === 'Q0') baselineByKey.set(`${entry.profileId}|${entry.split}`, entry)
  }
  return passResults.map(entry => {
    let paired = null
    if (entry.variantId !== 'Q0' && entry.result.valid) {
      const baseline = baselineByKey.get(`${entry.profileId}|${entry.split}`)
      if (baseline?.result.valid) paired = pairedComparison(baseline.result.rows, entry.result.rows)
    }
    return buildRunReport({
      result: entry.result,
      variant: entry.variant,
      split: entry.split,
      pairedVsQ0: paired,
    })
  })
}

function buildProfileReports(passResults) {
  const byProfile = new Map()
  for (const entry of passResults) {
    const current = byProfile.get(entry.profileId)
    if (!current || (!current.result.valid && entry.result.valid)) byProfile.set(entry.profileId, entry)
  }
  return [...byProfile.entries()].map(([profileId, entry]) => {
    const result = entry.result
    const catalog = getEmbeddingProfile(profileId)
    return {
      profileId,
      nominalModel: catalog.model,
      backendModel: result.model ?? null,
      modelDigest: result.modelDigest ?? null,
      digestKind: result.digestKind ?? null,
      rawDimensions: result.rawDimensions ?? null,
      outputDimensions: result.outputDimensions ?? null,
      normalize: result.normalize ?? null,
      documentPrefix: result.documentPrefix ?? null,
      documentVectorRevision: result.documentVectorRevision ?? null,
      catalogQueryPrefix: catalog.queryPrefix ?? '',
      queryPrefixSource: 'variant-override',
    }
  })
}

function providerDigestValidity(backend, passResults, replay) {
  if (backend === 'deterministic') {
    return {
      applicable: false,
      ok: true,
      kind: 'synthetic',
      note: 'Deterministic backend has no provider digest; synthetic vector configuration digests are recorded per run.',
    }
  }
  const failures = []
  let checked = 0
  for (const entry of passResults) {
    const result = entry.result
    if (result.valid) {
      checked++
      if (!result.digestBefore || !result.digestAfter || result.digestBefore !== result.digestAfter) {
        failures.push(`${entry.profileId}/${entry.split}/${entry.variantId}: digest before/after differ or are missing`)
      }
    } else if ((result.invalidations ?? []).some(item => item.code === 'digest-change')) {
      failures.push(`${entry.profileId}/${entry.split}/${entry.variantId}: digest changed during run`)
    }
  }
  if (backend === 'ollama-replay' && replay) {
    for (const [model, digest] of Object.entries(replay.digests ?? {})) {
      if (replay.digestsAfter?.[model] !== digest) failures.push(`replay preparation digest changed for ${model}`)
    }
  }
  return {
    applicable: true,
    ok: failures.length === 0 && checked > 0,
    checkedRuns: checked,
    failures,
    note: 'Model digest is verified before and after each real-provider run; a change invalidates the run.',
  }
}

function buildUnresolvedTradeoffs({ backend, corporaCounts, manifest }) {
  const heldout = corporaCounts.heldout
  const positives = DIRECTIONS.map(direction => heldout.directions[direction].positives)
  const absent = DIRECTIONS.map(direction => heldout.directions[direction].absent)
  const minimum = manifest.frozenGates?.proposedMinimumHeldout ?? {
    positivesPerDirection: 30,
    absentPerDirection: 15,
  }
  const belowMinimum = positives.some(count => count < minimum.positivesPerDirection) ||
    absent.some(count => count < minimum.absentPerDirection)
  const tradeoffs = [
    'Deterministic evidence uses synthetic mirrored hashing vectors; it measures regression mechanics and does not measure Qwen3-Embedding-0.6B semantic quality.',
  ]
  if (backend === 'deterministic') {
    tradeoffs.push('Deterministic vectors repeat a 64-dimensional hashed base across raw dimensions, so identical profile or dimension rows are a property of the synthetic regression fixture and are not evidence about Qwen3 profile quality.')
  }
  tradeoffs.push(
    'Real replay measures ranking with batched provider vectors, not provider inference latency; live and batch timings are kept separate and are never mixed.',
    'Strict-hybrid floors are development-only calibration diagnostics and are not acceptance thresholds.',
    'Q5-decision-v1 is restricted to explicit project_decision fixtures; its smaller paired denominators must not be treated as broad-recall evidence.',
    'The existing 24-case Chinese-directed suite remains a separate unchanged diagnostic and is not merged into these denominators.',
    'The qwen3-legacy and qwen3 catalog profiles share the same stored document representation; overriding the catalog query prefix with a variant makes those two profiles equivalent under Q×profile runs, so their duplicate rows are not independent evidence.',
    belowMinimum
      ? `Held-out per-direction positives range ${Math.min(...positives)}–${Math.max(...positives)} and absent queries range ${Math.min(...absent)}–${Math.max(...absent)}; the proposed minimum is ${minimum.positivesPerDirection}/${minimum.absentPerDirection}, so prospective validation is incomplete.`
      : `Held-out per-direction positives range ${Math.min(...positives)}–${Math.max(...positives)} and absent queries range ${Math.min(...absent)}–${Math.max(...absent)}, meeting the proposed minimum of ${minimum.positivesPerDirection}/${minimum.absentPerDirection}; real-provider evidence and independent review are still required before promotion.`,
    'Answer-bearing precision@5 uses five slots per positive query; fewer than five returned results are counted in the five-slot denominator.',
    'A future policy must calibrate rejection and latency per profile and purpose; the harness does not establish a production threshold.',
  )
  return tradeoffs
}

function buildProviderPreparation({ backend, replay, warmUp }) {
  if (backend === 'deterministic') {
    return {
      backend,
      network: 'none',
      interceptUrl: 'http://deterministic.local/v1/embeddings',
      embedder: 'mirrored FNV-1a NFKC/lowercase char-trigram + word-token hashing, unit-normalized; 64-dimensional base vector repeated to the profile raw dimension so truncation remains nonzero',
    }
  }
  if (backend === 'ollama-replay') {
    return {
      backend,
      batches: replay?.batches ?? [],
      digests: replay?.digests ?? {},
      digestsAfter: replay?.digestsAfter ?? {},
      inputsRequested: replay?.inputsRequested ?? 0,
      uniqueInputs: replay?.uniqueInputs ?? 0,
      cachedVectors: replay?.cachedVectors ?? 0,
      note: 'Provider batch timings are separate from replay search latencies; replay is not provider inference latency.',
    }
  }
  return {
    backend,
    warmUp: warmUp ?? [],
    note: 'Direct sequential provider calls after warm-up; live latencies are never mixed with replay results.',
  }
}

function summarizeForConsole(report, files) {
  const lines = []
  lines.push(`MEM-QUERY-01 ${report.backend}`)
  lines.push(`evidence class: ${report.evidenceClass}`)
  lines.push(`decision: ${report.decision}`)
  lines.push(`validity: overall=${report.validity.overall} runs=${report.validity.runs.ok} manifest=${report.validity.manifestHashes.ok} corpus=${report.validity.corpusValidation.ok} splits=${report.validity.splitDisjointness.ok}`)
  lines.push(`reproducibility: ${report.validity.reproducibility.applicable ? `ok=${report.validity.reproducibility.ok} passes=${report.validity.reproducibility.checkedPasses} digest=${report.validity.reproducibility.rankingDigestSha256}` : 'not-applicable'}`)
  lines.push(`runs: ${report.runs.length}; valid runs: ${report.runs.filter(run => run.valid).length}`)
  for (const split of ['heldout', 'development']) {
    const counts = report.corpus[split]
    const first = counts.directions[DIRECTIONS[0]]
    lines.push(`corpus ${split}: per direction ${first.positives} positive / ${first.absent} absent; total ${counts.records} records, ${counts.scenarios} scenarios, ${counts.queries} queries`)
  }
  if (report.backend === 'deterministic') {
    lines.push('deterministic mode: synthetic-regression-only; semantic quality unmeasured')
  }
  for (const profile of report.profiles) {
    const runs = report.runs
      .filter(run => run.split === 'heldout' && run.profileId === profile.profileId && run.metrics)
      .sort((left, right) => queryInstructionVariantIds.indexOf(left.variantId) - queryInstructionVariantIds.indexOf(right.variantId))
    for (const run of runs) {
      const m = run.metrics.overall
      lines.push(`heldout ${profile.profileId} ${run.variantId}: top1=${m.top1.numerator}/${m.top1.denominator} recall5=${m.recall5.numerator}/${m.recall5.denominator} mrr5=${m.mrr5.value?.toFixed(4) ?? '—'} answerRecall5=${m.answerRecall5.numerator}/${m.answerRecall5.denominator} answerPrecision5=${m.answerPrecision5.numerator}/${m.answerPrecision5.denominator} absentRejection=${m.absentRejection.numerator}/${m.absentRejection.denominator}`)
    }
  }
  lines.push(`report: ${files.json}`)
  lines.push(`markdown: ${files.markdown}`)
  return lines.join('\n')
}

export async function runQueryInstructionEvaluation({
  backend = 'deterministic',
  profiles = Object.keys(embeddingProfiles),
  variantIds = [...queryInstructionVariantIds],
  splits = [...SPLITS],
  fetchImpl = globalThis.fetch,
  batchSize = 4,
  write = true,
  outDir = null,
  manifestPath = null,
  reportBasename = null,
  repoRoot = DEFAULT_REPO_ROOT,
  generatedAt = new Date().toISOString(),
} = {}) {
  if (!BACKENDS.includes(backend)) throw new Error('Unknown backend: ' + backend)
  if (reportBasename !== null && !/^[A-Za-z0-9._-]+$/.test(reportBasename)) {
    throw new Error('reportBasename must be a safe file basename')
  }
  const { manifest, corpora, paths } = loadInputs(repoRoot, manifestPath)
  const outputDir = outDir ?? dirname(paths.manifest)
  const files = {
    json: join(outputDir, (reportBasename ?? REPORT_BASENAME) + '.json'),
    markdown: join(outputDir, (reportBasename ?? REPORT_BASENAME) + '.md'),
  }

  const corpusCounts = {
    development: summarizeCorpus(corpora.development),
    heldout: summarizeCorpus(corpora.heldout),
  }
  const validationDevelopment = validateCorpus(corpora.development)
  const validationHeldout = validateCorpus(corpora.heldout)
  const corpusValidation = {
    ok: validationDevelopment.ok && validationHeldout.ok &&
      corpora.development.split === 'development' && corpora.heldout.split === 'heldout',
    errors: [
      ...validationDevelopment.errors,
      ...validationHeldout.errors,
      ...(corpora.development.split === 'development' ? [] : ['development corpus split field is not development']),
      ...(corpora.heldout.split === 'heldout' ? [] : ['heldout corpus split field is not heldout']),
    ],
  }
  const disjointness = splitDisjointness(corpora.development, corpora.heldout)
  const manifestHashes = verifyManifest(manifest, repoRoot)
  const hashes = computeReportHashes(manifest, repoRoot, paths.manifestRelative)

  const identity = manifest.realEvaluation
  let replay = null
  const warmUp = []
  if (backend === 'ollama-replay') {
    replay = await prepareReplayCache({
      identity,
      profiles,
      variants: variantIds.map(id => queryInstructionVariants[id]),
      corpora: splits.map(split => corpora[split]),
      fetchImpl,
      batchSize,
    })
  } else if (backend === 'ollama-live') {
    for (const profileId of profiles) {
      warmUp.push(await warmUpOllamaProfile({ profileId, fetchImpl, identity }))
    }
  }

  const evaluatePass = async () => {
    const results = []
    for (const profileId of profiles) {
      for (const split of splits) {
        const corpus = corpora[split]
        for (const variantId of variantIds) {
          const variant = queryInstructionVariants[variantId]
          const queries = corpus.queries.filter(query => {
            const variantApplies = variant.requiresPurpose === null || query.explicitPurpose === variant.requiresPurpose
            return variantApplies
          })
          const result = await runFixtureEvaluation({
            identity,
            corpus,
            backend,
            profileId,
            variant,
            queries,
            fetchImpl,
            replay,
            includeDiagnostics: true,
            includeStrict: split === 'development',
            strictFloors: [0.3, 0.4, 0.5, 0.6],
          })
          results.push({ profileId, split, variantId, variant, result })
        }
      }
    }
    return results
  }

  const firstPass = await evaluatePass()
  let secondPass = null
  let reproducibility
  if (backend === 'deterministic') {
    secondPass = await evaluatePass()
    reproducibility = comparePasses(firstPass, secondPass)
  } else {
    reproducibility = {
      applicable: false,
      ok: true,
      checkedPasses: 1,
      comparedRuns: firstPass.length,
      rankingDigestSha256: null,
      note: 'Reproducibility assertion applies only to the deterministic backend; real modes use verified provider digests.',
    }
  }

  const reportRuns = buildReportRuns(firstPass)
  const reportProfiles = buildProfileReports(firstPass)
  const invalidRuns = firstPass
    .filter(entry => !entry.result.valid)
    .map(entry => ({
      profileId: entry.profileId,
      variantId: entry.variantId,
      split: entry.split,
      code: entry.result.invalidations?.[0]?.code ?? 'invalid',
      message: entry.result.invalidations?.[0]?.message ?? 'run invalid',
    }))
  const runsValidity = {
    ok: invalidRuns.length === 0 && firstPass.length > 0,
    total: firstPass.length,
    valid: firstPass.filter(entry => entry.result.valid).length,
    invalid: invalidRuns,
  }
  const providerDigest = providerDigestValidity(backend, firstPass, replay)

  const validityObject = {
    manifestHashes: cleanErrorsForReport(manifestHashes),
    corpusValidation,
    splitDisjointness: {
      ok: disjointness.ok,
      conflicts: disjointness.conflicts,
    },
    runs: runsValidity,
    reproducibility: {
      applicable: reproducibility.applicable,
      ok: reproducibility.ok,
      checkedPasses: reproducibility.checkedPasses,
      comparedRuns: reproducibility.comparedRuns,
      rankingDigestSha256: reproducibility.rankingDigestSha256,
      mismatchedRuns: reproducibility.mismatchedRuns ?? [],
      ...(reproducibility.note ? { note: reproducibility.note } : {}),
    },
    providerDigest,
  }
  const overall = manifestHashes.ok && corpusValidation.ok && disjointness.ok && runsValidity.ok &&
    reproducibility.ok && providerDigest.ok
  const validity = { overall, ...validityObject }

  const decision = decidePromotion({
    backend,
    runs: reportRuns,
    heldoutCounts: corpusCounts.heldout,
    gates: manifest.frozenGates,
  })
  const reasons = [...decision.reasons]
  if (!overall) reasons.push('Evaluation validity is false; these results are not acceptance evidence.')

  const report = {
    schemaVersion: REPORT_SCHEMA_VERSION,
    suite: 'MEM-QUERY-01',
    reportVersion: REPORT_VERSION,
    generatedAt,
    backend,
    evidenceClass: BACKEND_EVIDENCE_CLASS[backend],
    splitSelection: splits,
    gitRevision: gitRevision(repoRoot),
    manifest: {
      file: paths.manifestRelative,
      sha256: hashes.manifest.sha256,
      schemaVersion: manifest.schemaVersion,
    },
    hashes,
    corpus: {
      development: corpusCounts.development,
      heldout: corpusCounts.heldout,
      scenarioSplitDisjoint: disjointness.conflicts.scenarioIds.length === 0,
      fixtureIdsDisjoint: disjointness.conflicts.fixtureIds.length === 0,
      queryIdsDisjoint: disjointness.conflicts.queryIds.length === 0,
    },
    variants: variantReports(),
    profiles: reportProfiles,
    gates: manifest.frozenGates,
    validity,
    runs: reportRuns,
    providerPreparation: buildProviderPreparation({ backend, replay, warmUp }),
    legacyDiagnostic: manifest.legacyDiagnostic ?? {
      suite: 'chinese-recall-v1',
      cases: 24,
      mergedIntoScores: false,
      status: 'separate-unchanged-diagnostic',
    },
    unresolvedTradeoffs: buildUnresolvedTradeoffs({ backend, corporaCounts: corpusCounts, manifest }),
    memRecall01Requirements: [...MEM_RECALL_01_REQUIREMENTS],
    decision: overall ? decision.decision : 'hold',
    reasons,
  }

  const schemaResult = validateReport(report)
  if (!schemaResult.valid) {
    throw new Error('MEM-QUERY-01 report failed schema validation:\n- ' + schemaResult.errors.slice(0, 30).join('\n- '))
  }
  const markdown = renderMarkdown(report)
  if (write) {
    mkdirSync(outputDir, { recursive: true })
    writeFileSync(files.json, JSON.stringify(report, null, 2) + '\n')
    writeFileSync(files.markdown, markdown)
  }
  return { report, markdown, files, schemaValidation: schemaResult, reproducibility, firstPass, secondPass }
}

function helpText() {
  return [
    'Usage: node dsh-memory/eval/query-instruction-run.mjs [options]',
    '',
    'Options:',
    '  --backend=deterministic|ollama-replay|ollama-live  Evaluation backend (default deterministic)',
    '  --profiles=a,b,c                                   Qwen3 profiles (default all three)',
    '  --variants=Q0,Q1,...                               Query-instruction variants (default all)',
    '  --splits=development,heldout                       Frozen splits (default both)',
    '  --batch-size=N                                     Ollama replay batch size (default 4)',
    '  --out-dir=DIR                                      Report output directory',
    '  --manifest=PATH                                    Alternate frozen manifest path (default MEM-QUERY-01 manifest)',
    '  --report-basename=NAME                             Output report basename without extension',
    '  --no-write=true                                    Build and validate without writing reports',
    '  --help                                             Show this help',
    '',
    'Real modes only contact 127.0.0.1:11434, reject redirects and never pull models.',
  ].join('\n')
}

export async function main(argv = process.argv.slice(2)) {
  let options
  try {
    options = parseArgs(argv)
  } catch (error) {
    console.error(error.message)
    console.error(helpText())
    process.exitCode = 1
    return
  }
  if (options.help) {
    console.log(helpText())
    return
  }
  try {
    const result = await runQueryInstructionEvaluation({
      backend: options.backend,
      profiles: options.profiles,
      variantIds: options.variantIds,
      splits: options.splits,
      batchSize: options.batchSize,
      write: options.write,
      outDir: options.outDir,
      manifestPath: options.manifestPath,
      reportBasename: options.reportBasename,
    })
    console.log(summarizeForConsole(result.report, result.files))
    if (!result.report.validity.overall) {
      console.error('MEM-QUERY-01 evaluation validity is false')
      process.exitCode = 1
    }
  } catch (error) {
    console.error('MEM-QUERY-01 evaluation failed: ' + (error?.stack ?? error))
    process.exitCode = 1
  }
}

if (import.meta.main) await main()
