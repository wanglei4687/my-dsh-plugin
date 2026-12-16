// Compact project progress. No prompts, logs, commands, paths or vector indexing.
const slug = /^[A-Za-z][A-Za-z0-9_-]{0,47}$/
const fields = ['completed','pending','blocked','passed','failed']
const label = { type:'string',pattern:slug.source }
const listLimit = 20
function isLead(session) {
  return session?.id && session.header && !session.header.parentSession &&
    session.header.origin !== 'subagent' && !(session.header.delegationDepth > 0)
}

function hasCheckpointTable(db) {
  return db.prepare("SELECT 1 FROM sqlite_schema WHERE type='table' AND name='workflow_checkpoints'").get()
}
function handoff(row) {
  if (!row || row.payload === null) return { found:false, revision:row?.revision ?? 0 }
  const state = JSON.parse(row.payload)
  return { found:true, revision:row.revision, updatedAt:row.updated_at, ...state,
    next:state.failed[0] ?? state.pending[0] ?? state.blocked[0] ?? null,
    revalidate:true }
}
export function checkpointTool(getDb, resolveProject, config) {
  return {
    name:'workflow_checkpoint',
    description:'Lead only. List up to 20 recent project checkpoints, or read, save or delete project progress by stable workflow slug. Use task IDs and test labels only. Read the revision before writing. Revalidate evidence before resuming. Never include sensitive identifiers.',
    // Object-rooted so the provider's tool-call schema accepts it; a root `oneOf`
    // without `type: "object"` is rejected by Kimi. `workflow` stays optional in
    // the schema and is enforced by `execute` for read/save/delete.
    parameters:{ type:'object',additionalProperties:false,required:['action','trigger'],
      properties:{ action:{type:'string',enum:['list','read','save','delete']},
        workflow:{ ...label, description:'Stable workflow slug. Required for read, save and delete; omit for list.' },
        revision:{type:'integer',minimum:0}, trigger:{type:'string',enum:['explicit','automatic']},
        ...Object.fromEntries(fields.map(k=>[k,{type:'array',items:label,maxItems:64,uniqueItems:true}])) } },
    output:{ schema:{type:'object'},render:(_,value)=>[{type:'text',text:JSON.stringify(value)}] },
    isConcurrencySafe:()=>false,
    async execute(args,exec) {
      const session = exec?.agent?.session
      if (!config.enabled || !isLead(session))
        throw Error('A lead session with project identity is required')
      const { action,workflow,revision,trigger } = args
      const listAction = action === 'list'
      if (!['list','read','save','delete'].includes(action) ||
          !['explicit','automatic'].includes(trigger) ||
          Object.keys(args).some(k=>![...fields,'action','workflow','trigger','revision'].includes(k)))
        throw Error('Invalid checkpoint request')
      if (listAction) {
        if (workflow !== undefined || revision !== undefined || fields.some(k=>args[k] !== undefined))
          throw Error('Invalid checkpoint request')
      } else if (typeof workflow !== 'string' || !slug.test(workflow))
        throw Error('Invalid checkpoint request')
      if (trigger === 'automatic' && (action === 'delete' || !((listAction || action === 'read') ? config.autoRecall : config.autoSave)))
        throw Error('Automatic checkpoint operation disabled')
      const project = (await resolveProject(exec))?.key
      if (!project) throw Error('Missing project identity')
      const db = getDb()
      if ((listAction || action === 'read') && !hasCheckpointTable(db))
        return listAction ? { checkpoints:[], truncated:false } : handoff(null)
      if (listAction) {
        const rows = db.prepare(`SELECT workflow,revision,updated_at,payload FROM workflow_checkpoints
          WHERE project=? AND payload IS NOT NULL ORDER BY updated_at DESC,workflow ASC LIMIT ?`)
          .all(project,listLimit+1)
        const checkpoints = rows.slice(0,listLimit).map(row => {
          const detail = checkpointDetail(row)
          return { workflow:detail.workflow, revision:detail.revision,
            counts:Object.fromEntries(fields.map(field=>[field,detail[field].length])),
            next:detail.next, updatedAt:detail.updatedAt, revalidate:true }
        })
        return { checkpoints, truncated:rows.length > listLimit }
      }
      db.exec(`CREATE TABLE IF NOT EXISTS workflow_checkpoints (
        project TEXT NOT NULL, workflow TEXT NOT NULL, revision INTEGER NOT NULL,
        updated_at INTEGER NOT NULL, payload TEXT, PRIMARY KEY(project,workflow))`)
      const read = () => db.prepare('SELECT revision,updated_at,payload FROM workflow_checkpoints WHERE project=? AND workflow=?').get(project,workflow)
      if (action === 'read') return handoff(read())
      if (!Number.isSafeInteger(revision) || revision < 0) throw Error('Expected checkpoint revision')
      let payload = null
      if (action === 'save') {
        const state = {}
        for (const key of fields) {
          const list = args[key] === undefined ? [] : args[key]
          if (!Array.isArray(list) || list.length > 64 || list.some(v=>typeof v !== 'string' || !slug.test(v)))
            throw Error('Invalid task or test labels')
          state[key] = list
        }
        for (const list of [[...state.completed,...state.pending,...state.blocked],[...state.passed,...state.failed]])
          if (new Set(list).size !== list.length) throw Error('Conflicting checkpoint labels')
        if (!(state.completed.length + state.pending.length + state.blocked.length)) throw Error('Empty checkpoint')
        payload = JSON.stringify(state)
      }
      db.exec('BEGIN IMMEDIATE')
      try {
        const current = read()
        if ((current?.revision ?? 0) !== revision || (action === 'delete' && !current?.payload))
          throw Error('Checkpoint changed or missing. Read again.')
        db.prepare('INSERT OR REPLACE INTO workflow_checkpoints(project,workflow,revision,updated_at,payload) VALUES(?,?,?,?,?)')
          .run(project,workflow,revision+1,Date.now(),payload)
        const result = handoff(read())
        db.exec('COMMIT')
        return result
      } catch (error) { db.exec('ROLLBACK'); throw error }
    }
  }
}

