// Offline, copy-on-success embedding migration. The caller owns cutover.
import { DatabaseSync, backup } from 'node:sqlite'
import { chmodSync, linkSync, lstatSync, mkdtempSync, rmSync, statSync } from 'node:fs'
import { dirname, isAbsolute, join, resolve } from 'node:path'
import { embedText, fetchOllamaRevision, validateConfig, vectorRevision } from './index.js'
import { getEmbeddingProfile } from './embedding-profiles.js'

function rejectExisting(path) {
  try { lstatSync(path) } catch (error) { if (error.code==='ENOENT') return; throw error }
  throw Error('Destination already exists: ' + path)
}

function rejectDestination(path) {
  for (const suffix of ['', '-wal', '-shm', '-journal']) rejectExisting(path+suffix)
}

function integrity(db) {
  const checks = db.prepare('PRAGMA integrity_check').all()
  if (checks.length!==1 || checks[0].integrity_check!=='ok') throw Error('SQLite integrity check failed')
}

export async function migrateEmbeddings({source,destination,profile}) {
  if (typeof source!=='string' || typeof destination!=='string' ||
      !isAbsolute(source) || !isAbsolute(destination)) throw Error('Absolute source and destination paths are required')
  source = resolve(source)
  destination = resolve(destination)
  if (!statSync(source).isFile()) throw Error('Source must be an existing database file')
  rejectDestination(destination)
  const embedding = validateConfig({databasePath:destination,embedding:profile}).embedding
  if (embedding.provider!=='ollama' || embedding.baseUrl!=='http://127.0.0.1:11434/v1')
    throw Error('Migration requires the explicitly selected local Ollama endpoint')
  const providerRevision = await fetchOllamaRevision(embedding,{redirect:'error'})
  const revision = vectorRevision(embedding,providerRevision)
  const temporary = mkdtempSync(join(dirname(destination),'.memory-migrate-'))
  const staged = join(temporary,'memory.sqlite3')
  let src, db
  try {
    src = new DatabaseSync(source,{readOnly:true})
    if (![5, 6].includes(src.prepare('PRAGMA user_version').get().user_version)) throw Error('Only Memory schema v5 or v6 is supported')
    // SQLite online backup includes committed WAL frames and copies the entire
    // database, including opaque checkpoint/evidence tables and row IDs.
    await backup(src,staged)
    src.close(); src = undefined
    chmodSync(staged,0o600)
    db = new DatabaseSync(staged)
    db.exec('PRAGMA journal_mode=DELETE; PRAGMA synchronous=FULL')
    integrity(db)
    const before = db.prepare('SELECT model,revision,dimensions FROM dsh_memory_model').get()
    const count = db.prepare('SELECT COUNT(*) AS n FROM dsh_memories').get().n
    if (count && !before) throw Error('Source embedding identity is missing')
    const page = db.prepare('SELECT id,content FROM dsh_memories WHERE id>? ORDER BY id LIMIT 64')
    page.setReadBigInts(true)
    const update = db.prepare('UPDATE dsh_memories SET embedding=? WHERE id=?')
    let last = 0n, migrated = 0
    db.exec('BEGIN IMMEDIATE')
    try {
      while (true) {
        const rows = page.all(last)
        if (!rows.length) break
        if (await fetchOllamaRevision(embedding,{redirect:'error'})!==providerRevision) throw Error('Ollama model digest changed')
        for (const {id,content} of rows) {
          const values = await embedText(embedding,content,'document',{redirect:'error'})
          const bytes = Buffer.from(Float32Array.from(values).buffer)
          if (update.run(bytes,id).changes!==1) throw Error('Migration row update failed')
          last = id
          migrated++
        }
      }
      if (await fetchOllamaRevision(embedding,{redirect:'error'})!==providerRevision) throw Error('Ollama model digest changed')
      if (migrated!==count || db.prepare('SELECT COUNT(*) AS n FROM dsh_memories WHERE length(embedding)!=?').get(embedding.outputDimensions*4).n)
        throw Error('Migrated vector count or size mismatch')
      db.prepare(`INSERT INTO dsh_memory_model(singleton,model,revision,dimensions) VALUES(1,?,?,?)
        ON CONFLICT(singleton) DO UPDATE SET model=excluded.model,revision=excluded.revision,dimensions=excluded.dimensions`)
        .run(embedding.model,revision,embedding.outputDimensions)
      db.exec('COMMIT')
    } catch (error) { db.exec('ROLLBACK'); throw error }
    integrity(db)
    db.close(); db = undefined
    // Atomic no-clobber publication on the same filesystem. Never rename over
    // an existing database or publish a partially migrated copy.
    rejectDestination(destination)
    linkSync(staged,destination)
    return {source,destination,rows:migrated,from:before??null,
      to:{model:embedding.model,revision,dimensions:embedding.outputDimensions}}
  } finally {
    db?.close()
    src?.close()
    rmSync(temporary,{recursive:true,force:true})
  }
}

if (import.meta.main) {
  const args = process.argv.slice(2)
  if (args.length!==6 || args[0]!=='--source' || args[2]!=='--destination' || args[4]!=='--profile')
    throw Error('Usage: node migrate-embeddings.mjs --source /abs/source.sqlite3 --destination /abs/new.sqlite3 --profile NAME')
  console.log(JSON.stringify(await migrateEmbeddings({source:args[1],destination:args[3],profile:getEmbeddingProfile(args[5])}),null,2))
}
