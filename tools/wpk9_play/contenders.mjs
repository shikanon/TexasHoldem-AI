// Practice uses the same nine individual policies as the all-model table.
// Only the caller's public state, previous counts and that player's own
// hole cards go to a model process. All asset paths are fixed locally.
import {readFileSync} from 'node:fs'
import {createHash} from 'node:crypto'
import {fileURLToPath} from 'node:url'
import {Worker} from '../wepoker9_worker.mjs'
import {engine,assets} from '../wpk9_combined/controller.mjs'
import {engine as joint} from '../wpk9_joint/agent.mjs'
const dir=new URL('../../versions/wpk9-v2/',import.meta.url)
const path=k=>fileURLToPath(new URL(k,dir))
const hash=k=>createHash('sha256').update(readFileSync(path(k))).digest('hex')
const clean=()=>Object.fromEntries(Object.keys(process.env).map(k=>[k,undefined]))
export const choices=()=>JSON.parse(readFileSync(path('round/plan.json'),'utf8')).settings.lineup
export function arrange(sub='field'){
  const {settings,sources}=JSON.parse(readFileSync(path('round/plan.json'),'utf8'))
  const list=choices()
  if(settings.format!=='mixed-cash-v1'||list.length!==9||new Set(list).size!==9||!list.includes(sub)||
    !Object.entries(sources.networks).every(([k,v])=>hash(k)===v))throw Error('invalid local contenders')
  const index=list.indexOf(sub)
  return list.slice(index).concat(list.slice(0,index))
}
export function contender(k){
  if(k==='joint')return joint()
  if(k==='jointFull'){
    const m=assets('full')
    const env={...clean(),WPK9_PREFLOP_FILE:path('joint/joint.wpk'),
      WPK9_HISTORY_FILE:path('joint/history.wph'),WPK9_ADAPT:JSON.stringify(m.adapt),
      WPK9_TABLE_FILE:path('table/table.wpt'),WPK9_TABLE_PRICING:JSON.stringify(m.pricing)}
    const w=new Worker({binary:path('../../build/wpk2_combined'),env,timeoutMs:2700})
    return {mode:'full',request:q=>w.request(q),close:()=>w.close()}
  }
  const fixed={aggressive:'models/t7px.wpk',deep:'sparring/deep.wpk',counter:'sparring/both.wpk'}
  if(Object.hasOwn(fixed,k)){
    const worker=new Worker({binary:path('../../build/wpk2e'),timeoutMs:2700,
      env:{...clean(),WPK9_PREFLOP_FILE:path(fixed[k])}})
    return {fixed:true,decide:(q,legal)=>worker.decide(q,legal),close:()=>worker.close()}
  }
  return engine(k)
}