function checkpointDetail(row) {
  const state = JSON.parse(row.payload)
  const detail = { workflow:row.workflow, revision:row.revision, updatedAt:row.updated_at }
  if (!slug.test(row.workflow) || !Number.isSafeInteger(detail.revision) || detail.revision < 1 ||
      !Number.isSafeInteger(detail.updatedAt) || detail.updatedAt < 0) throw Error('Invalid stored checkpoint')
  for (const field of fields) {
    const labels = state?.[field]
    if (!Array.isArray(labels) || labels.length > 64 || labels.some(v => typeof v !== 'string' || !slug.test(v)))
      throw Error('Invalid stored checkpoint labels')
    detail[field] = labels
  }
  return { ...detail, next:detail.failed[0] ?? detail.pending[0] ?? detail.blocked[0] ?? null, revalidate:true }
}

export function registerCheckpointStatus(ctx, openReadOnly, resolveProject, config) {
  ctx.inject(['webServer','sessions'], sub => {
    const register = () => sub.webServer?.register({
      kind:'exact', path:'/memory-status/checkpoints', auth:'required',
      async handler(req, res, peer) {
        const send = (status, body = {}) => {
          res.writeHead(status, { 'content-type':'application/json', 'cache-control':'private, no-store' })
          res.end(JSON.stringify(body))
        }
        if (peer?.principal?.kind !== 'owner') return send(403)
        if (req.method !== 'GET') return send(405)
        try {
          const query = new URL(req.url,'http://localhost').searchParams
          const ids = query.getAll('sessionId'), workflows = query.getAll('workflow')
          if (ids.length !== 1 || !ids[0].trim() || workflows.length > 1 ||
              (workflows.length && !slug.test(workflows[0])) ||
              [...query.keys()].some(key => key !== 'sessionId' && key !== 'workflow')) return send(400)
          const [sessionId] = ids, [workflow] = workflows
          const unavailable = reason => send(200, { sessionId, available:false, reason })
          if (!config.enabled) return unavailable('disabled')
          const session = sub.sessions?.get(sessionId)
          if (!isLead(session) || session.id !== sessionId) return unavailable('session-unavailable')
          const { cwd, version } = session.header
          if (!Number.isSafeInteger(version) || version < 0) return unavailable('session-unavailable')
          const project = await resolveProject({ agent:{ session } })
          if (sub.sessions.get(sessionId) !== session || session.id !== sessionId || !isLead(session) ||
              session.header.version !== version || session.header.cwd !== cwd) return unavailable('session-unavailable')
          if (!project?.key) return unavailable('project-unavailable')
          const scope = { sessionId, version, available:true }
          const db = openReadOnly()
          try {
            if (!db || !hasCheckpointTable(db)) return send(200, workflow
              ? { ...scope, checkpoint:null } : { ...scope, checkpoints:[], truncated:false })
            if (workflow) {
              const row = db.prepare(`SELECT workflow,revision,updated_at,payload FROM workflow_checkpoints
                WHERE project=? AND workflow=? AND payload IS NOT NULL`).get(project.key,workflow)
              return send(200, { ...scope, checkpoint:row ? checkpointDetail(row) : null })
            }
            const rows = db.prepare(`SELECT workflow,revision,updated_at,payload FROM workflow_checkpoints
              WHERE project=? AND payload IS NOT NULL ORDER BY updated_at DESC,workflow ASC LIMIT ?`)
              .all(project.key,listLimit+1)
            const checkpoints = rows.slice(0,listLimit).map(row => {
              const detail = checkpointDetail(row)
              return { workflow:detail.workflow, revision:detail.revision, updatedAt:detail.updatedAt,
                counts:Object.fromEntries(fields.map(field=>[field,detail[field].length])), revalidate:true }
            })
            return send(200, { ...scope, checkpoints, truncated:rows.length > listLimit })
          } finally { db?.close() }
        } catch { return send(500) }
      },
    })
    if (typeof sub.effect === 'function') sub.effect(register,'memory: checkpoint status')
    else register()
  })
}
