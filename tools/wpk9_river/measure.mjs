// For each block/lineup, the first two-player river decision admitting a
// raise. Do not condition the sample on either player's cards or profit.
import {execFileSync} from 'node:child_process'
import {join,resolve} from 'node:path'
import {existsSync,mkdirSync} from 'node:fs'
import {root,read,check,normalize,sha,hashFile,freeze,sum} from '../wpk9/config.mjs'
import {blocks} from '../wpk9/run.mjs'
import {Worker} from '../wepoker9_worker.mjs'
const base=join(root,'versions/wpk9-v2')
const plan=normalize(read(join(base,'config/river.json')))
const trial=join(base,'evidence/river.json')
const report=join(base,'river/roots.json')
const source=['tools/wpk9_river/measure.cpp','include/wpk9_river/public.hpp','include/wpk9_river/solver.hpp']
const exe=join(root,'build/wpk2_river_measure')
const weights=join(root,plan.arms.mentor.weights)
const mean=x=>sum(x)/x.length
const near=(a,b)=>Math.abs(a-b)<1e-6

async function select(dealer,b,p){
  for(const record of p.results.mentor){
    const hero=(2+record.rot)%9
    for(const [i,entry] of record.ledger.entries()){
      const turn=entry.turns.findIndex(t=>t.street==='river'&&t.live===2)
      if(turn<0)continue
      const q=entry.request
      const receipt=await dealer.request(q)
      const [a,j]=receipt.actions.map((a,j)=>[a,j]).filter(([a])=>a.seat===hero)[turn]
      check(a.street===3&&a.action===entry.turns[turn].action&&sha(receipt.net)===sha(entry.net),
        'observation is not in the original record')
      if(!a.can_raise)continue
      const view={seat:hero,button:q.button,stack:q.stack,board:q.board,actions:q.actions.slice(0,j)}
      return {label:p.label,block:b.index,rotation:record.rot,seq:i+1,pot:a.pot,view}
    }
  }
  throw Error('no eligible river in '+b.index+'/'+p.label)
}

function summarize(rows,label){
  const v=rows.filter(x=>x.label===label)
  check(v.length===plan.blocks,'missing public games')
  const stats={label,games:v.length,policies:0,solved:0,certified:0}
  const low=[],high=[],gap=[],fit=[],worst=[],tv=[],modes=[]
  for(const [k,r] of v.entries()){
    const {out,view}=r
    check(r.block===k&&r.rotation>=0&&r.rotation<9&&r.seq>0&&r.seq<=plan.hands&&
      view.seat===(2+r.rotation)%9&&view.stack.length===9&&view.board.length===10&&
      sha(Object.keys(view).sort())===sha(['actions','board','button','seat','stack'])&&
      out.pot===r.pot&&out.hands===1081&&out.searched>=0&&out.searched<=out.hands&&
      out.tv>=0&&out.tv<=1.000001&&out.mode_change>=0&&out.mode_change<=1.000001,'invalid river measure')
    stats.policies+=out.hands
    stats.solved+=out.searched
    const {locked:l,solver:s}=out
    check(l.cycles===192&&s.cycles===64&&s.upper>=l.lower-1e-6,'inconsistent policy bounds')
    for(const a of [l,s])check(near(a.lower,(a.fit+a.defense)*.5)&&a.lower<=a.expected+1e-6&&a.expected<=a.upper+1e-6,'invalid local value interval')
    if(s.lower>l.upper+1e-6)stats.certified++
    low.push((s.lower-l.upper)/6);high.push((s.upper-l.lower)/6)
    gap.push((s.upper-s.lower)/r.pot)
    fit.push((s.fit-l.fit)/6);worst.push((s.defense-l.defense)/6)
    tv.push(out.tv);modes.push(out.mode_change)
  }
  return {...stats,lowerBB:mean(low),upperBB:mean(high),fitBB:mean(fit),defenseBB:mean(worst),
    gapFraction:mean(gap),tv:mean(tv),modeChange:mean(modes)}
}

function info(){
  const v=read(trial)
  check(v.id==='river'&&sha(v.config)===sha(plan),'different pilot')
  return {format:'wpk2-river-nodes-1',records:v.records,weights:hashFile(weights),worker:v.solver,
    source:Object.fromEntries(source.map(s=>[s,hashFile(join(root,s))]))}
}
function verify(v){
  const {rows,summary,measure,...meta}=v
  check(sha(meta)===sha(info())&&/^[a-f0-9]{64}$/.test(measure)&&
    rows.length===plan.lineups.length*plan.blocks&&
    sha(plan.lineups.map(k=>summarize(rows,k)))===sha(summary),'invalid river report')
  console.log('PASS',rows.length,'public river games',summary)
}

async function collect(dir,cache){
  const log=read(join(dir,'plan.json'))
  const meta=info()
  check(sha(log.config)===sha(plan)&&meta.weights===log.inputs.sources[plan.arms.mentor.weights]&&
    meta.worker===log.inputs.sources[plan.arms.robust.binary],'mismatched river study')
  const jobs=[],ledger=[],dealer=new Worker()
  try{
    for(const b of blocks(dir,log)){
      ledger.push(sha(b))
      for(const p of b.panels)jobs.push(await select(dealer,b,p))
    }
  }finally{dealer.close()}
  check(sha(ledger)===meta.records&&jobs.length===plan.blocks*plan.lineups.length,'wrong dealer')
  mkdirSync(cache,{recursive:true})
  const measure=hashFile(exe)
  freeze(join(cache,'inputs.json'),{meta,measure,jobs})
  const rows=[]
  for(const [i,q] of jobs.entries()){
    const path=join(cache,'game-'+i+'.json')
    if(!existsSync(path)){
      check(hashFile(exe)===measure&&hashFile(weights)===meta.weights,'changed executable or weights')
      const out=JSON.parse(execFileSync(exe,[weights],{input:JSON.stringify(q.view),timeout:190000,encoding:'utf8'}))
      freeze(path,{...q,out})
    }
    const row=read(path)
    const {out,...prompt}=row
    check(sha(prompt)===sha(q),'cached input differs')
    rows.push(row)
    console.log(new Date().toISOString(),'subgames',(i+1)+'/'+jobs.length)
  }
  const result={...meta,measure,rows,summary:plan.lineups.map(k=>summarize(rows,k))}
  verify(result)
  freeze(report,result)
}
const [op,dir,cache]=process.argv.slice(2)
if(op==='capture'&&dir&&cache)await collect(resolve(dir),resolve(cache))
else if(op==='verify')verify(read(report))
else if(op==='replay'){
  const v=read(report)
  verify(v)
  for(const row of v.rows){
    const out=JSON.parse(execFileSync(exe,[weights],{input:JSON.stringify(row.view),encoding:'utf8',timeout:190000}))
    check(sha(out)===sha(row.out),'local game changed '+row.label+'/'+row.block)
  }
}else throw Error('measure.mjs capture MATCH_DIR CACHE | verify | replay')
