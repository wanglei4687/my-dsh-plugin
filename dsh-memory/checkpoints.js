// Compact project progress. No prompts, logs, commands, paths or vector indexing.
const slug = /^[A-Za-z][A-Za-z0-9_-]{0,47}$/
const fields = ['completed','pending','blocked','passed','failed']
const label = { type:'string',pattern:slug.source }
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
    description:'Lead only. Read, save or delete project progress by stable workflow slug. Use task IDs and test labels only. Read the revision before writing. Revalidate evidence before resuming. Never include sensitive identifiers.',
    parameters:{ type:'object',additionalProperties:false,required:['action','workflow','trigger'],
      properties:{ action:{type:'string',enum:['read','save','delete']},workflow:label,
        revision:{type:'integer',minimum:0}, trigger:{type:'string',enum:['explicit','automatic']},
        ...Object.fromEntries(fields.map(k=>[k,{type:'array',items:label,maxItems:64,uniqueItems:true}])) } },
    output:{ schema:{type:'object'},render:(_,value)=>[{type:'text',text:JSON.stringify(value)}] },
    isConcurrencySafe:()=>false,
    async execute(args,exec) {
      const session = exec?.agent?.session
      if (!config.enabled || !session?.id || !session.header || session.header.parentSession ||
          session.header.origin === 'subagent' || session.header.delegationDepth > 0)
        throw Error('A lead session with project identity is required')
      const { action,workflow,revision,trigger } = args
      if (typeof workflow !== 'string' || !slug.test(workflow) || !['read','save','delete'].includes(action) ||
          !['explicit','automatic'].includes(trigger) || Object.keys(args).some(k=>![...fields,'action','workflow','trigger','revision'].includes(k)))
        throw Error('Invalid checkpoint request')
      if (trigger === 'automatic' && (action === 'delete' || !(action === 'read' ? config.autoRecall : config.autoSave)))
        throw Error('Automatic checkpoint operation disabled')
      const project = (await resolveProject(exec))?.key
      if (!project) throw Error('Missing project identity')
      const db = getDb()
      if (action === 'read' && !db.prepare("SELECT 1 FROM sqlite_schema WHERE type='table' AND name='workflow_checkpoints'").get())
        return handoff(null)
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
