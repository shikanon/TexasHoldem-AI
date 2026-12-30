// Synthetic actor-only diagnostics. No hand histories or solver values leave
// the machine. With no endpoint this validates the corpus only.
import {createHash} from 'node:crypto'
import {pathToFileURL} from 'node:url'
import {Worker} from '../wepoker9_worker.mjs'
import {createAgent,createBudget} from './index.mjs'
import {allowed,check,describe,stateFor} from './common.mjs'

const fold=n=>Array.from({length:n},(_,i)=>[i+2,'f'])
const hu=[...fold(6),[8,'r15'],[0,'f'],[1,'c']]
const three=[[2,'r15'],...fold(6).slice(1),[8,'c'],[0,'f'],[1,'c']]
const side=[[2,'r12'],[3,'r30'],...fold(6).slice(2),[8,'c'],[0,'f'],[1,'f']]
const checks=[[1,'x'],[8,'x']]
const checks3=[[1,'x'],[2,'x'],[8,'x']]
// Physical seats before rotation. In the side-pot pattern UTG is all-in
// after posting 3 and raising to 12, two others have paid 30 each.
const patterns=[
  ['utg',2,0,[]],
  ['mp',4,0,fold(2)],
  ['co',7,0,fold(5)],
  ['btn',8,0,fold(6)],
  ['sb',0,0,fold(7)],
  ['bb_limp',1,0,[...fold(6),[8,'c'],[0,'c']]],
  ['short',2,0,[],{2:45}],
  ['short_call',4,0,[[2,'r45'],[3,'f']],{4:35}],
  ['limpers',8,0,[[2,'c'],[3,'c'],...fold(6).slice(2)]],
  ['squeeze',7,0,[[2,'r15'],[3,'f'],[4,'c'],[5,'f'],[6,'f']]],
  ['flop_first',1,3,hu],
  ['flop_ip',8,3,[...hu,[1,'x']]],
  ['flop_multi',8,3,[...three,[1,'r36'],[2,'c']]],
  ['flop_side',3,3,side,{2:15}],
  ['turn_side',8,4,[...side,[3,'x'],[8,'x'],[3,'r45']],{2:15}],
  ['turn_multi',2,4,[...three,...checks3,[1,'x']]],
  ['turn_raise',1,4,[...hu,...checks,[1,'r20'],[8,'r60']]],
  ['river_multi',1,5,[...three,...checks3,...checks3]],
  ['river_bet',8,5,[...hu,...checks,...checks,[1,'r40']]],
  ['river_shove',1,5,[...hu,...checks,...checks,[1,'x'],[8,'r90']],{1:108,8:108}]
]

export function problem(i,rotation=0) {
  check(Number.isSafeInteger(i) && i>=0 && i<200,'invalid problem')
  const [name,actor,n,history,stacks={}]=patterns[i%patterns.length]
  const turn=s=>(s+Math.floor(i/patterns.length)+rotation)%9
  const stack=Array(9).fill(600)
  for (const [s,value] of Object.entries(stacks)) stack[turn(+s)]=value
  const deck=Array.from('23456789TJQKA',r=>Array.from('cdhs',s=>r+s)).flat()
  const cards=[]
  for (let j=0;j<2+n;j++) {
    const seed=createHash('sha256').update('wpk9.diagnostic.v1/'+i+'/'+j).digest().readUInt32LE()
    cards.push(deck.splice(seed%deck.length,1)[0])
  }
  const q={op:'decide',profile:'wpk9-each-1sb',mode:'flop_only',rounding:'floor',
    allocation:'proportional',button:turn(8),sb:3,bb:6,stack,seat:turn(actor),
    hole:cards.slice(0,2).join(''),board:cards.slice(2).join(''),
    actions:history.map(([s,a])=>[turn(s),a]),iterations:1,budget_ms:120,
    continuation:'blueprint',seed:i+1}
  return {name,q}
}
function increment(dict,k) { dict[k]=(dict[k]??0)+1 }
function compare(a,b) {
  const pairs=b.flatMap((r,i)=>r.fallback || a[i].fallback?[]:[r.action===a[i].action])
  return {n:pairs.length,identical:pairs.filter(Boolean).length}
}

export async function diagnose({endpoint,model,role='neutral',freeSizing=false,structured=true,
  timeoutMs=2800,maxCalls=480,maxTokens=128,temperature=0}={}) {
  if (endpoint) {
    const url=new URL(endpoint)
    check(url.protocol==='http:' && url.hostname==='127.0.0.1' && model,'diagnostics are loopback only')
  }
  const worker=new Worker(), budget=createBudget({maxCalls,maxUsd:0})
  const out={version:1,model,role,freeSizing,structured,maxTokens,temperature,timeoutMs,
    started:new Date().toISOString(),cases:[],repeats:[],rotations:[]}
  async function one(i,shift) {
    const {name,q}=problem(i,shift)
    const base=await worker.request(q)
    const [min,max]=base.raise_to??[]
    const legal={call:base.call,raise:!!base.raise_to,min,max}
    const state=stateFor(q.seat,q,legal,base)
    const row={i,name,state}
    if (!endpoint) return row
    const agent=createAgent({kind:'llm',seat:q.seat,endpoint,model,role,freeSizing,timeoutMs,
      maxTokens,temperature,budget,structured,audit:e=>(row.audit??=[]).push(e)})
    try {
      const r=await agent.decide({seat:q.seat,q,legal,base,u:.5,sequence:1})
      check(allowed(r.action,legal),'illegal executable move')
      const stats=agent.stats()
      return {...row,...r,latency_ms:stats.decision_ms.max,raw_moves:stats.raw_moves,
        raw_invalid:stats.raw_invalid,repairs:stats.repairs}
    } finally { agent.close() }
  }
  try {
    for (let i=0;i<200;i++) out.cases.push(await one(i,0))
    check(new Set(out.cases.map(x=>JSON.stringify(x.state))).size===200,'duplicate state')
    if (endpoint) for (let i=0;i<patterns.length;i++) {
      out.repeats.push(await one(i,0))
      out.rotations.push(await one(i,4))
    }
  } finally { worker.close() }
  out.budget=budget.stats()
  if (!endpoint) return out
  const summary={decisions:out.cases.length,actions:{},by_position:{},reasons:{},raw_invalid:0,
    raw_moves:0,repairs:0,executed_invalid:0,prompt_tokens:0,completion_tokens:0,
    decision_ms:describe(out.cases.map(r=>r.latency_ms)),
    repeat:compare(out.cases,out.repeats),relabel:compare(out.cases,out.rotations)}
  for (const row of out.cases) {
    increment(summary.actions,row.action[0])
    increment(summary.by_position[row.state.position]??={},row.action[0])
    if (row.fallback) increment(summary.reasons,row.fallback)
    for (const e of row.audit) {
      summary.prompt_tokens+=e.prompt_tokens??0
      summary.completion_tokens+=e.completion_tokens??0
    }
    for (const k of ['raw_invalid','raw_moves','repairs']) summary[k]+=row[k]
  }
  summary.raw_invalid_rate=summary.raw_moves?summary.raw_invalid/summary.raw_moves:null
  summary.timeout_rate=(summary.reasons.timeout??0)/summary.decisions
  out.summary=summary
  return out
}
if (process.argv[1] && import.meta.url===pathToFileURL(process.argv[1]).href) {
  console.log(JSON.stringify(await diagnose(JSON.parse(process.argv[2]??'{}'))))
}
