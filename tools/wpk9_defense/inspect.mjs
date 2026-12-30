// Local vulnerability diagnostic. Reuse only the development pilot's plain
// trajectory, including the same closed public history for all 1,081 hands.
// No actual hole cards, results or official evaluation games enter the solver.
import {execFileSync} from 'node:child_process'
import {join,resolve} from 'node:path'
import {existsSync} from 'node:fs'
import {root,sha,sum,hashFile,check,freeze,read} from '../wpk9/config.mjs'
import {blocks} from '../wpk9/run.mjs'
import {Worker} from '../wepoker9_worker.mjs'
import {rules,snapshot} from '../wpk9_v2/engine.mjs'
import {engineFusion,memory,policies} from '../wpk9_fusion/controller.mjs'
import {selectedResponse,components,weights,dir} from '../wpk9_fusion/pilot.mjs'
import {countEvents} from '../wpk9_session/controller.mjs'

const planFile=join(dir,'defense.plan.json'),outFile=join(dir,'defense.json')
const app=join(root,'build/wpk2_bracket'),model=join(root,weights)
const groups=['R','Swaps','Peers','Past','Attack']
const names=['base','raw','protected']
const settings=()=>({
  format:'wpk9-public-defense-1',start:11,groups,reference:'plain',seed:91741121,cycles:192,
  rule:'First two-player river decision admitting a raise, in saved rotation order. One per block per group.',
  pilot:hashFile(join(dir,'pilot.plan.json')),
  inputs:components(false).source,source:hashFile(import.meta.filename),
  tree:Object.fromEntries(['tools/wpk9_defense/bracket.cpp','include/wpk9_river/public.hpp',
    'include/wpk9_river/solver.hpp'].map(f=>[f,hashFile(join(root,f))]))})
