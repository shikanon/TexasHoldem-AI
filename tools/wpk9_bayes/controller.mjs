// Room 0 only. Local practice has nine fixed, simulated members. For a
// changing roster, use {roster} and provide the NEXT deal's roster at each
// settlement. An omitted roster in that mode is entirely unknown.
import {seatAgent} from '../wpk9_combined/controller.mjs'
import {engineFusion} from '../wpk9_fusion/controller.mjs'
import {Book,bindings} from './model.mjs'

const check=(ok,msg)=>{if(!ok)throw Error('Bayes: '+msg)}
const fixed=Array.from({length:9},(_,i)=>'local-member-'+i)
function controlled(seat,current,worker){
  let count=0,capped=0,weight=0,changed=0
  const agent=seatAgent(seat,{mode:'full',async request(q){
    const {trust,counts,completed}=current().project(q)
    check(completed===q.completed&&trust[seat]===0&&!counts[seat].some(Boolean),'invalid public projection')
    const reply=await worker.request({...q,op:'fusion',policy:1,counts,trust})
    const f=reply.fusion
    check(f&&f.weight>=0&&f.weight<=.93*Math.max(...trust)+1e-7&&
      f.tv<=f.tvBudget+1e-6&&f.cost<=f.costBudget+1e-5&&
      (!reply.limited||f.weight===0)&&reply.prob.every((value,i)=>
        Math.abs(value-((1-f.weight)*f.reference[i]+f.weight*f.response[i]))<1e-6),
      'unsafe probability change')
    if(f.considered){
      count++
      weight+=f.weight
      capped+=Number(f.protected)
      changed+=Number(f.base!==reply.action)
    }
    f.observed=completed
    f.trust=trust
    return reply
  }})
  return {...agent,stats(){
    const a=agent.stats()
    a.kind='bayes'
    a.max_weight=.85*.93
    a.changed=changed
    Object.assign(a.signals,{count,capped,weight,changed})
    return a
  }}
}

export function bayesLineup(options){
  const book=new Book()
  const local=options===undefined
  let table=book.begin({hand:1,roster:local?fixed:options.roster})
  const worker=engineFusion()
  let closed=false
  const active=()=>{check(!closed,'table closed');return table}
  const players=fixed.map((_,seat)=>controlled(seat,active,worker))
  return {
    players,
    profiles(observer){
      check(Number.isInteger(observer)&&observer>=0&&observer<9,'unknown observer')
      return fixed.map((_,i)=>i===observer?null:active().profile(i))
    },
    complete(receipt,nextRoster){
      check(!local||nextRoster===undefined,'cannot replace fixed practice seats')
      check(receipt.sequence===book.completed+1,'unexpected hand')
      const roster=local?fixed:bindings(receipt.sequence+1,nextRoster)
      active().commit(receipt)
      // The native adapter validates sequence and tracks its own audit
      // counters. Its raw seat histories never enter the engine request.
      for(const p of players)p.observe(receipt)
      table=book.begin({hand:book.completed+1,roster})
    },
    close(){
      if(closed)return
      closed=true
      for(const p of players)p.close()
      worker.close()
    }
  }
}
