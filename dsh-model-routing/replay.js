// Re-evaluate recorded, eligible candidate snapshots offline. This process never
// loads the host or opens a database for writing.
import { DatabaseSync } from 'node:sqlite'
import { rank, selectV2 } from './intelligent-routing.js'

const [file, variant = 'recorded'] = process.argv.slice(2)
if (!file || !['recorded','learn','static'].includes(variant)) {
  console.error('Usage: node replay.js DATABASE [recorded|learn|static]')
  process.exit(2)
}
const db = new DatabaseSync(file, { readOnly: true })
try {
  const rows = db.prepare("SELECT event_id,payload FROM routing_events WHERE kind='delegation-recommendation' ORDER BY seq")
  for (const row of rows.iterate()) {
    const event = JSON.parse(row.payload)
    const r = event.replay
    if (!r || event.v2?.error) continue
    const settings = { ...r.settings }
    if (variant !== 'recorded') settings.learning = variant === 'learn'
    // schemaVersion 2 records carry the full binding input and use the pure V2
    // selector (priority/ranked/eligible/none); legacy records without a
    // schemaVersion keep the original single-pin rank path.
    const next = r.schemaVersion === 2
      ? selectV2(r.candidates, r.request, r.profile, r.facts, settings, r.now)
      : rank(r.candidates, r.request, r.profile, r.facts, settings, r.now)
    console.log(JSON.stringify({ id: row.event_id, task: r.profile.task, recorded: event.v2.route,
      replayed: next.route, baseline: event.v2.baseline, changed: JSON.stringify(event.v2.route) !== JSON.stringify(next.route) }))
  }
} finally {
  db.close()
}
