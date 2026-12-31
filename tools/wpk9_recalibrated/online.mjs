// Offline follow-up. Reuse the frozen native engine and its direct risk
// envelope. Only the two first-action rates come from the expert mixture.
import {join} from 'node:path'
import {root,check} from '../wpk9/config.mjs'
import {assets} from '../wpk9_combined/controller.mjs'
import {loadRoom,roomOf} from '../wpk9_v2/engine.mjs'
import {Worker,decisionInput} from '../wepoker9_worker.mjs'
import {HybridBook} from '../wpk9_hybrid/belief.mjs'
import {bindings} from '../wpk9_bayes/model.mjs'
import {encode} from './filter.mjs'
import {OnlineFilter} from './mixture.mjs'

const fixed=Array.from({length:9},(_,i)=>'local-member-'+i)
export class OnlineBook{
  #belief=new HybridBook('initiative')
  #filters=new Map()
  get completed(){return this.#belief.completed}
  begin({hand,roster}){
    const ids=bindings(hand,roster),view=this.#belief.begin({hand,roster:ids})
    const members=ids.map(id=>this.#filters.get(id)??new OnlineFilter())
    const cache=[]
    const project=q=>{
      const base=view.project(q)
      const forecast=members.map((filter,i)=>{
        if(!base.trust[i])return [0,0,0]
        const {paid,raise}=cache[i]??=filter.forecast(hand)
        return [paid,raise,0] // direct mode ignores the reserve term
      })
      return {...base,forecast,reserve:false}
    }
    const commit=receipt=>{
      const events=encode(receipt)
      view.commit(receipt)
      for(const [i,id] of ids.entries())if(id!==null){
        members[i].update(hand,events[i])
        this.#filters.delete(id)
        this.#filters.set(id,members[i])
      }
      while(this.#filters.size>128)this.#filters.delete(this.#filters.keys().next().value)
    }
    return Object.freeze({project,commit})
  }
}
export function onlineSeat(seat){
  check(Number.isInteger(seat)&&seat>=0&&seat<9,'invalid seat')
  const book=new OnlineBook(),dir=join(root,'versions/wpk9-v2')
  const env=Object.fromEntries(Object.keys(process.env).map(k=>[k,undefined]))
  env.WPK9_PREFLOP_FILE=loadRoom(0).file
  env.WPK9_HISTORY_FILE=join(dir,'history/history.wph')
  env.WPK9_TABLE_FILE=join(dir,'table/table.wpt')
  env.WPK9_TABLE_PRICING=JSON.stringify(assets('full').pricing)
  const worker=new Worker({binary:join(root,'build/wpk2_recalibrated'),env,timeoutMs:2630})
  let table=book.begin({hand:1,roster:fixed}),pending=false,closed=false
  const stats={decisions:0,changed:0,fallbacks:0}
  return {
    async decide(input,legal){
      const q=decisionInput(input)
      check(!closed&&!pending&&q.seat===seat&&roomOf(q)===0&&q.budget_ms<=2400&&
        (!q.continuation||q.continuation==='blueprint'),'wrong online query')
      delete q.continuation
      const {correction,...snapshot}=table.project(q)
      pending=true
      try{
        const r=await worker.request({...q,op:'recalibrated',...snapshot})
        const f=r.fusion
        check(r.actor===seat&&r.call===legal.call&&r.actions.includes(r.action)&&
          f.weight>=0&&f.weight<=.93*f.confidence+1e-6&&f.riskScale===1&&
          f.tv<=f.tvBudget+1e-6&&f.cost<=f.costBudget+1e-5&&
          r.prob.every((p,i)=>p>=0&&p<=1&&Math.abs(p-((1-f.weight)*f.reference[i]+f.weight*f.response[i]))<1e-6)&&
          Math.abs(r.prob.reduce((s,p)=>s+p,0)-1)<1e-6,'invalid online response')
        f.observed=book.completed
        f.correction=correction
        stats.decisions++
        stats.changed+=Number(f.base!==r.action)
        return r
      }finally{pending=false}
    },
    observe(receipt){
      check(!closed&&!pending&&receipt.sequence===book.completed+1,'invalid online receipt')
      table.commit(receipt)
      table=book.begin({hand:book.completed+1,roster:fixed})
    },
    stats(){return {...stats,hands:book.completed}},
    close(){if(!closed)worker.close();closed=true}
  }
}

