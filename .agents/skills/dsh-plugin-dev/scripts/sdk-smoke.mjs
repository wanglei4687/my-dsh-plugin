// Exercise checkout plugins with the packaged Desktop validators and synthetic host services.
import assert from 'node:assert/strict'
import { EventEmitter } from 'node:events'
import { mkdtempSync, rmSync, readFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { pathToFileURL } from 'node:url'

const sdk = join(process.argv[2], 'Contents/Resources/app.asar/dsh/node_modules/@deepseek-ai/dsh-tools')
const { assertSupportedJsonSchema, validateJsonSchemaValue } = await import(pathToFileURL(join(sdk,'lib/index.js')))
console.log('dsh-tools',JSON.parse(readFileSync(join(sdk,'package.json'),'utf8')).version)
const dir = mkdtempSync(join(tmpdir(),'dsh-sdk-'))
const tools = new Map(), routes = new Map(), disposers = [], services = new Map()
const hostEvents = new EventEmitter()
const agentEvents = new EventEmitter()
function listen(bus, name, listener) {
  bus.on(name, listener)
  return () => bus.off(name, listener)
}
const ctx = {
  baseUrl:'', sessions:new Map(), on(name,fn){return listen(hostEvents,name,fn)}, systemPrompt:{section(){},context(){}},
  sessionProjections:{onEventChanged(){return ()=>{}}},
  get(key){return services.get(key)},
  provide(key,value){services.set(key,value);return ()=>services.delete(key)},
  inject(keys,fn){if (keys.every(k=>k in ctx)) fn(ctx)},
  effect(fn){const off=fn();if(typeof off==='function') disposers.push(off)},
  tools:{register(tool){
    assert.ok(!tools.has(tool.name), 'Duplicate tool '+tool.name)
    try { assertSupportedJsonSchema(tool.output.schema) }
    catch (err) {throw Error(tool.name+' output: '+err.message,{cause:err})}
    tools.set(tool.name,tool)
    return ()=>tools.delete(tool.name)
  }},
  webServer:{getOrigin:()=>'',register(route){
    assert.ok(!routes.has(route.path),'Duplicate route '+route.path)
    routes.set(route.path,route)
    return ()=>routes.delete(route.path)
  }}
}
async function probe(path) {
  const endpoint=routes.get(path.split('?')[0])
  assert.equal(endpoint?.auth,'required',path+' missing or unprotected')
  let owner
  for (const kind of ['owner','guest']) {
    let status, body
    await endpoint.handler(new Request('http://localhost'+path),{
      writeHead(code){status=code},end(value){body=value}
    },{principal:{kind}})
    assert.equal(status,kind==='owner'?200:403,path+' '+kind)
    const value = JSON.parse(body)
    assert.ok(value)
    if (kind === 'owner') owner = value
  }
  console.log('PASS',path,'owner 200, guest 403')
  return owner
}
const exec={agent:{ctx:{on(name,fn){return listen(agentEvents,name,fn)}},session:{id:'synthetic',header:{cwd:dir}}}}
async function call(name,args) {
  const tool=tools.get(name)
  const result=await tool.execute({trigger:'explicit',...args},exec)
  assert.deepEqual(validateJsonSchemaValue(tool.output.schema,result),[],name+' returned invalid output')
  return result
}
try {
  process.env.HOME=dir
  process.env.DSH_HOME=join(dir,'.dsh')
  globalThis.fetch=async url=>{
    assert.equal(String(url),'https://synthetic.invalid/v1/embeddings')
    return Response.json({data:[{embedding:[1,1]}]})
  }
  for (const name of ['memory','model-routing','observability','context','model-provider']) {
    const plugin=await import('../../../../dsh-'+name+'/index.js')
    const databasePath=join(dir,name+'.sqlite3')
    plugin.apply(ctx,{databasePath,logFile:join(dir,'audit.jsonl'),routes:[{provider:'synthetic',model:'fixture',local:true,tier:'mid',contextWindow:32000}],
      embedding:{provider:'openai-compatible',baseUrl:'https://synthetic.invalid/v1',model:'test',revision:'1',dimensions:2}})
  }
  for (const name of ['memory_save','memory_search','memory_delete','memory_update','memory_archive','memory_restore',
    'workflow_checkpoint','deepseek_list_models','deepseek_check_balance','kimi_admin_check_balance','kimi_admin_get_usage','openrouter_list_models','select_subagent_model','workflow_status','context_status']) assert.ok(tools.has(name),'Missing '+name)
  console.log('PASS',tools.size,'output schemas and',routes.size,'registered routes')
  ctx.sessions.set('synthetic',exec.agent.session)
  exec.agent.session.header.version=1
  for (const path of ['/memory-status/session?sessionId=synthetic','/memory-status/snapshot',
    '/memory-status/checkpoints?sessionId=synthetic','/model-routing/state','/observability/status',
    '/context-status/session?sessionId=synthetic']) await probe(path)
  const {id}=await call('memory_save',{content:'synthetic note',scope:'project'})
  await call('memory_search',{query:'synthetic',mode:'keyword'})
  await call('memory_update',{id,content:'synthetic correction'})
  console.log('PASS synthetic save, search and update outputs')

  const checkpoint = await call('workflow_checkpoint',{
    action:'save',workflow:'AccCore',revision:0,pending:['ApiReview'],
  })
  assert.equal(checkpoint.revision,1)
  assert.deepEqual(await call('workflow_checkpoint',{action:'read',workflow:'AccCore'}),checkpoint)
  const detail = await probe('/memory-status/checkpoints?sessionId=synthetic&workflow=AccCore')
  assert.equal(detail.available,true)
  assert.equal(detail.checkpoint.revision,1)
  assert.equal(detail.checkpoint.next,'ApiReview')

  hostEvents.emit('agent/created',{agent:exec.agent})
  agentEvents.emit('agent/inbox/claimed',{agent:exec.agent,message:{id:'fixture-user-pin',source:{kind:'user'}}})
  const pin = await call('memory_save',{
    content:'Use synthetic examples',scope:'global',
    record:{kind:'directive',key:'docs.examples',value:'synthetic',pinned:true},
  })
  const rules = await call('memory_search',{intent:'rules',key:'docs.examples',scope:'global'})
  assert.deepEqual(rules.rules.map(rule=>[rule.id,rule.pinned]),[[pin.id,true]])
  console.log('PASS synthetic pinned rule and checkpoint round trip')
} finally {
  try {for (const dispose of disposers.reverse()) await dispose()}
  finally {rmSync(dir,{recursive:true,force:true})}
}
