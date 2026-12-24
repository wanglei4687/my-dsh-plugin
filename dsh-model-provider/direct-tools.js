import { defineTool, ToolArgsError } from '@deepseek-ai/dsh-tools'
import { providerGet } from './provider-service.js'
import { REQUEST_TIMEOUT_MS } from './provider-transport.js'
import { createCredentialResolver } from './provider-host.js'

const deepseek = { provider:'DeepSeek', credential:'DEEPSEEK_API_KEY' }
const kimi = { provider:'Kimi Admin', credential:'MOONSHOT_ADMIN_KEY' }
const string = { type:'string' }
const integer = { type:'integer' }
const boolean = { type:'boolean' }
const array = items => ({ type:'array', items })
const object = (properties, required = Object.keys(properties)) =>
  ({ type:'object', properties:Object.fromEntries(Object.entries(properties).map(([key,value])=>
    [key,required.includes(key) ? {...value,required:true} : value])), additionalProperties:false })

function readTool(name, description, parameters, schema, execute) {
  return defineTool({ name, description, parameters, execute, timeoutMs:REQUEST_TIMEOUT_MS,
    isConcurrencySafe:()=>true,
    output:{ schema, render:(_args,value)=>[{ type:'text', text:JSON.stringify(value,null,2) }] },
  })
}

const deepseekModel = object({
  id:string, owned_by:string, name:string, context_window:integer, max_output_tokens:integer,
  input_modalities:array(string), output_modalities:array(string),
  effort:object({ supported_levels:array(string), default_level:string },['supported_levels']),
  api_capabilities:object({
    anthropic_messages:object({ system_prompt_update:string, tool_update:string },[]),
  },[]),
},['id'])

function modelDetails(row) {
  const result = { id:row.id }
  for (const key of ['owned_by','name']) if (typeof row[key] === 'string') result[key] = row[key]
  for (const key of ['context_window','max_output_tokens']) {
    if (Number.isSafeInteger(row[key]) && row[key]>0) result[key] = row[key]
  }
  for (const key of ['input_modalities','output_modalities']) {
    if (Array.isArray(row[key])) result[key] = row[key].filter(v=>typeof v==='string')
  }
  if (Array.isArray(row.effort?.supported_levels)) {
    const levels = row.effort.supported_levels.filter(v=>typeof v==='string')
    result.effort = { supported_levels:levels }
    if (levels.includes(row.effort.default_level)) result.effort.default_level = row.effort.default_level
  }
  const anthropic = row.api_capabilities?.anthropic_messages
  if (anthropic && typeof anthropic === 'object') {
    const supported = {}
    for (const key of ['system_prompt_update','tool_update']) {
      if (typeof anthropic[key] === 'string') supported[key] = anthropic[key]
    }
    if (Object.keys(supported).length) result.api_capabilities = { anthropic_messages:supported }
  }
  return result
}

function deepseekTools(deps, cap) {
  const get = (exec,path) => providerGet(exec,{...deepseek,url:'https://api.deepseek.com'+path}, undefined, deps)
  return [
    readTool('deepseek_list_models','List official DeepSeek models and their published capabilities.',
      {query:{type:'string',description:'Optional substring of model ID or display name.'}},
      object({ count:integer,truncated:boolean,models:array(deepseekModel) }),
      async ({query},exec)=>{
        const body = await get(exec,'/models')
        if (!Array.isArray(body.data)) throw Error('DeepSeek response is missing model rows.')
        const needle = query?.trim().toLowerCase() ?? ''
        const matches = body.data.filter(row => typeof row?.id === 'string' && row.id &&
          (row.id.toLowerCase().includes(needle) || (typeof row.name === 'string' && row.name.toLowerCase().includes(needle))))
        const models = matches.slice(0,cap).map(modelDetails)
        return { count:models.length,truncated:matches.length>cap,models }
      }),
    readTool('deepseek_check_balance','Read the official DeepSeek account balance by currency.',{},
      object({ is_available:boolean,balance_infos:array(object({
        currency:string,total_balance:string,granted_balance:string,topped_up_balance:string,
      })) }),
      async (_args,exec)=>{
        const body = await get(exec,'/user/balance')
        const fields = ['currency','total_balance','granted_balance','topped_up_balance']
        if (typeof body.is_available !== 'boolean' || !Array.isArray(body.balance_infos) ||
            !body.balance_infos.every(row=>fields.every(key=>typeof row?.[key]==='string')))
          throw Error('DeepSeek returned an invalid balance response.')
        return { is_available:body.is_available,
          balance_infos:body.balance_infos.map(row=>Object.fromEntries(fields.map(key=>[key,row[key]]))) }
      }),
  ]
}

const day = 86_400_000
const pageParams = {
  start:{type:'integer',required:true,description:'Inclusive start, Unix epoch milliseconds.'},
  end:{type:'integer',required:true,description:'Exclusive end, Unix epoch milliseconds.'},
  limit:{type:'integer',description:'Rows per page (1–100, default 50).'},
  cursor:{type:'string',description:'Next cursor from the previous page. Repeat the same filters.'},
}
const nextCursor = { oneOf:[string,{type:'null'}] }

