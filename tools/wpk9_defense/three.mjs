// Independent development diagnostic on all three-way rivers checked
// twice to the last seat. Only a closed public prefix enters the observer.
// Nothing from an official trial is scored or used to select the positions.
import {execFileSync} from 'node:child_process'
import {join,resolve} from 'node:path'
import {existsSync,readFileSync} from 'node:fs'
import {root,sha,sum,hashFile,check,freeze,read} from '../wpk9/config.mjs'
import {blocks} from '../wpk9/run.mjs'
import {Worker} from '../wepoker9_worker.mjs'
import {rules,snapshot} from '../wpk9_v2/engine.mjs'
import {engineFusion,memory,policies} from '../wpk9_fusion/controller.mjs'
import {selectedResponse,components,weights,dir} from '../wpk9_fusion/pilot.mjs'
import {countEvents} from '../wpk9_session/controller.mjs'

const planFile=join(dir,'three.plan.json'),outFile=join(dir,'three.json')
const app=join(root,'build/wpk2_three'),model=join(root,weights)
const groups=['R','Swaps','Peers','Past','Attack']
const names=['base','raw','protected']
const settings=(executable=hashFile(app))=>({
  format:'wpk9-three-river-1',start:11,groups,reference:'plain',seed:74386027,
  rule:'All 56 pilot public three-way rivers checked twice to the last player, bet available. Fold or call only after a wager.',
  pilot:hashFile(join(dir,'pilot.json')),inputs:components(false).source,
  source:hashFile(import.meta.filename),binary:executable,
  tree:Object.fromEntries(['tools/wpk9_defense/three.cpp','src/multi_betting.cpp','src/multi_settlement.cpp',
    'include/multi/pots.hpp','tools/wpk9_session/public.cpp'].map(f=>[f,hashFile(join(root,f))]))})
