// Independent adapter: the original seatAgent enforces a ten-deal gate and
// collects a second seat history. Here a single Book owns all observations.
import {fileURLToPath} from 'node:url'
import {join} from 'node:path'
import {assets} from '../wpk9_combined/controller.mjs'
import {loadRoom,roomOf} from '../wpk9_v2/engine.mjs'
import {Worker,decisionInput} from '../wepoker9_worker.mjs'
import {AdaptiveBook} from './adaptive.mjs'
import {bindings} from './model.mjs'

const root=fileURLToPath(new URL('../../',import.meta.url))
const check=(v,msg)=>{if(!v)throw Error('Adaptive: '+msg)}
const fixed=Array.from({length:9},(_,i)=>'local-member-'+i)
function engine(){
  const spec=assets('full'),dir=join(root,'versions/wpk9-v2')
  const env=Object.fromEntries(Object.keys(process.env).map(k=>[k,undefined]))
  env.WPK9_PREFLOP_FILE=loadRoom(0).file
  env.WPK9_HISTORY_FILE=join(dir,'history/history.wph')
  env.WPK9_TABLE_FILE=join(dir,'table/table.wpt')
  env.WPK9_TABLE_PRICING=JSON.stringify(spec.pricing)
  return new Worker({binary:join(root,'build/wpk2_adaptive'),env,timeoutMs:2630})
}
const unit=v=>Number.isFinite(v)&&v>=0&&v<=1
function validate(r,q,legal,trust){
  const {fusion:f,prob,actions,action,call}=r
  const vector=x=>Array.isArray(x)&&x.length===actions.length&&x.every(unit)&&
    Math.abs(x.reduce((a,b)=>a+b,0)-1)<1e-6
  check(r.actor===q.seat&&Array.isArray(actions)&&actions.includes(action)&&actions.length<=6&&
    new Set(actions).size===actions.length&&actions.includes(f?.base)&&vector(prob)&&
    vector(f.reference)&&vector(f.response),'invalid probability vector')
  if(legal)check(call===legal.call&&(legal.raise?
    r.raise_to?.[0]===legal.min&&r.raise_to?.[1]===legal.max:!r.raise_to),'incorrect host bounds')
  const expected=f.considered&&f.gain>0?f.gain**2/(f.gain**2+f.noise**2):0
  check(unit(f.weight)&&unit(f.confidence)&&unit(f.support)&&Number.isFinite(f.gain)&&
    Number.isFinite(f.noise)&&f.noise>=0&&Math.abs(f.support-expected)<1e-8&&
    f.confidence<=Math.max(...trust)+1e-7&&f.weight<=.93*f.confidence*f.support+1e-7&&
    f.tv<=f.tvBudget+1e-6&&f.cost<=f.costBudget+1e-5&&
    (!r.limited||!f.weight)&&(!f.weight?f.base===action:true),'invalid risk limits')
  let draw=q.seed/2**31,selected,tv=0
  for(const [i,a] of actions.entries()){
    check(a==='x'?!call:a==='c'||a==='f'?call>0:/^r[1-9]\d*$/.test(a)&&
      +a.slice(1)>=r.raise_to?.[0]&&+a.slice(1)<=r.raise_to?.[1],'illegal menu')
    check(Math.abs(prob[i]-((1-f.weight)*f.reference[i]+f.weight*f.response[i]))<1e-6,'mix mismatch')
    tv+=Math.abs(prob[i]-f.reference[i])*.5
    if(prob[i]>0&&draw>=0){selected=a;draw-=prob[i]}
  }
  check(selected===action&&Math.abs(f.tv-tv)<1e-6,'invalid sample')
}

export function adaptiveLineup(options){
  const local=options===undefined
  const book=new AdaptiveBook()
  let table=book.begin({hand:1,roster:local?fixed:options.roster})
  const worker=engine()
  let closed=false,pending=false
  const ready=()=>check(!closed&&!pending,'table busy or closed')
  const players=fixed.map((_,seat)=>{
    const stats={kind:'adaptive',seat,decisions:0,fallbacks:0,changed:0,max_weight:.93,
      signals:{count:0,capped:0,weight:0,changed:0}}
    async function analyze(input,legal){
      ready()
      const q=decisionInput(input)
      check(q.seat===seat&&roomOf(q)===0&&q.budget_ms<=2400&&
        (!q.continuation||q.continuation==='blueprint'),'wrong seat or rule')
      delete q.continuation
      const projection=table.project(q)
      const {completed,trust,counts}=projection
      check(completed===book.completed&&!trust[seat]&&!counts[seat].some(Boolean),'invalid projection')
      pending=true
      try{
        const r=await worker.request({...q,op:'adaptive',...projection})
        validate(r,q,legal,trust)
        const f=r.fusion
        f.observed=completed
        f.trust=trust
        stats.decisions++
        stats.signals.count+=Number(f.considered)
        stats.signals.weight+=f.weight
        stats.signals.capped+=Number(f.protected)
        stats.changed+=Number(f.base!==r.action)
        stats.signals.changed=stats.changed
        return r
      }finally{pending=false}
    }
    return Object.freeze({analyze,
      async decide(q,legal){
        check(Number.isInteger(legal?.call)&&legal.call>=0,'missing host call')
        try{return await analyze(q,legal)}
        catch(e){
          stats.fallbacks++
          return {action:legal.call?'f':'x',fallback:e.message}
        }
      },
      stats(){return structuredClone({...stats,hands:book.completed})}
    })
  })
  return {players,
    profiles(observer){
      ready()
      check(Number.isInteger(observer)&&observer>=0&&observer<9,'unknown observer')
      return fixed.map((_,i)=>i===observer?null:table.profile(i))
    },
    complete(receipt,nextRoster){
      ready()
      check(!local||nextRoster===undefined,'cannot replace fixed practice seats')
      check(receipt.sequence===book.completed+1,'unexpected hand')
      const roster=local?fixed:bindings(receipt.sequence+1,nextRoster)
      table.commit(receipt)
      table=book.begin({hand:book.completed+1,roster})
    },
    close(){if(!closed){closed=true;worker.close()}}
  }
}