function anonymize(row){
  const {button,stack,actions}=row.request
  return {button,stack,actions,op:'complete'}
}
async function extract(b,p,reader,mem){
  for(const game of p.results.plain){
    const seat=(2+game.rot)%9
    for(let i=10;i<game.ledger.length;++i){
      const hand=game.ledger[i]
      const step=hand.turns.findIndex(t=>t.street==='river'&&t.live===2)
      if(step<0)continue
      const receipt=await reader.request(anonymize(hand))
      const [a,index]=receipt.actions.map((event,j)=>[event,j]).filter(([k])=>k.seat===seat)[step]
      check(a.street===3&&a.action===hand.turns[step].action,'public snapshot mismatch')
      if(!a.can_raise)continue
      let state
      for(let first=0;first<i;first+=24){
        const events=[]
        for(const row of game.ledger.slice(first,Math.min(i,first+24))){
          const count=countEvents(await reader.request(anonymize(row)))
          count[seat]=null
          events.push(count)
        }
        state=await mem.request({op:'update',seat,first,events})
      }
      const {button,stack,actions,board}=hand.request
      check(state.completed===i&&board.length===10,'missing history or board')
      const view={seat,button,stack,board,actions:actions.slice(0,index)}
      return {label:p.label,block:b.index,rotation:game.rot,completed:i,pot:a.pot,view,
        trust:state.strength,counts:state.counts}
    }
  }
  throw Error('no matching river in '+b.index+' '+p.label)
}
const fullDeck=[...'cdhs'].flatMap(s=>[...'23456789TJQKA'].map(t=>t+s))
async function solve(q,mode,solver){
  const {view,trust,counts,completed}=q
  const hands=fullDeck.filter(x=>!view.board.includes(x))
  check(hands.length===47,'bad board')
  const rows=[]
  for(const [i,a] of hands.entries())for(const b of hands.slice(i+1)){
    const hole=a+b
    const ask=snapshot({...rules[0],...view,hole,seed:91741121})
    delete ask.continuation
    const r=await solver.request({...ask,op:'fusion',policy:policies.indexOf(mode),counts,trust,completed})
    const f=r.fusion
    check(!r.limited&&r.actor===view.seat&&r.pot===q.pot&&
      f.tv<=f.tvBudget+1.e-6&&f.cost<=f.costBudget+1.e-5&&f.weight>=0&&
      f.weight<=f.confidence+1.e-7,'incomplete bounded result')
    rows.push([hole,r.actions,f.reference,f.response,r.prob,f.weight,f.protected])
  }
  const out=JSON.parse(execFileSync(app,[model],{timeout:145000,encoding:'utf8',
    input:JSON.stringify({view,rows})}))
  return {...q,probabilities:sha(rows),out}
}
async function generate(input,smoke){
  const plan=read(join(input,'plan.json')),hashes=[],list=[]
  const first=read(join(dir,'pilot.plan.json'))
  if(!smoke)check(sha(plan.config)===sha(first.config)&&sha(plan.extension)===sha(components()),
    'different pilot data')
  const reader=new Worker({binary:join(root,'build/wpk2_public'),timeoutMs:1500})
  const mem=memory()
  try{
    for(const b of blocks(input,plan)){
      hashes.push(sha(b))
      for(const p of b.panels){
        list.push(await extract(b,p,reader,mem))
        if(smoke)return list
      }
    }
  }finally{reader.close();mem.close()}
  check(sha(hashes)===read(join(dir,'pilot.json')).records,'different ledger')
  return list
}
function summarize(rows,smoke=false){
  const bins=smoke?[['smoke',rows]]:[['all',rows],...groups.map(k=>[k,rows.filter(q=>q.label===k)])]
  const dict={}
  for(const [name,all] of bins){
    const mean=f=>sum(all.map(f))/all.length
    const stats={roots:all.length,reduced:all.filter(q=>q.out.capped>0).length,
      weight:mean(q=>q.out.weight),rawTv:mean(q=>q.out.rawTv),
      protectedTv:mean(q=>q.out.protectedTv),capped:mean(q=>q.out.capped)}
    for(const s of ['pressure','mixture']){
      const compare=(a,b)=>{
        const get=q=>q.out.cases[s]
        const low=q=>(get(q)[a].lower-get(q)[b].upper)/6
        const high=q=>(get(q)[a].upper-get(q)[b].lower)/6
        return {lower:mean(low),upper:mean(high),
          better:all.filter(q=>low(q)>1.e-6).length,worse:all.filter(q=>high(q)<-1.e-6).length}
      }
      stats[s]={rawVsBase:compare('raw','base'),vsBase:compare('protected','base'),
        vsRaw:compare('protected','raw'),freeVsProtected:compare('free','protected')}
    }
    dict[name]=stats
  }
  return dict
}
function verify(x,smoke=false){
  const {rows}=x
  check(sha(x.design)===sha(settings())&&/^[a-f0-9]{64}$/.test(x.executable)&&
    (smoke||sha(read(planFile))===sha(x.design)&&x.mode===selectedResponse()&&
    x.records===read(join(dir,'pilot.json')).records)&&rows.length===(smoke?1:80),
    'wrong scope')
  for(const [i,q] of rows.entries()){
    const {out,view,rotation,completed}=q
    check(out.hands===1081&&out.cycles===192&&out.pot===q.pot&&out.nodes>0&&q.label===groups[i%5]&&
      q.block===Math.floor(i/5)&&view.seat===(rotation+2)%9&&view.stack.length===9&&
      Object.keys(view).sort().join()==='actions,board,button,seat,stack'&&
      completed>=10&&completed<100&&view.board.length===10&&q.counts.length===9&&q.trust.length===9&&
      q.trust[view.seat]===0&&q.counts[view.seat].every(n=>n===0)&&
      /^[a-f0-9]{64}$/.test(q.probabilities),'unmatched public root')
    for(const k of ['rawTv','protectedTv','weight','capped'])
      check(out[k]>=0&&out[k]<1+1e-6,'invalid adjustment')
    check(out.protectedTv<=Math.min(out.weight,out.rawTv)+1.e-6,'unexpected movement')
    for(const scenario of ['pressure','mixture']){
      const cell=out.cases[scenario],r=scenario==='pressure'?1:.5
      for(const k of ['free',...names]){
        const a=cell[k]
        check(Math.abs(a.lower-r*a.defense-(1-r)*a.modeled)<1e-6&&
          a.lower<=a.expected+1e-6&&a.expected<=a.upper+1e-6&&a.lower<=cell.free.upper+1e-6,
          'invalid conditional bracket')
      }
    }
  }
  check(sha(x.summary)===sha(summarize(rows,smoke)),'summary mismatch')
  console.log('PASS',rows.length,'public roots',rows.length*1081,'distributions',x.mode)
}
async function run(input,cache,smoke=false){
  const design=settings(),executable=hashFile(app)
  if(!smoke)check(sha(design)===sha(read(planFile)),'changed plan')
  const mode=smoke?'balanced':selectedResponse()
  const records=smoke?null:read(join(dir,'pilot.json')).records
  const jobs=await generate(input,smoke),rows=[],solver=engineFusion()
  const id=sha({design,mode,records,jobs,executable})
  try{
    for(const [i,q] of jobs.entries()){
      const path=join(cache,'case-'+i+'.json')
      if(!existsSync(path))freeze(path,{id,row:await solve(q,mode,solver)})
      const {id:ref,row}=read(path)
      const {out,probabilities,...prompt}=row
      check(ref===id&&sha(prompt)===sha(q),'unmatched cache')
      rows.push(row)
      console.log(new Date().toISOString(),'defense',(i+1)+'/'+jobs.length)
    }
  }finally{solver.close()}
  const report={design,mode,records,executable,rows,summary:summarize(rows,smoke)}
  verify(report,smoke)
  if(!smoke)freeze(outFile,report)
}
async function reproduce(){
  const r=read(outFile)
  verify(r)
  const solver=engineFusion()
  try{
    for(const [i,row] of r.rows.entries()){
      const {out,probabilities,...prompt}=row
      const next=await solve(prompt,r.mode,solver)
      check(sha(row)===sha(next),'different distributions at '+i)
    }
  }finally{solver.close()}
  console.log('PASS all public game distributions and brackets')
}
const [op,dest,cache]=process.argv.slice(2)
if(op==='plan')freeze(planFile,settings())
else if(op==='verify')verify(read(outFile))
else if(op==='replay')await reproduce()
else if(['smoke','run'].includes(op)&&dest&&cache)await run(resolve(dest),resolve(cache),op==='smoke')
else throw Error('inspect.mjs plan | verify | replay | smoke MATCH CACHE | run MATCH CACHE')
