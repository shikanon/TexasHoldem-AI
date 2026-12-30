import {fileURLToPath} from 'node:url'
import {Worker} from '../wepoker9_worker.mjs'
import {engine,seatAgent} from '../wpk9_combined/controller.mjs'
import {countEvents} from '../wpk9_session/controller.mjs'
const require=(p,m)=>{if(!p)throw Error(m)}
export function historyWorker(){
  const env=Object.fromEntries(Object.keys(process.env).map(k=>[k,undefined]))
  return new Worker({binary:fileURLToPath(new URL('../../build/wpk2_history_update',import.meta.url)),
    timeoutMs:200,env})
}
export function observed(seat,solver,reader){
  const events=[]
  let state={completed:0,alarms:0},disabled=false
  const agent=seatAgent(seat,{mode:'field',async request(q){
    if(!q.completed||disabled)return solver.request(q)
    try{
      while(events.length){
        const chunk=events.slice(0,24)
        const r=await reader.request({op:'update',seat,first:state.completed,events:chunk})
        require(r.seat===seat&&r.completed===state.completed+chunk.length&&r.alarms>=state.alarms&&
          r.counts.length===9&&r.counts.every(row=>row.length===24&&row.every(Number.isFinite))&&
          r.counts[seat].every(v=>v===0),'stale change filter')
        state=r
        events.splice(0,chunk.length)
      }
      require(state.completed===q.completed,'unconfirmed hand count')
    }catch(e){
      disabled=true
      events.length=0
      throw e
    }
    return solver.request({...q,counts:state.counts})
  }})
  return {decide:agent.decide,close:agent.close,
    observe(receipt){
      agent.observe(receipt)
      if(disabled)return
      const now=countEvents(receipt)
      now[seat]=null
      events.push(now)
    },
    stats(){
      const a=agent.stats()
      a.signals.resets=state.alarms
      a.signals.disabled=+disabled
      a.signals.last_processed=state.completed
      return a
    }}
}
export function team(){
  const solver=engine('field'),reader=historyWorker()
  let current
  return {
    primary:{decide:(q,l)=>current.decide(q,l)},
    session(id,seat){
      require(!current&&['field','guard'].includes(id),'overlapping trials')
      const player=id==='field'?seatAgent(seat,solver):observed(seat,solver,reader)
      current=player
      let expected=1
      return {
        observe(x){player.observe(x);expected++},
        stats:player.stats,
        async decide({q,base,sequence}){
          require(current===player&&q.seat===seat&&base.actor===seat&&sequence===expected,'wrong session')
          return {action:base.action}
        },
        close(){current=null;player.close()}
      }
    },
    close(){current?.close();solver.close();reader.close()}
  }
}