function clean({button,stack,actions}){
  return {button,stack,actions,op:'complete'}
}
async function prior(earlier,seat,reader,mem){
  let state
  for(let first=0;first<earlier.length;first+=24){
    const events=[]
    for(const q of earlier.slice(first,first+24)){
      const record=countEvents(await reader.request(clean(q)))
      record[seat]=null
      events.push(record)
    }
    state=await mem.request({op:'update',seat,first,events})
  }
  check(state.completed===earlier.length&&state.seat===seat,'history length')
  return {completed:state.completed,trust:state.strength,counts:state.counts}
}
async function fixture(reader,mem){
  const examples=readFileSync(join(dir,'../examples/session.jsonl'),'utf8')
    .trim().split('\n').map(JSON.parse).slice(1,-1)
  const view={seat:2,button:2,board:'2sQc3c9hKh',stack:[600,600,600,34,73,600,600,600,600],
    actions:[...[5,6,7,8,0,1].map(s=>[s,'f']),[2,'c'],[3,'c'],[4,'x'],
      ...[3,4,2,3,4,2,3,4].map(s=>[s,'x'])]}
  return {label:'example',block:0,rotation:0,pot:45,view,...await prior(examples,2,reader,mem)}
}
async function generate(input,smoke){
  const reader=new Worker({binary:join(root,'build/wpk2_public'),timeoutMs:1500})
  const mem=memory()
  try{
    if(smoke)return [await fixture(reader,mem)]
    const plan=read(join(input,'plan.json')),hashes=[],list=[]
    const design=read(join(dir,'pilot.plan.json'))
    check(sha(plan.config)===sha(design.config)&&sha(plan.extension)===sha(components()),'unknown inputs')
    for(const block of blocks(input,plan)){
      hashes.push(sha(block))
      for(const p of block.panels)for(const game of p.results.plain){
        const seat=(2+game.rot)%9
        for(let i=10;i<game.ledger.length;++i){
          const hand=game.ledger[i]
          const k=hand.turns.findIndex(t=>t.street==='river')
          if(k<0||hand.turns[k].live!==3)continue
          const publicly=await reader.request(clean(hand.request))
          const line=publicly.actions
          const [a,j]=line.map((t,index)=>[t,index]).filter(([t])=>t.seat===seat)[k]
          check(a.street===3&&a.action===hand.turns[k].action,'wrong public turn')
          if(!a.can_raise||line[j-2].street!==3||line[j-3].street===3||
             line[j-1].action!=='x'||line[j-2].action!=='x')continue
          const earlier=game.ledger.slice(0,i).map(h=>h.request)
          const {button,stack,actions,board}=hand.request
          const view={seat,button,stack,actions:actions.slice(0,j),board}
          list.push({label:p.label,block:block.index,rotation:game.rot,pot:a.pot,view,
            ...await prior(earlier,seat,reader,mem)})
        }
      }
    }
    check(sha(hashes)===read(join(dir,'pilot.json')).records&&list.length===56,'pilot scope mismatch')
    return list
  }finally{reader.close();mem.close()}
}
const fullDeck=[...'cdhs'].flatMap(s=>[...'23456789TJQKA'].map(t=>t+s))
async function solve(q,mode,solver,negative=false){
  const {view,trust,counts,completed}=q
  const hands=fullDeck.filter(x=>!view.board.includes(x))
  check(hands.length===47,'bad board')
  const rows=[]
  for(const [i,a] of hands.entries())for(const b of hands.slice(i+1)){
    const hole=a+b
    const ask=snapshot({...rules[0],...view,hole,seed:74386027})
    delete ask.continuation
    const r=await solver.request({...ask,op:'fusion',policy:policies.indexOf(mode),counts,trust,completed})
    const f=r.fusion
    check(!r.limited&&r.actor===view.seat&&r.pot===q.pot&&
      f.tv<=f.tvBudget+1.e-6&&f.cost<=f.costBudget+1.e-5&&f.weight>=0&&
      f.weight<=f.confidence+1.e-7,'incomplete bounded result')
    rows.push([hole,r.actions,f.reference,f.response,r.prob,f.weight,f.protected])
  }
  const call=payload=>JSON.parse(execFileSync(app,[model],{timeout:135000,encoding:'utf8',
    stdio:['pipe','pipe','pipe'],input:JSON.stringify(payload)}))
  if(negative){
    for(const mutate of [v=>v.view.hole='AhAs',v=>v.view.actions.pop(),v=>v.rows.pop(),
      v=>v.rows[1]=v.rows[0],v=>v.rows[0][4][0]=2,v=>v.rows[0][1][0]='f']){
      const test=structuredClone({view,rows})
      mutate(test)
      let failed=false
      try{call(test)}catch(e){failed=e.status===1}
      check(failed,'accepted malformed river')
    }
  }
  return {...q,probabilities:sha(rows),out:call({view,rows})}
}

