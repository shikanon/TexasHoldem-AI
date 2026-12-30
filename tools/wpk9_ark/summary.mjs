import {join} from 'node:path'
import {read,check,sha} from '../wpk9/config.mjs'
import {blocks} from '../wpk9/run.mjs'
import {describe} from '../wpk9_agents/common.mjs'

// A single model replaces seat 8 in the logical roster. Resolve its actual
// physical seat in each rotation before charging its share of net chips.
export function arkStats(dir){
  const plan=read(join(dir,'plan.json'))
  const {model,limits,simulation}=read(join(dir,'ark.json'))
  const table=read(join(dir,'ark-usage.json'))
  const arms={},draws=[]
  let moves=0,requests=0,input=0,output=0
  for(const block of blocks(dir,plan))for(const p of block.panels){
    draws.push(p.results.current[0].cards)
    for(const [id,rows] of Object.entries(p.results))for(const row of rows){
      const seat=Object.entries(p.roster.byId).find(([,k])=>k===limits.mode)?.[0]
      const s=(Number(seat)+row.rot)%9
      const agent=row.stats.adapters[s]
      check(agent?.kind===limits.mode&&agent.model===model&&agent.seat===s,'Ark seat mismatch')
      const a=arms[id]??={hands:0,heroChips:0,modelChips:0,decisions:0,fallbacks:0,rawInvalid:0,
        actions:{f:0,c:0,x:0,r:0},times:[]}
      a.hands+=row.ledger.length
      a.heroChips+=row.chips
      for(const hand of row.ledger)a.modelChips+=hand.net[s]
      const decisions=(row.audit??[]).filter(x=>x.s===s&&x.event.task==='decision')
      const steps=row.ledger.flatMap((h,i)=>h.request.actions.filter(x=>x[0]===s).map(x=>[i+1,x[1]]))
      check(sha(steps)===sha(decisions.map(x=>[x.sequence,x.event.action]))&&steps.length===agent.decisions,
        'Ark actions differ from settlement')
      for(const {event:e} of decisions){
        a.times.push(e.elapsed_ms)
        a.actions[e.action[0]]++
      }
      a.decisions+=agent.decisions
      a.fallbacks+=agent.fallbacks
      a.rawInvalid+=agent.raw_invalid
      moves+=agent.decisions
      requests+=agent.calls
      input+=agent.prompt_tokens
      output+=agent.completion_tokens
    }
  }
  for(const a of Object.values(arms)){
    a.latencyMs=describe(a.times)
    delete a.times
  }
  check(table.calls>=requests&&table.input>=input&&table.output>=output,'Ark accounting mismatch')
  return {model,simulation,decks:sha(draws),moves,requests,input,output,arms}
}
