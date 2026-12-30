// Local policy comparison at the *same* closing decisions, on the fixed
// mentor trajectory. Actual hidden cards are used by the scoring process
// only after both methods have returned a policy from the public projection.
import {join,resolve} from 'node:path'
import {createHash} from 'node:crypto'
import {root,read,check,freeze,sha,hashFile,normalize,sum} from '../wpk9/config.mjs'
import {blocks} from '../wpk9/run.mjs'
import {adjust} from '../wpk9/play.mjs'
import {Worker} from '../wepoker9_worker.mjs'
import {blockMean,critical} from '../wepoker9_rating.mjs'
import {pack,evaluate} from '../wpk9_v2/runouts.mjs'
import {loadRoom,rules} from '../wpk9_v2/engine.mjs'

const v=join(root,'versions/wpk9-v2')
const cfg=normalize(read(join(v,'config/precision.json')))
const {spec,file}=loadRoom(0)
const seats=Array.from({length:9},(_,i)=>i)
const numeric=['n','pre','flop','changed','before','after','pure','value','realized','squared','squaredNew','abs','absNew','runouts']
const empty=()=>Object.fromEntries(numeric.map(k=>[k,0]))
function drawSeed(b,seq,hero,street,n){
  const stream=JSON.stringify(['wpk9.v1',cfg.phase,b])
  const address=JSON.stringify([stream,cfg.seed,'search',seq,hero,street,n])
  return createHash('sha256').update(address).update('0').digest().readUInt32LE(0)&0x7fffffff
}
function summarize(scores){
  check(scores.length===cfg.blocks&&cfg.hands===100,'incomplete decision panels')
  const totals=empty()
  for(const row of scores){
    for(const k of numeric){
      check(Number.isFinite(row[k]),'bad block score')
      totals[k]+=row[k]
    }
    check(row.n===row.pre+row.flop&&row.changed<=row.n&&row.before<=row.n&&row.after<=row.n&&
      row.runouts===row.pre*278256+row.flop*465,'bad counts or runouts')
  }
  check(totals.n>0,'no comparable all-ins')
  const diff=k=>blockMean(scores.map(x=>x[k]/(6*cfg.rotations)),critical(scores.length-1,.025))
  return {totals,value:diff('value'),realized:diff('realized'),pure:diff('pure'),
    rmse:[totals.squared,totals.squaredNew].map(x=>Math.sqrt(x/totals.n)/6),
    mae:[totals.abs,totals.absNew].map(x=>x/(6*totals.n))}
}

