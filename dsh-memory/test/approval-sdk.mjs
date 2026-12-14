// Use the installed Desktop question validator with synthetic agents and answers.
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { pathToFileURL } from 'node:url'
import assert from 'node:assert/strict'
import { apply } from '../index.js'
import { apply as applyContext } from '../../dsh-context/index.js'

const sdk = name => import(pathToFileURL(join(process.env.DSH_APP || '/Applications/DeepSeek Harness.app',
  'Contents/Resources/app.asar/dsh/node_modules/@deepseek-ai', name, 'lib/index.js')))
const { getDshRuntimeVersion } = await sdk('dsh-app-boot')
const { Context } = await sdk('cordis')
const { TokenMeter } = await sdk('dsh-token-meter')
const { UserQuestionService } = await sdk('dsh-user-questions')
const { validateJsonSchemaValue } = await sdk('dsh-tools')
const ctx = new Context()
const dir = await mkdtemp(join(tmpdir(),'memory-review-sdk-'))
const agent={id:'lead',ctx,session:{id:'test',header:{cwd:dir,version:4}}}
const tools={}
const previous=globalThis.fetch
let embeds=0, choice='Discard', prompts=0
try {
  let allowance=400
  let pressure={inspect:()=>({band:'normal'}),recallBudget:()=>allowance}
  ctx.provide('context',{inspect:s=>pressure.inspect(s),recallBudget:s=>pressure.recallBudget(s),
    recallWindow:s=>pressure.recallWindow?.(s)})
  ctx.provide('tokenMeter',{estimateMessage:message=>TokenMeter.prototype.estimateMessage(message)})
  ctx.provide('agents',new Map([[agent.id,agent]]))
  ctx.provide('tools',{register(tool){tools[tool.name]=tool;return ()=>{delete tools[tool.name]}}})
  ctx.provide('systemPrompt',{section(){return ()=>{}},context(){return ()=>{}}})
  new UserQuestionService(ctx)
  ctx.on('user-questions/request',async request=>{
    prompts++
    const [question]=request.questions
    assert.equal(question.intent.kind,'approval')
    assert.ok(question.intent.display.question.zh)
    assert.equal(request.wait,undefined)
    assert.doesNotMatch(question.detail,/hidden/)
    return {answers:[{id:question.id,selected:[choice]}]}
  },{global:true})
  globalThis.fetch=async()=>{embeds++;return Response.json({data:[{embedding:[1,1]}]})}
  await ctx.plugin({name:'memory',apply},{suggestSave:true,adaptiveRecall:true,databasePath:join(dir,'memory.sqlite3'),
    embedding:{provider:'openai-compatible',model:'test',dimensions:2,revision:'1',baseUrl:'https://example.invalid/v1',apiKey:'hidden'}})
  const save=()=>tools.memory_save.execute({trigger:'automatic',content:'test candidate',scope:'project'},
    {agent,signal:new AbortController().signal})
  const denied=await save()
  assert.deepEqual(denied,{status:'declined'})
  assert.deepEqual(validateJsonSchemaValue(tools.memory_save.output.schema,denied),[])
  assert.equal(embeds,0)
  choice='Save once'
  const saved=await save()
  assert.equal(saved.action,'created')
  assert.deepEqual(validateJsonSchemaValue(tools.memory_save.output.schema,saved),[])
  assert.equal((await save()).action,'reused')
  assert.equal(embeds,1)
  assert.equal(prompts,2)
  const search=()=>tools.memory_search.execute({trigger:'automatic',query:'candidate',mode:'keyword'},{agent})
  const found=await search()
  assert.equal(found.returnedCount,1)
  assert.deepEqual(validateJsonSchemaValue(tools.memory_search.output.schema,found),[])
  const content=tools.memory_search.output.render({},found)
  assert.equal(found.estimatedReturnedTokens,TokenMeter.prototype.estimateMessage({role:'tool',content}))
  allowance=found.estimatedReturnedTokens-1
  const trimmed=await search()
  assert.equal(trimmed.returnedCount,0)
  assert.equal(trimmed.truncated,true)
  assert.equal(embeds,1)
  const route={provider:'local',model:'fixture'}
  agent.session.requestHeader=()=>({config:route})
  let preStep
  const inputBudget=found.estimatedReturnedTokens*20
  applyContext({
    tools:{register(){}},on(name,fn){if(name==='agent/pre-step') preStep=fn},
    effect:fn=>fn(),provide(name,value){if(name==='context') pressure=value},
    tokenMeter:{measure:()=>({totalTokens:1})},
    llm:{resolveModelInfo:()=>({context:{contextWindow:4096+inputBudget}})}
  })
  const admit=()=>preStep({agent,turn:1,modelSelection:route,signal:new AbortController().signal},
    async()=>({kind:'enter',messages:[]}))
  await admit()
  const pair=await Promise.all([search(),search()])
  assert.deepEqual(pair.map(r=>r.returnedCount).sort(),[0,1])
  assert.equal(pressure.recallBudget(agent.session),0)
  await admit()
  assert.equal((await search()).returnedCount,1)
  const explicit=(name,args)=>tools['memory_'+name].execute({...args,trigger:'explicit'},{agent})
  const keyed=value=>explicit('save',{content:'build '+value,scope:'project',record:{kind:'fact',key:'build.tool',value}})
  const a=await keyed('old')
  await explicit('archive',{id:a.id})
  const b=await keyed('current')
  const conflict=await explicit('restore',{id:a.id,rollback:true})
  assert.deepEqual(validateJsonSchemaValue(tools.memory_restore.output.schema,conflict),[])
  assert.equal(conflict.conflict.reason,'key_in_use')
  assert.equal(conflict.conflict.current[0].id,b.id)
  assert.doesNotMatch(tools.memory_restore.output.render({},conflict)[0].text,/retry with rollback/)
  console.log('PASS DSH', getDshRuntimeVersion(), 'metered parallel recall, step reset and independent key conflict')
  console.log('PASS DSH', getDshRuntimeVersion(), 'approval contract, simulated decline, accept and duplicate reuse')
} finally {
  globalThis.fetch=previous
  try {await ctx.fiber.dispose()} finally {await rm(dir,{recursive:true,force:true})}
}
