// Single search per decision. The public ledger belongs only to one seat
// in one session. The native process has weights but no persistent history.
import {createHash} from 'node:crypto'
import {readFileSync} from 'node:fs'
import {join} from 'node:path'
import {fileURLToPath} from 'node:url'
import {Worker,decisionInput} from '../wepoker9_worker.mjs'
import {loadRoom,roomOf} from '../wpk9_v2/engine.mjs'
import {countEvents,config} from '../wpk9_session/controller.mjs'

const root=fileURLToPath(new URL('../../',import.meta.url))
const ver=join(root,'versions/wpk9-v2')
const read=f=>JSON.parse(readFileSync(f,'utf8'))
const digest=f=>createHash('sha256').update(readFileSync(f)).digest('hex')
const require=(v,s)=>{if(!v)throw Error(s)}
const modes=Object.freeze({
  plain:[0,0,false],
  heads:[850,0,false],
  field:[850,850,false],
  full:[850,850,true],
  pre:[0,0,true]
})
const same=(a,b)=>JSON.stringify(a)===JSON.stringify(b)
export function selected(){
  const manifest=read(join(ver,'combined/policy.json'))
  require(manifest.format==='wpk2-combined-1'&&['field','full'].includes(manifest.mode)&&
    Object.entries(assets(manifest.mode)).every(([k,v])=>same(v,manifest[k])),
    'unrecognized adaptive player')
  return manifest.mode
}

export function assets(mode){
  require(Object.hasOwn(modes,mode),'unknown observation mode')
  const room=loadRoom(0)
  const prev=read(join(ver,'session/policy.json'))
  const history=join(ver,'history/history.wph')
  require(digest(history)===prev.history&&room.spec.sha256===prev.weights&&
    same(prev.config,config)&&config.decay===.976&&config.weight===850&&
    config.minHands===10&&config.minObservations===7,'unexpected observation settings')
  const adapt=[...modes[mode]]
  let table=null,pricing=null
  if(adapt[2]){
    const paired=read(join(ver,'table/paired.json'))
    const path=join(ver,'table/table.wpt')
    require(digest(path)===paired.sha256,'changed preflop ensemble')
    table=paired.sha256
    pricing=paired.pricing
  }
  return {mode,adapt,model:room.spec.sha256,history:prev.history,table,pricing}
}

export function engine(mode=selected()){
  const spec=assets(mode)
  const env=Object.fromEntries(Object.keys(process.env).map(k=>[k,undefined]))
  env.WPK9_PREFLOP_FILE=loadRoom(0).file
  env.WPK9_HISTORY_FILE=join(ver,'history/history.wph')
  env.WPK9_ADAPT=JSON.stringify(spec.adapt)
  if(spec.table){
    env.WPK9_TABLE_FILE=join(ver,'table/table.wpt')
    env.WPK9_TABLE_PRICING=JSON.stringify(spec.pricing)
  }
  const worker=new Worker({binary:join(root,'build/wpk2_combined'),env,timeoutMs:2700})
  return {mode,request:q=>worker.request(q),close:()=>worker.close()}
}
function verify(reply,q,legal,mode,done){
  const {actor,actions,prob,action,call,route,known}=reply
  require(actor===q.seat&&reply.panel===0&&Array.isArray(actions)&&actions.length>0&&
    actions.length<=6&&Array.isArray(prob)&&prob.length===actions.length&&actions.includes(action)&&
    new Set(actions).size===actions.length&&prob.every(x=>Number.isFinite(x)&&x>=0&&x<=1)&&
    Math.abs(prob.reduce((x,y)=>x+y,0)-1)<1e-6,'invalid returned distribution')
  const [heads,multi,table]=modes[mode]
  require(['base','static','limited','heads','multi','table'].includes(route)&&
    (route!=='heads'||(heads&&done>=10&&known===1))&&
    (route!=='multi'||(multi&&done>=10&&known>=1))&&
    (route!=='table'||(table&&!q.board&&!q.actions.some(([s])=>s===actor)))&&
    !!reply.limited===(route==='limited'),'invalid solver route')
  if(legal){
    const bounds=legal.raise?[legal.min,legal.max]:undefined
    require(call===legal.call&&same(bounds,reply.raise_to),'host bounds mismatch')
  }
  let draw=q.seed/2**31,chosen
  for(const [i,a] of actions.entries()){
    require(a==='x'?!call:a==='c'||a==='f'?call>0:/^r[1-9]\d*$/.test(a)&&
      +a.slice(1)>=reply.raise_to?.[0]&&+a.slice(1)<=reply.raise_to?.[1],'illegal menu')
    if(prob[i]>0&&draw>=0){chosen=a;draw-=prob[i]}
  }
  require(chosen===action,'action probability mismatch')
}

export function seatAgent(seat,solver){
  require(Number.isInteger(seat)&&seat>=0&&seat<=8,'invalid seat')
  const counts=Array.from({length:9},()=>Array(24).fill(0))
  const totals={kind:'combined',seat,hands:0,decisions:0,fallbacks:0,adjusted:0,
    reasons:{},signals:{},max_weight:Math.max(...modes[solver.mode].slice(0,2))/1000}
  const increment=(o,k)=>{o[k]=(o[k]??0)+1}
  let pending=false,closed=false
  async function analyze(input,legal){
    require(!closed&&!pending,'one decision at a time')
    const q=decisionInput(input)
    require(q.seat===seat&&roomOf(q)===0&&q.budget_ms<=2400&&
      (!q.continuation||q.continuation==='blueprint'),'wrong seat or rule')
    delete q.continuation
    pending=true
    try{
      const r=await solver.request({...q,op:'observed',counts,completed:totals.hands})
      verify(r,q,legal,solver.mode,totals.hands)
      totals.decisions++
      const adjusted=['heads','multi','table'].includes(r.route)
      totals.adjusted+=Number(adjusted)
      increment(adjusted?totals.signals:totals.reasons,r.route)
      return r
    }finally{pending=false}
  }
  return Object.freeze({
    analyze,
    async decide(q,legal){
      require(Number.isInteger(legal?.call)&&legal.call>=0,'missing host call')
      try{return await analyze(q,legal)}
      catch(e){
        totals.fallbacks++
        return {action:legal.call?'f':'x',fallback:e.message}
      }
    },
    observe(receipt){
      require(!pending&&!closed&&receipt.sequence===totals.hands+1,'invalid settlement order')
      const events=countEvents(receipt)
      for(let a=0;a<9;a++)if(a!==seat)for(let i=0;i<24;i++)
        counts[a][i]=config.decay*counts[a][i]+events[a][i]
      totals.hands++
    },
    stats(){return structuredClone(totals)},
    close(){closed=true}
  })
}
