// Optional, paid opponent lane. No call from training, verification, the
// release worker, or the acceptance protocol. Reuse v1's metered relay.
import {join,resolve} from 'node:path'
import {existsSync} from 'node:fs'
import {pathToFileURL} from 'node:url'
import {read,freeze,check,hashFile,root,normalize,sha} from '../wpk9/config.mjs'
import {tables} from '../wpk9/opponents.mjs'
import {lock,run,verifyLedger} from '../wpk9/run.mjs'
import {saveReport} from '../wpk9/report.mjs'
import {options,sourceFiles} from '../wpk9_ark/index.mjs'
import {meter,listen} from '../wpk9_ark/bridge.mjs'
import {credential,transport,models,endpoint} from '../wpk9_ark/provider.mjs'
import {loadRoom} from './engine.mjs'

const variable='WPK9_ARK_SESSION'
function config(alias,limits,port,spec){
  const label=alias==='kimi'?'KimiFlash':'DeepSeekFlash'
  const champion={kind:'blueprint',binary:'build/'+spec.engine,weights:'versions/wpk9-v2/models/'+spec.file}
  return normalize({phase:'pilot',seed:limits.seed,room_ids:[spec.id],blocks:limits.blocks,hands:limits.hands,
    rotations:limits.rotations,history:'ledger',primary:label,lineups:[label],
    arms:{current:{kind:'blueprint'},champion},baseline:'current',engine:'build/wpk9_search',
    custom:{[label]:[...tables.G.slice(0,7),limits.mode]},llm:{model:models[alias],keyEnv:variable,
      endpoint:'http://127.0.0.1:'+port+'/v1/chat/completions',role:limits.role,structured:true,
      timeoutMs:limits.timeoutMs+2000,maxTokens:limits.maxTokens,maxCalls:limits.maxCalls,maxUsd:0}})
}

export async function pilot(alias,dir,input,trainer,{simulatedSend,live=false}={}){
  check(Object.hasOwn(models,alias),'expected deepseek or kimi')
  check((live===false&&typeof simulatedSend==='function')||(live===true&&simulatedSend===undefined),
    'select either mock or live transport')
  check(Number.isInteger(input.maxCalls)&&Number.isInteger(input.maxTotalTokens),'set both Ark limits')
  const limits=options(input)
  const {spec}=loadRoom(limits.room)
  const model=models[alias]
  const manifest=join(dir,'ark.json'),receipt=join(dir,'ark-usage.json')
  const archive=join(dir,'plan.json')
  const script=hashFile(join(root,'tools/wpk9_v2/ark.mjs'))
  const tag={alias,model,endpoint,limits,simulation:!live,weights:spec.sha256,source:sourceFiles(),script}
  const release=lock(join(dir,'.ark-lock'))
  let bridge
  const prev=process.env[variable],key=process.env.ARK_API_KEY
  try{
    delete process.env.ARK_API_KEY
    const old=existsSync(manifest)?read(manifest):null
    check(old||(!existsSync(archive)&&!existsSync(receipt)),'new directory required')
    if(old)check(sha(old)===sha({...tag,port:old.port}),'changed pilot identity')
    const previous=old&&existsSync(archive)?read(archive):null
    if(previous)check(sha(previous.config)===sha(config(alias,limits,old.port,spec)),'changed pilot settings')
    if(!existsSync(receipt)){
      const budget=meter(dir,limits)
      const send=live?transport(key?.trim()||credential()):simulatedSend
      bridge=await listen({model,limits,port:old?.port,budget,send})
      const meta={...tag,port:bridge.port}
      freeze(manifest,meta)
      process.env[variable]=bridge.auth
      const cfg=config(alias,limits,bridge.port,spec)
      const plan=await run(cfg,dir,trainer,()=>{
        check(!bridge.failure(),'Ark provider failure '+bridge.failure())
      })
      const usage=budget.summary()
      freeze(receipt,{model,simulation:!live,...usage,manifest:sha(meta),plan:sha(plan),
        journal:hashFile(join(dir,'ark-calls.jsonl'))})
    }
    const plan=read(archive),usage=read(receipt)
    check(usage.plan===sha(plan)&&usage.manifest===sha(read(manifest))&&
      usage.journal===hashFile(join(dir,'ark-calls.jsonl')),'changed pilot receipt')
    const report=saveReport(dir,model,plan)
    check(report.replayed===await verifyLedger(dir,plan),'incomplete settlement')
    check(Object.values(report.panels[0].arms).every(r=>
      r.profiles.usage[limits.mode]?.fallback===0)&&usage.confirmed>0&&
      !usage.failed&&!usage.pending&&usage.confirmed===usage.calls&&!bridge?.failure(),
      'incomplete opponent coverage')
    return {model,simulation:!live,room:spec.id,hands:report.replayed,calls:usage.calls,tokens:usage.total,
      records:report.records}
  }finally{
    if(prev===undefined)delete process.env[variable];else process.env[variable]=prev
    if(key!==undefined)process.env.ARK_API_KEY=key
    try{await bridge?.close()}finally{release()}
  }
}
if(process.argv[1]&&pathToFileURL(resolve(process.argv[1])).href===import.meta.url){
  const [ack,name,dir,file]=process.argv.slice(2)
  check(ack==='--live'&&name&&dir&&file,'paid opponent usage: --live deepseek|kimi NEW_DIR LIMITS.json')
  const trainer=resolve(process.env.TRAINER_DIR??join(root,'../TexasHoldem-Trainer'))
  console.log(await pilot(name,resolve(dir),read(file),trainer,{live:true}))
}