function kimiPage(args,maxWindow) {
  const {start,end,limit=50,cursor} = args
  if (!Number.isSafeInteger(start) || !Number.isSafeInteger(end) || start < 0 ||
      end <= start || end-start > maxWindow)
    throw new ToolArgsError(['Use an increasing range of epoch milliseconds within the endpoint window.'])
  if (!Number.isSafeInteger(limit) || limit<1 || limit>100)
    throw new ToolArgsError(['limit must be an integer from 1 to 100.'])
  if (cursor !== undefined && (typeof cursor !== 'string' || !cursor || cursor.length>4096))
    throw new ToolArgsError(['Invalid pagination cursor.'])
  return {start,end,limit,cursor}
}

function projectFields(row, fields, schema) {
  const value = {}
  for (const key of Object.keys(fields)) {
    const item = row?.[key], {type} = fields[key]
    const valid = type === 'integer' ? Number.isSafeInteger(item) : typeof item === type
    if (valid) value[key] = item
    else if (schema.properties[key].required) throw Error('Kimi Admin returned an invalid resource payload.')
  }
  return value
}

function kimiTools(deps) {
  const get = (exec,path,scope,query) => providerGet(exec,{
    ...kimi, url:'https://api.moonshot.ai/v1/admin/organizations'+path, scope,
  },query, deps)
  function resource(name,description,path,scope,fields,required) {
    const schema = object(fields,required)
    return readTool(name,description,{},schema,async (_args,exec)=>
      projectFields(await get(exec,path,scope),fields,schema))
  }
  function page(name,description,path,params,fields,required,queryFor,currency) {
    const rowSchema = object(fields,required)
    return readTool(name,description,params,object({ data:array(rowSchema),has_more:boolean,next:nextCursor,
      ...(currency ? {currency:string,unit:string} : {}) }),async (args,exec)=>{
      const query = queryFor(args)
      const body = await get(exec,path,'billing:read',query)
      if (!Array.isArray(body.data) || body.data.length>query.limit || typeof body.has_more !== 'boolean' ||
          (body.has_more && (typeof body.next !== 'string' || !body.next)))
        throw Error('Kimi Admin returned an invalid page.')
      return { data:body.data.map(row=>projectFields(row,fields,rowSchema)),has_more:body.has_more,
        next:body.has_more ? body.next : null,...(currency ? {currency:'USD',unit:'milli-cent'} : {}) }
    })
  }
  const balanceFields = { available_balance:integer,total_consume:integer,total_recharge_amount:integer,total_voucher_amount:integer }
  const account = readTool('kimi_admin_check_balance','Read organization balance and lifetime amounts in USD milli-cents.',
    {},object({...balanceFields,currency:string,unit:string}),async (_args,exec)=>({
      ...projectFields(await get(exec,'/account','billing:read'),balanceFields,object(balanceFields)),
      currency:'USD',unit:'milli-cent',
    }))
  return [
    resource('kimi_admin_get_organization','Read the organization associated with the Kimi Admin key.',
      '','org:read',{ id:string,auth_name:string,auth_type:string,audit_log_enabled:boolean },['id']),
    account,
    page('kimi_admin_list_daily_bills','Read daily charged totals in USD milli-cents. Window aligns to Asia/Shanghai.',
      '/billings/daily_bills',pageParams,{ date:string,total_fee:integer,recharge_fee:integer,voucher_fee:integer },
      undefined,args=>kimiPage(args,365*day),true),
    page('kimi_admin_get_usage','Read paginated organization completion token and request counts.',
      '/usage/completions',{ ...pageParams,granularity:{type:'string',description:'1m, 1h or 1d (default).'} },
      { bucket_time:string,model_id:string,project_id:string,key:string,prompt_tokens:integer,completion_tokens:integer,
        cached_tokens:integer,request_count:integer,cache_write_5m_tokens:integer,cache_write_1h_tokens:integer },
      ['bucket_time','model_id','prompt_tokens','completion_tokens','request_count'],args=>{
        const granularity = args.granularity ?? '1d'
        const windows = {'1m':day,'1h':31*day,'1d':93*day}
        if (!Object.hasOwn(windows,granularity)) throw new ToolArgsError(['granularity must be 1m, 1h or 1d.'])
        return {...kimiPage(args,windows[granularity]),granularity}
      }),
  ]
}

export function registerDirectTools(ctx, config) {
  ctx.effect(() => {
    // One lifetime per registration: disposal revokes every old tool closure
    // and aborts in-flight requests before the registered tools are removed.
    const controller = new AbortController()
    const state = { disposed: false }
    const resolve = createCredentialResolver(ctx)
    const deps = { resolve, signal: controller.signal, disposed: () => state.disposed }
    const definitions = [
      ...(config.deepseek ? deepseekTools(deps, config.modelsCap) : []),
      ...(config.kimiAdmin ? kimiTools(deps) : []),
    ]
    const disposers = definitions.map(tool=>ctx.tools.register(tool))
    return () => {
      state.disposed = true
      controller.abort()
      disposers.forEach(dispose=>dispose?.())
    }
  },'model-provider: direct tools')
}