function record(row,pair,r){
  const [street,n,total,actual]=r
  check(street===pair.street&&n===[278256,465][street]&&actual===pair.actual,'wrong counterfactual')
  const call=total/n+pair.paid
  const {mentor,integrated}=pair
  ++row.n
  ++row[street?'flop':'pre']
  row.runouts+=n
  row.changed+=Number(mentor.called!==integrated.called)
  row.before+=mentor.called
  row.after+=integrated.called
  row.value+=call*(integrated.mass-mentor.mass)
  row.realized+=call*(integrated.called-mentor.called)
  row.pure+=call*(Number(integrated.ev>0)-mentor.mass)
  row.squared+=(mentor.ev-call)**2
  row.squaredNew+=(integrated.ev-call)**2
  row.abs+=Math.abs(mentor.ev-call)
  row.absNew+=Math.abs(integrated.ev-call)
}
async function extract(runtime,b,p){
  const batch=[],pairs=[]
  const rows=p.results.mentor
  const decks=Array.from({length:cfg.hands},(_,i)=>pack(cfg,b.index,i))
  const stamp=createHash('sha256').update(decks.join('')).digest('hex')
  let dominated=0
  for(const row of rows){
    check(row.cards===stamp,'new deal')
    const hero=(2+row.rot)%9
    for(const [i,e] of row.ledger.entries()){
      const q=e.request
      const last=e.turns.at(-1)
      if(!last||last.live!==2||!['pre','flop'].includes(last.street)||
         !['c','f'].includes(last.action)||q.actions.at(-1)?.[0]!==hero)continue
      const original=await runtime.dealer.request(q)
      const z=original.actions.at(-1)
      check(z.seat===hero&&z.street===(last.street==='flop'?1:0)&&z.action===last.action&&
        z.call>0&&sha(original.net)===sha(e.net),'incorrect decision history')
      const actions=q.actions.slice(0,-1)
      const live=seats.filter(k=>!actions.some(([s,a])=>s===k&&a==='f'))
      const rival=live.find(x=>x!==hero)
      check(live.includes(hero)&&live.length===2,'expected one remaining rival')
      const paid=original.paid[hero]-(z.action==='c'?z.call:0)
      if(q.stack[hero]-paid>z.call&&q.stack[rival]>original.paid[rival]+original.returned[rival])continue
      const index=e.turns.filter(t=>t.street===last.street).length-1
      const seed=drawSeed(b.index,i+1,hero,z.street,index)
      const deck=decks[i]
      const board=q.board.slice(0,z.street?6:0)
      check(deck.slice(36).startsWith(board)&&!last.fallback&&!last.limited,'invalid source')
      const view={...rules[0],op:'decide',seat:hero,button:q.button,stack:q.stack,
        actions,board,hole:deck.slice(4*hero,4*hero+4),seed,budget_ms:cfg.budget_ms,
        iterations:cfg.iterations,continuation:'blueprint'}
      const pair={paid,street:z.street}
      for(const id of ['mentor','integrated']){
        const a=await runtime[id].request(view)
        check(!a.limited&&a.pot===z.pot&&a.call===z.call&&!a.raise_to,'unavailable decision')
        const action=adjust(a,undefined,seed/2**31)
        if(id==='mentor')check(action===z.action,'mentor failed replay')
        if(a.call_dominated)continue
        check(a.search&&a.search.enumeration===(id==='integrated')&&a.actions.join(',')==='c,f',
          'wrong terminal solver')
        pair[id]={called:Number(action==='c'),mass:a.prob[0],ev:a.search.payoff_chips[0]}
      }
      if(!pair.mentor||!pair.integrated){
        check(!pair.mentor&&!pair.integrated,'dominance mismatch')
        dominated++
        continue
      }
      // Both actions are locked. Score the alternative of calling on the
      // recorded deal, with every actual mucked card removed from the deck.
      const call={...q,board:deck.slice(36),actions:[...actions,[hero,'c']],
        show:seats.map(k=>live.includes(k)?deck.slice(4*k,4*k+4):null)}
      const receipt=await runtime.dealer.request(call)
      pair.actual=receipt.net[hero]
      check((z.action==='c'?pair.actual:-paid)===e.net[hero],'inconsistent hero balance')
      batch.push([0,hero,q.button,q.stack,call.actions,deck,pair.actual,receipt.fee])
      pairs.push(pair)
    }
  }
  const replies=evaluate(batch),s=empty()
  check(replies.length===batch.length&&replies.every(Boolean),'missing terminal evaluation')
  for(const [i,r] of replies.entries())record(s,pairs[i],r)
  return {...s,dominated}
}
async function analyze(dir,summary){
  const plan=read(join(dir,'plan.json'))
  check(sha(plan.config)===sha(cfg)&&summary.plan===sha(plan)&&summary.id==='precision'&&
    summary.integrator===hashFile(join(root,cfg.arms.integrated.binary))&&
    cfg.arms.mentor.weights===cfg.arms.integrated.weights&&plan.inputs.sources[cfg.arms.mentor.weights]===spec.sha256,
    'wrong precision experiment')
  const env={WPK9_PREFLOP_FILE:file}
  const runtime={dealer:new Worker(),mentor:new Worker({binary:join(root,cfg.arms.mentor.binary),env}),
    integrated:new Worker({binary:join(root,cfg.arms.integrated.binary),env})}
  const commits=[]
  const panels=Object.fromEntries(cfg.lineups.map(k=>[k,[]]))
  try{
    for(const b of blocks(dir,plan)){
      commits.push(sha(b))
      for(const p of b.panels)panels[p.label].push(await extract(runtime,b,p))
      console.log(new Date().toISOString(),'closing',b.index+1+'/'+cfg.blocks)
    }
  }finally{for(const w of Object.values(runtime))w.close()}
  check(sha(commits)===summary.records,'changed ledgers')
  return {format:'wpk2-terminal-1',records:summary.records,weights:spec.sha256,table:summary.table,
    panels:cfg.lineups.map(label=>({label,blocks:panels[label],...summarize(panels[label])}))}
}
const [mode,path]=process.argv.slice(2)
const out=join(v,'precision/paired.json')
const report=read(join(v,'evidence/precision.json'))
if(mode==='capture'&&path)freeze(out,await analyze(resolve(path),report))
else check(mode==='verify'&&!path,'audit.mjs capture RUN | verify')
const saved=read(out)
check(saved.format==='wpk2-terminal-1'&&saved.table===hashFile(join(v,'precision/preflop.wpo'))&&
  saved.records===report.records&&saved.weights===spec.sha256&&saved.panels.length===cfg.lineups.length,
  'changed audit')
for(const [i,p] of saved.panels.entries()){
  const {blocks:rows,label,...values}=p
  check(label===cfg.lineups[i]&&sha(values)===sha(summarize(rows)),'mismatched decisions')
  console.log(label,values.totals.n,values.totals.changed,values.value.mean,values.rmse)
}
