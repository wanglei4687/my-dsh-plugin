import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, readdirSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { openStore } from '../storage-sqlite.js'
import { migrateEmbeddings } from '../migrate-embeddings.mjs'
import { embeddingProfiles } from '../embedding-profiles.js'

function fixture(t) {
  const root = mkdtempSync(join(tmpdir(),'memory-migrate-test-'))
  t.after(()=>rmSync(root,{recursive:true,force:true}))
  const source = join(root,'source.sqlite3'), destination = join(root,'copy.sqlite3')
  const store = openStore(source)
  t.after(()=>store.db.close())
  store.bindModel('old','revision-1',2)
  const original = Buffer.from(new Float32Array([1,0]).buffer)
  const insert = store.db.prepare(`INSERT INTO dsh_memories(id,project_key,content,tags,embedding,words,tag_words,session_id,
    created_at,updated_at,expires_at,archived_at,source_type,source_message_id,supersedes_id,lineage_id,kind,record_key,record_value,pinned)
    VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`)
  insert.run(41,null,'工程约定','["tag"]',original,'工程 约定','tag','s','2020-01-01','2020-02-01',null,null,'message','m',null,41,'directive','rule','"v"',1)
  insert.run(42,'project','historical content','[]',original,'historical content','','s','2020-01-01','2020-02-01','2021-01-01','2020-03-01',null,null,41,41,null,null,null,0)
  store.db.exec(`INSERT INTO dsh_memory_projects VALUES('project','/fixture');
    INSERT INTO dsh_memory_occurrences(memory_id,source_kind,source_id,session_id) VALUES(41,'message','m','s');
    INSERT INTO dsh_memory_evidence VALUES(42,41,'supports');
    INSERT INTO dsh_memory_intervals(memory_id,from_ts,to_ts) VALUES(41,'2020-01-01','2022-01-01');
    INSERT INTO dsh_memory_entities VALUES(41,'service:a');
    CREATE TABLE workflow_checkpoints(payload TEXT);
    INSERT INTO workflow_checkpoints VALUES('checkpoint');`)
  const profile = {...embeddingProfiles['qwen3-256'],model:'fixture:latest',dimensions:3,outputDimensions:2,normalize:true,documentPrefix:'doc: '}
  return {root,source,destination,store,profile,original}
}

test('migration snapshots WAL, preserves every non-vector field and publishes normalized vectors without overwriting', async t => {
  const {root,source,destination,store,profile,original} = fixture(t)
  const calls = []
  t.mock.method(globalThis,'fetch',async(url,init)=>{
    if (String(url).endsWith('/api/tags')) return Response.json({models:[{name:profile.model,digest:'digest'}]})
    calls.push(JSON.parse(init.body).input)
    return Response.json({data:[{embedding:[3,4,12]}]})
  })
  const result = await migrateEmbeddings({source,destination,profile})
  assert.equal(result.rows,2)
  assert.deepEqual(calls,['doc: 工程约定','doc: historical content'])
  const copied = new DatabaseSync(destination,{readOnly:true})
  try {
    for (const table of ['dsh_memory_projects','dsh_memory_occurrences','dsh_memory_evidence','dsh_memory_intervals','dsh_memory_entities','workflow_checkpoints','memory_fts','sqlite_sequence']) {
      assert.deepEqual(copied.prepare('SELECT * FROM '+table).all(),store.db.prepare('SELECT * FROM '+table).all(),table)
    }
    const omit = ({embedding,...row})=>row
    assert.deepEqual(copied.prepare('SELECT * FROM dsh_memories ORDER BY id').all().map(omit),
      store.db.prepare('SELECT * FROM dsh_memories ORDER BY id').all().map(omit))
    for (const {embedding} of copied.prepare('SELECT embedding FROM dsh_memories').all()) {
      const vector = new Float32Array(Uint8Array.from(embedding).buffer)
      assert.ok(Math.abs(vector[0]-.6)<1e-6 && Math.abs(vector[1]-.8)<1e-6)
    }
    assert.equal(copied.prepare('SELECT revision FROM dsh_memory_model').get().revision,result.to.revision)
    assert.equal(store.db.prepare('SELECT model FROM dsh_memory_model').get().model,'old')
    assert.deepEqual(Buffer.from(store.db.prepare('SELECT embedding FROM dsh_memories WHERE id=41').get().embedding),original)
  } finally { copied.close() }
  await assert.rejects(migrateEmbeddings({source,destination,profile}),/already exists/)
  assert.ok(!readdirSync(root).some(n=>n.startsWith('.memory-migrate-')))
})

test('failure and digest drift discard the staged copy and preserve the original', async t => {
  const {root,source,destination,store,profile} = fixture(t)
  let count=0, tags=0, drift=false
  t.mock.method(globalThis,'fetch',async(url)=>{
    if (String(url).endsWith('/api/tags')) return Response.json({models:[{name:profile.model,digest:drift && ++tags>=3?'changed':'digest'}]})
    if (!drift && ++count===2) return new Response(null,{status:503})
    return Response.json({data:[{embedding:[1,2,3]}]})
  })
  await assert.rejects(migrateEmbeddings({source,destination,profile}),/503/)
  assert.ok(!readdirSync(root).includes('copy.sqlite3'))
  drift=true
  await assert.rejects(migrateEmbeddings({source,destination,profile}),/digest changed/)
  assert.ok(!readdirSync(root).some(n=>n==='copy.sqlite3'||n.startsWith('.memory-migrate-')))
  assert.equal(store.db.prepare('SELECT COUNT(*) AS n FROM dsh_memories').get().n,2)
  assert.equal(store.db.prepare('SELECT model FROM dsh_memory_model').get().model,'old')
  await assert.rejects(migrateEmbeddings({source,destination,profile:{...profile,baseUrl:'https://example.invalid/v1'}}),/local Ollama/)
  writeFileSync(destination+'-wal','stale')
  await assert.rejects(migrateEmbeddings({source,destination,profile}),/already exists/)
})