function summarize(rows){
  const mean=fn=>sum(rows.map(fn))/rows.length
  const stats={roots:rows.length,weight:mean(r=>r.out.weight),
    tv:mean(r=>r.out.tv),rawTv:mean(r=>r.out.rawTv)}
  for(const k of names){
    const get=r=>r.out.policies[k]
    const before=r=>r.out.policies.base
    const worst=u=>Math.min(...u.against)
    stats[k]={bet:mean(r=>get(r).bet),pay:mean(r=>get(r).expected[0]/6),
      against:mean(r=>worst(get(r))/6),change:mean(r=>(worst(get(r))-worst(before(r)))/6),
      better:rows.filter(r=>worst(get(r))-worst(before(r))>6.e-6).length,
      worse:rows.filter(r=>worst(get(r))-worst(before(r))< -6.e-6).length,
      nashConv:mean(r=>get(r).nashConv/6),gains:[0,1,2].map(i=>mean(r=>get(r).gain[i]/6))}
  }
  return stats
}
function verify(x,smoke=false){
  const {rows}=x
  const d=read(join(dir,'pilot.json'))
  const current=settings(x.design.binary)
  check(sha(x.design)===sha(current)&&/^[a-f0-9]{64}$/.test(x.design.binary)&&
    (smoke||sha(read(planFile))===sha(x.design)&&x.mode===selectedResponse()&&x.records===d.records)&&
    rows.length===(smoke?1:56),'wrong scope')
  const all=new Set()
  const close=(a,b)=>Math.abs(a-b)<1.e-5
  for(const q of rows){
    const {out,view,rotation,completed}=q
    const key=[q.block,q.label,rotation,completed].join('/')
    check(!all.has(key)&&q.block>=0&&q.block<16&&rotation>=0&&rotation<9&&
      (smoke||groups.includes(q.label)),'unknown or repeated case')
    all.add(key)
    check(out.hands===1081&&out.assignments===1081*990*903&&out.pot===q.pot&&out.actions>=2&&
      out.actions<=5&&view.seat===(rotation+2)%9&&view.stack.length===9&&
      Object.keys(view).sort().join()==='actions,board,button,seat,stack'&&
      completed>=10&&completed<100&&view.board.length===10&&q.counts.length===9&&q.trust.length===9&&
      q.trust[view.seat]===0&&q.counts[view.seat].every(n=>n===0)&&
      /^[a-f0-9]{64}$/.test(q.probabilities),'unmatched public root')
    const p=view.actions
    check(out.seats.join()===[view.seat,p.at(-2)[0],p.at(-1)[0]].join()&&p.at(-1)[1]==='x'&&
      p.at(-2)[1]==='x'&&new Set(out.seats).size===3,'seat order mismatch')
    for(const k of ['rawTv','tv','weight','normalizer'])
      check(out[k]>=0&&out[k]<=1+1e-6,'invalid adjustment')
    check(out.normalizer>0&&out.tv<=Math.min(out.weight,out.rawTv)+1.e-6,'unexpected movement')
    for(const k of names){
      const u=out.policies[k]
      check(u.expected.length===3&&u.best.length===3&&u.against.length===2&&u.gain.length===3&&
        close(sum(u.expected)+u.fee,q.pot)&&u.fee>=0&&u.fee<=18.000001&&
        u.gain.every((a,i)=>a>=-1.e-6&&close(a,u.best[i]-u.expected[i]))&&
        close(sum(u.gain),u.nashConv)&&close(u.best[0],out.policies.base.best[0])&&
        u.against.every(v=>Number.isFinite(v)&&v>=-view.stack[view.seat]&&v<=sum(view.stack))&&
        u.bet>=0&&u.bet<=1.000001,'invalid unilateral gain')
    }
  }
  check(sha(x.summary)===sha(summarize(rows)),'summary mismatch')
  console.log('PASS',rows.length,'three-way public roots',rows.length*1081,'distributions',x.mode)
}
async function run(input,cache,smoke=false){
  const design=settings()
  if(!smoke)check(sha(design)===sha(read(planFile)),'changed plan')
  const mode=selectedResponse(),records=read(join(dir,'pilot.json')).records
  const jobs=await generate(input,smoke),rows=[],solver=engineFusion()
  const id=sha({design,mode,records,jobs})
  try{
    for(const [i,q] of jobs.entries()){
      const path=join(cache,'case-'+i+'.json')
      if(!existsSync(path))freeze(path,{id,row:await solve(q,mode,solver,smoke)})
      const {id:ref,row}=read(path)
      const {out,probabilities,...prompt}=row
      check(ref===id&&sha(prompt)===sha(q),'unmatched cache')
      rows.push(row)
      console.log(new Date().toISOString(),'three',(i+1)+'/'+jobs.length)
    }
  }finally{solver.close()}
  const report={design,mode,records,rows,summary:summarize(rows)}
  verify(report,smoke)
  if(!smoke)freeze(outFile,report)
}
async function replay(){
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
  console.log('PASS regenerated probabilities and unilateral payoffs')
}
const [op,dest,cache]=process.argv.slice(2)
if(op==='plan')freeze(planFile,settings())
else if(op==='verify')verify(read(outFile))
else if(op==='replay')await replay()
else if(op==='run'&&dest&&cache)await run(resolve(dest),resolve(cache))
else if(op==='smoke'&&dest)await run(null,resolve(dest),true)
else throw Error('three.mjs plan | verify | replay | smoke CACHE | run MATCH CACHE')

