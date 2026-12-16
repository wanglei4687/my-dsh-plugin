#!/usr/bin/env node
// Read-only, owner-run diagnostic for /dsh-usage-advisor.
//
// Opens the live Observability workflow-trace store in READONLY mode and prints
// ONLY aggregate counts for the trailing window. It never emits session IDs,
// trace IDs, model names, prompts, memory text, paths or any record content.
// Run it yourself and paste the JSON back to the agent (or save with --out).
//
//   node scripts/usage-aggregate.mjs                    # trailing 30 days
//   node scripts/usage-aggregate.mjs --days 30 --out /tmp/usage.json
//
// The live DB stays in the owner's process; raw rows never leave it.

import { DatabaseSync } from 'node:sqlite'
import { homedir } from 'node:os'
import { join, isAbsolute, resolve } from 'node:path'
import { writeFileSync } from 'node:fs'

const argv = process.argv.slice(2)
function opt(name, fallback) {
  const i = argv.indexOf('--' + name)
  return i >= 0 && argv[i + 1] !== undefined ? argv[i + 1] : fallback
}

const days = Number(opt('days', '30'))
const dbPath = opt('db', join(homedir(), '.dsh', 'dsh-observability', 'observability.sqlite3'))
const outPath = opt('out', null)
const profile = opt('profile', 'desktop')

if (!Number.isSafeInteger(days) || days < 1 || days > 3650) {
  console.error('usage: --days must be an integer in [1, 3650]')
  process.exit(2)
}
const to = Date.now()
const from = to - days * 86400000

const db = new DatabaseSync(dbPath, { readonly: true })

// Shared filter over the trace_events table.
const WHERE = `profile=? AND occurred_ms>=? AND occurred_ms<? AND schema_version IN (1,2)`
const rows = (sql) => db.prepare(sql).all(profile, from, to)

const out = {
  window: {
    days,
    from,
    to,
    fromLocal: new Date(from).toLocaleString('en-US', { timeZone: 'Asia/Shanghai' }),
    toLocal: new Date(to).toLocaleString('en-US', { timeZone: 'Asia/Shanghai' }),
  },
  profile,
}

// Coverage: total events, distinct sessions and traces inside the window.
out.coverage = db
  .prepare(
    `SELECT count(*) AS events,
            count(DISTINCT json_extract(payload_json,'$.sessionId')) AS sessions,
            count(DISTINCT trace_id) AS traces,
            min(occurred_ms) AS first_ms,
            max(occurred_ms) AS last_ms
     FROM trace_events WHERE ${WHERE}`,
  )
  .get(profile, from, to)

// Memory: recall quality and save outcomes.
out.memory = rows(
  `SELECT json_extract(payload_json,'$.attributes.operation') AS operation,
          json_extract(payload_json,'$.attributes.outcome') AS outcome,
          json_extract(payload_json,'$.attributes.mode') AS mode,
          json_extract(payload_json,'$.attributes.scope') AS scope,
          json_extract(payload_json,'$.attributes.fallback') AS fallback,
          count(*) AS n
   FROM trace_events WHERE ${WHERE} AND kind='memory.completed'
   GROUP BY 1,2,3,4,5 ORDER BY n DESC`,
).map((r) => ({ ...r, operation: r.operation ?? 'unknown', outcome: r.outcome ?? 'unknown' }))

// Routing: decision signals and failure reason codes.
out.routing = rows(
  `SELECT CASE
            WHEN json_extract(payload_json,'$.attributes.reasonCode')='no-eligible-route' THEN 'no-eligible-route'
            WHEN length(coalesce(json_extract(payload_json,'$.attributes.recommendedModel'),''))>0 THEN 'recommended'
            ELSE 'unknown'
          END AS signal,
          json_extract(payload_json,'$.attributes.mode') AS mode,
          json_extract(payload_json,'$.attributes.reasonCode') AS reasonCode,
          count(*) AS n
   FROM trace_events WHERE ${WHERE} AND kind='routing.decided'
   GROUP BY 1,2,3 ORDER BY n DESC`,
)

// Context: token estimates.
out.context = db
  .prepare(
    `SELECT count(*) AS selections,
            avg(CASE WHEN json_type(payload_json,'$.attributes.tokenCount')='integer'
                     THEN json_extract(payload_json,'$.attributes.tokenCount') END) AS meanTokens,
            count(CASE WHEN json_type(payload_json,'$.attributes.tokenCount')='integer' THEN 1 END) AS measured
     FROM trace_events WHERE ${WHERE} AND kind='context.selected'`,
  )
  .get(profile, from, to)

// Model: completion outcomes and failure codes.
out.model = rows(
  `SELECT json_extract(payload_json,'$.attributes.outcome') AS outcome,
          json_extract(payload_json,'$.attributes.failureCode') AS failureCode,
          count(*) AS n
   FROM trace_events WHERE ${WHERE} AND kind='model.completed'
   GROUP BY 1,2 ORDER BY n DESC`,
)

// Trace coverage: capture gaps and drops.
out.traceCoverage = rows(
  `SELECT json_extract(payload_json,'$.attributes.state') AS state,
          json_extract(payload_json,'$.attributes.reasonCode') AS reasonCode,
          count(*) AS n
   FROM trace_events WHERE ${WHERE} AND kind='trace.coverage'
   GROUP BY 1,2 ORDER BY n DESC`,
)

db.close()

const json = JSON.stringify(out, null, 2)
if (outPath) writeFileSync(isAbsolute(outPath) ? outPath : resolve(outPath), json + '\n')
console.log(json)
