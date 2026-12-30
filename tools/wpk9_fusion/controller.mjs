// One closed-hand reader per active seat. Solver processes can be shared:
// their requests are stateless and contain no account or seat identifiers
// other than positions in the current simulated table.
import {fileURLToPath} from 'node:url'
import {join} from 'node:path'
import {Worker} from '../wepoker9_worker.mjs'
import {loadRoom} from '../wpk9_v2/engine.mjs'
import {countEvents} from '../wpk9_session/controller.mjs'
import {assets,seatAgent,engine} from '../wpk9_combined/controller.mjs'
const root=fileURLToPath(new URL('../../',import.meta.url))
const dir=join(root,'versions/wpk9-v2')
const clean=()=>Object.fromEntries(Object.keys(process.env).map(k=>[k,undefined]))
const check=(v,s)=>{if(!v)throw Error(s)}
const same=(a,b)=>JSON.stringify(a)===JSON.stringify(b)

export const policies=Object.freeze(['balanced','active','search'])
export const anchors=Object.freeze([.18,.07,.10])

export function memory(){
  return new Worker({binary:join(root,'build/wpk2_memory'),timeoutMs:250,env:clean()})
}
export function engineFusion(){
  const s=assets('full')
  const env={...clean(),WPK9_PREFLOP_FILE:loadRoom(0).file,
    WPK9_HISTORY_FILE:join(dir,'history/history.wph'),
    WPK9_TABLE_FILE:join(dir,'table/table.wpt'),WPK9_TABLE_PRICING:JSON.stringify(s.pricing)}
  return new Worker({binary:join(root,'build/wpk2_fusion'),env,timeoutMs:2630})
}
function checkBlend(r,policy,n){
  const {fusion:f,actions,prob,limited}=r
  const vec=xs=>xs.length===actions.length&&xs.every(x=>Number.isFinite(x)&&x>=0&&x<=1)&&
    Math.abs(xs.reduce((a,b)=>a+b,0)-1)<1e-6
  check(vec(f.reference)&&vec(f.response)&&vec(prob)&&actions.includes(f.base)&&
    f.confidence>=0&&f.confidence<=1&&f.weight>=0&&f.weight<=(1-anchors[policy])*f.confidence+1e-8&&
    f.tv<=f.tvBudget+1e-6&&f.cost<=f.costBudget+1e-5&&
    (policy!==2||r.route!=='table'),'invalid probability limits')
  let tv=0
  for(const [i,x] of prob.entries()){
    check(Math.abs(x-(f.reference[i]+f.weight*(f.response[i]-f.reference[i])))<1e-6&&
      x+1e-6>=anchors[policy]*f.reference[i],'unprotected distribution')
    tv+=Math.abs(x-f.reference[i])*.5
  }
  check(Math.abs(f.tv-tv)<1e-6&&(n>=10&&!limited||(!f.weight&&same(prob,f.reference)))&&
    (f.considered||(!f.weight&&!f.tv&&f.base===r.action)),'unconfirmed response')
}
export function fusedSeat(seat,solver,reader,name){
  const policy=policies.indexOf(name)
  check(policy>=0,'unknown response mixture')
  const events=[]
  let state={completed:0,alarms:0,strength:Array(9).fill(0),details:[]},disabled=false
  const summary={changed:0,capped:0,count:0,weight:0,tv:0,confidence:0}
  const proxy=seatAgent(seat,{mode:'full',async request(q){
    check(!disabled,'broken public sequence')
    try{
      while(events.length){
        const part=events.slice(0,24)
        const r=await reader.request({op:'update',seat,first:state.completed,events:part})
        check(r.seat===seat&&r.completed===state.completed+part.length&&r.alarms>=state.alarms&&
          r.counts.length===9&&r.counts.every(row=>row.length===24&&row.every(Number.isFinite))&&
          r.counts[seat].every(x=>x===0)&&r.strength.length===9&&r.strength.every(x=>Number.isFinite(x)&&x>=0&&x<=1)&&
          !r.strength[seat]&&r.details.length===9,'bad history result')
        state=r
        events.splice(0,part.length)
      }
      check(state.completed===q.completed,'stale public seat')
    }catch(e){
      disabled=true;events.length=0;throw e
    }
    const r=await solver.request({...q,op:'fusion',policy,counts:state.counts??q.counts,trust:state.strength})
    checkBlend(r,policy,state.completed)
    const f=r.fusion
    if(f.considered){
      summary.count++
      summary.capped+=Number(f.protected)
      summary.changed+=Number(f.base!==r.action)
      summary.weight+=f.weight
      summary.tv+=f.tv
      summary.confidence+=f.confidence
      const age=q.completed<25?10:q.completed<50?25:q.completed<100?50:100
      for(const k of ['weight','tv','confidence','count'])
        summary[k+age]=(summary[k+age]??0)+(k==='count'?1:f[k])
    }
    f.observed=state.completed
    f.resets=state.alarms
    f.trust=state.strength.slice()
    f.seats=state.details
    return r
  }})
  return Object.freeze({decide:proxy.decide,analyze:proxy.analyze,
    observe(receipt){
      proxy.observe(receipt)
      if(disabled)return
      const now=countEvents(receipt)
      now[seat]=null
      events.push(now)
    },
    stats(){
      const a=proxy.stats()
      a.signals={...a.signals,...summary,resets:state.alarms,disabled:+disabled,processed:state.completed}
      a.changed=summary.changed
      a.max_weight=1-anchors[policy]
      return a
    },
    close(){events.length=0;proxy.close()}
  })
}

// The host always creates a fresh observer on rollover. The first batch
// starts at zero, which replaces all state previously held by the reader.
export function players(ids){
  const response=engineFusion(),reader=memory()
  const fixed=Object.fromEntries(ids.filter(k=>!policies.includes(k)).map(k=>[k,engine(k)]))
  let current
  return {
    primary:{decide:(q,l)=>current.decide(q,l)},
    session(id,seat){
      check(!current&&ids.includes(id),'overlapping sessions')
      const a=Object.hasOwn(fixed,id)?seatAgent(seat,fixed[id]):fusedSeat(seat,response,reader,id)
      current=a
      let expected=1
      return {
        observe(x){a.observe(x);expected++},
        stats:a.stats,
        async decide({q,base,sequence}){
          check(a===current&&q.seat===seat&&base.actor===seat&&sequence===expected,'unsynchronized session')
          return {action:base.action}
        },
        close(){current=null;a.close()}
      }
    },
    close(){current?.close();for(const w of Object.values(fixed))w.close();reader.close();response.close()}
  }
}
