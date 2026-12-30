import {existsSync} from 'node:fs'
import {join,resolve} from 'node:path'
import {check,hashFile,freeze,read,only,int,normalize,sha} from '../wpk9/config.mjs'
import {tables} from '../wpk9/opponents.mjs'
import {lock,run} from '../wpk9/run.mjs'
import {verifyLedger} from '../wpk9/ledger.mjs'
import {saveReport,dashboard} from '../wpk9/report.mjs'
import {models,credential,transport,endpoint} from './provider.mjs'
import {listen,meter} from './bridge.mjs'

const variable='WPK9_ARK_SESSION'
export const defaults={seed:291251218,room:0,blocks:2,hands:3,rotations:1,timeoutMs:20000,
  maxTokens:64,maxCalls:32,maxTotalTokens:20000,role:'neutral',mode:'llm'}

export function options(input={}){
  only(input,Object.keys(defaults),'Ark')
  const p={...defaults,...input}
  for(const [k,a,b] of [['seed',0,2**47],['room',0,5],['blocks',1,1000],['hands',1,500],['rotations',1,9],
    ['timeoutMs',1000,60000],['maxTokens',32,512],['maxCalls',1,100000],['maxTotalTokens',1000,100000000]])
    check(int(p[k],a,b),'invalid '+k)
  check(['neutral','tag','lag','station'].includes(p.role)&&['llm','llm_memory','llm_prior'].includes(p.mode),'invalid role or mode')
  return p
}

export const sourceFiles=()=>Object.fromEntries(['provider.mjs','index.mjs','bridge.mjs'].map(f=>[f,hashFile(join(import.meta.dirname,f))]))
function settings(alias,model,port,p){
  const label=alias==='kimi'?'KimiFlash':'DeepSeekFlash'
  return normalize({phase:'pilot',seed:p.seed,room_ids:[p.room],history:'ledger',blocks:p.blocks,
    hands:p.hands,rotations:p.rotations,primary:label,lineups:[label],custom:{[label]:[...tables.G.slice(0,7),p.mode]},
    llm:{endpoint:'http://127.0.0.1:'+port+'/v1/chat/completions',keyEnv:variable,
      model,timeoutMs:p.timeoutMs+2000,maxTokens:p.maxTokens,maxCalls:p.maxCalls,
      maxUsd:0,role:p.role,structured:true}})
}

export async function trial(alias,dir,input,trainer,progress=()=>{},injected){
  check(Object.hasOwn(models,alias),'expected deepseek or kimi')
  const model=models[alias],limits=options(input)
  const manifest=join(dir,'ark.json')
  check(existsSync(manifest)||!existsSync(join(dir,'plan.json')),'use a new Ark directory')
  const release=lock(join(dir,'.ark-lock'))
  const old=process.env[variable],raw=process.env.ARK_API_KEY
  let bridge
  async function verified(plan){
    const report=saveReport(dir,model,plan)
    const count=await verifyLedger(dir,plan)
    check(count===report.replayed,'bad Ark ledger')
    const rows=Object.values(report.panels[0].arms).map(r=>r.profiles.usage[limits.mode])
    const fallbacks=rows.reduce((x,r)=>x+(r?.fallback??0),0)
    const {calls,confirmed,failed,pending,input:tokensIn,output,total,held}=read(join(dir,'ark-usage.json'))
    check(!fallbacks&&confirmed>0&&!pending&&confirmed+failed===calls&&!bridge?.failure(),
      'incomplete model coverage, inspect '+dir+' before interpreting results')
    return {model,hands:count,calls,confirmed,failed,input:tokensIn,output,total,held,fallbacks}
  }
  try{
    const previous=existsSync(manifest)?read(manifest):null
    delete process.env.ARK_API_KEY
    if(previous&&existsSync(join(dir,'ark-usage.json'))){
      const plan=read(join(dir,'plan.json'))
      check(previous.model===model&&previous.alias===alias&&previous.simulation===Boolean(injected)&&
        previous.endpoint===endpoint&&sha(previous.limits)===sha(limits)&&
        sha(plan.config)===sha(settings(alias,model,previous.port,limits)),'frozen Ark experiment differs')
      return await verified(plan)
    }
    const budget=meter(dir,limits)
    const send=injected??transport(raw?.trim()||credential())
    bridge=await listen({model,limits,budget,port:previous?.port,send})
    const meta={model,alias,source:sourceFiles(),limits,endpoint,port:bridge.port,simulation:Boolean(injected)}
    freeze(manifest,meta)
    process.env[variable]=bridge.auth
    const cfg=settings(alias,model,bridge.port,limits)
    const plan=await run(cfg,dir,trainer,e=>{
      progress(e)
      check(!bridge.failure(),'Ark provider failure '+bridge.failure()+' (partial block, use a new directory)')
    })
    const usage=budget.summary()
    freeze(join(dir,'ark-usage.json'),{model,simulation:meta.simulation,...usage,
      manifest:sha(meta),plan:sha(plan),journal:hashFile(join(dir,'ark-calls.jsonl'))})
    return await verified(plan)
  }finally{
    if(old===undefined)delete process.env[variable];else process.env[variable]=old
    if(raw!==undefined)process.env.ARK_API_KEY=raw
    try{await bridge?.close()}finally{release()}
  }
}

export async function batch(alias,root,input,trainer,progress) {
  const names=alias==='both'?['deepseek','kimi']:[alias]
  const dirs=[]
  for(const name of names){
    const dir=resolve(root,name)
    const r=await trial(name,dir,input,trainer,progress)
    console.log(r)
    dirs.push({dir,title:r.model})
  }
  if(dirs.length>1&&!existsSync(join(root,'index.html')))dashboard(dirs,join(root,'index.html'))
  console.log(resolve(dirs.length>1?root:dirs[0].dir,'index.html'))
}
