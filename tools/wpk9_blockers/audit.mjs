// Re-score the *finished* history pilot at public decisions. Inference runs
// in an isolated process. The deal is reconstructed by the evaluator only.
import {join,resolve} from 'node:path'
import {createHash} from 'node:crypto'
import {mkdirSync,existsSync} from 'node:fs'
import {Worker,decisionInput} from '../wepoker9_worker.mjs'
import {critical,blockMean} from '../wepoker9_rating.mjs'
import {blocks} from '../wpk9/run.mjs'
import {root,read,check,sha,sum,hashFile,freeze} from '../wpk9/config.mjs'
import {rules} from '../wpk9_v2/engine.mjs'
import {pack} from '../wpk9_v2/runouts.mjs'
import {countEvents} from '../wpk9_history/agent.mjs'

const v=join(root,'versions/wpk9-v2')
const target=join(v,'blockers/ranges.json'), streets=['pre','flop','turn','river']
const script=()=>Object.fromEntries(['tools/wpk9_blockers/probe.cpp','tools/wpk9_blockers/audit.mjs',
  'include/wpk9_blockers/cavity.hpp','include/wpk9_field/public.hpp','include/wpk9_v2/belief.hpp',
  'tools/wpk9_history/agent.mjs','tools/wpk9_v2/runouts.mjs',
  'versions/wpk9-v2/history/history.wph','versions/wpk9-v2/models/t7pd.wpk'].map(k=>[k,hashFile(join(root,k))]))
const card=s=>13*'cdhs'.indexOf(s[1])+'23456789TJQKA'.indexOf(s[0])
const ordered=q=>q.length>0&&Math.abs(sum(q)-1)<1e-8&&q.every(p=>p>=0&&p<=1)
const empty=()=>({n:0,heads:0,raw:0,live:0,full:0,tv:0,liveHit:0,fullHit:0,
  nextN:0,nextLive:0,nextFull:0,nextTV:0,clipped:0,ms:0,maxResidual:0})
const tv=(x,y)=>sum(x.map((p,i)=>Math.abs(p-y[i])))*.5
function coverage(x,truth){
  const p=x[truth]
  // Tie at the boundary: score the fraction of the tied mass admitted.
  let higher=0,equal=0
  for(const q of x){
    if(Math.abs(p-q)<1e-12)equal+=q
    else if(q>p)higher+=q
  }
  return Math.max(0,Math.min(1,(.5-higher)/equal))
}
function score(cell,r,board,deck){
  const {index,raw,live,full,focus,active,nextLive,nextFull}=r
  const n=50-board.length/2
  check(index.length===n*(n-1)/2&&new Set(index).size===index.length&&
    [raw,live,full].every(z=>z.length===index.length&&ordered(z))&&
    [nextLive,nextFull].every(z=>z.length===52&&ordered(z)),'invalid probabilities')
  const a=card(deck.slice(focus*4,focus*4+2)),b=card(deck.slice(focus*4+2,focus*4+4))
  const trueId=index.indexOf(52*Math.min(a,b)+Math.max(a,b))
  check(trueId>=0&&raw[trueId]>0&&live[trueId]>0&&full[trueId]>0,'missing observation')
  const bits=p=>Math.log2(index.length*p[trueId])
  cell.n++
  cell.heads+=Number(active===1)
  cell.raw+=bits(raw)
  cell.live+=bits(live)
  cell.full+=bits(full)
  cell.liveHit+=coverage(live,trueId)
  cell.fullHit+=coverage(full,trueId)
  cell.tv+=tv(live,full)
  cell.clipped+=r.clipped
  cell.ms+=r.ms
  cell.maxResidual=Math.max(cell.maxResidual,r.residual)
  if(board.length!==10){
    const id=card(deck.slice(36+board.length,38+board.length))
    cell.nextN++
    cell.nextLive+=Math.log2(n*Math.max(1e-15,nextLive[id]))
    cell.nextFull+=Math.log2(n*Math.max(1e-15,nextFull[id]))
    cell.nextTV+=tv(nextLive,nextFull)
  }
}
async function assess(c,b,dealer,probe,smoke){
  const decks=Array.from({length:c.hands},(_,i)=>pack(c,b.index,i))
  const digest=createHash('sha256').update(decks.join('')).digest('hex')
  const cells=[]
  for(const p of b.panels){
    const rows=streets.map(street=>({label:p.label,street,...empty()}))
    cells.push(...rows)
    for(const w of p.results.static){
      const seat=(w.rot+2)%9
      const counts=Array.from({length:9},()=>Array(24).fill(0))
      check(w.cards===digest&&w.ledger.length===c.hands,'wrong deck')
      let seen=new Set()
      for(const [i,row] of w.ledger.entries()){
        if(i===125)seen.clear()
        if(i>=125&&seen.size===4)break
        const {actions,button,stack}=row.request,deck=decks[i]
        const receipt=await dealer.request(row.request)
        check(sha(receipt.net)===sha(row.net)&&deck.slice(36).startsWith(row.request.board),
          'nonmatching settlement')
        let n=0
        for(const [j,e] of receipt.actions.entries()){
          if(e.seat!==seat)continue
          const t=row.turns[n++]
          check(streets[e.street]===t.street&&t.action===e.action,'public replay disagreement')
          if(i<10||seen.has(e.street)||!t.method.startsWith('wpk2_resolve'))continue
          const board=row.request.board.slice(0,e.street?2*e.street+4:0)
          const pub=decisionInput({...rules[0],op:'decide',seat,button,stack,board,
            actions:actions.slice(0,j),hole:deck.slice(seat*4,seat*4+4),seed:0,iterations:448,budget_ms:2400})
          const request={...pub,op:'posterior',counts}
          if(smoke&&seen.size===0){
            let blocked=false
            try{await probe.request({...request,show:[]})}catch{blocked=true}
            check(blocked,'opponent field was accepted')
          }
          const r=await probe.request(request)
          if(r.skip)continue
          check(r.street===e.street&&r.focus!==seat&&r.active===t.live-1,'wrong public node')
          score(rows[e.street],r,board,deck)
          seen.add(e.street)
        }
        check(n===row.turns.length,'incomplete hero turns')
        const now=countEvents({...receipt,button,bb:6})
        for(let a=0;a<9;a++)if(a!==seat)
          for(let k=0;k<24;k++)counts[a][k]=counts[a][k]*.976+now[a][k]
      }
      if(smoke)break
    }
    if(smoke)break
  }
  return {index:b.index,digest:sha(b),cells}
}

function evaluate(rows,select=()=>true){
  const totals=rows.map(b=>b.cells.filter(select).reduce((a,c)=>{
    for(const k of Object.keys(a))a[k]=k==='maxResidual'?Math.max(a[k],c[k]):a[k]+c[k]
    return a
  },empty()))
  const add=k=>sum(totals.map(c=>c[k]))
  const est=(key,base=null,count='n')=>{
    const scores=totals.filter(c=>c[count]).map(c=>(c[key]-(base?c[base]:0))/c[count])
    return scores.length<2?null:blockMean(scores,critical(scores.length-1,.025))
  }
  return {n:add('n'),heads:add('heads'),next:add('nextN'),meanMs:add('ms')/add('n'),
    raw:est('raw'),live:est('live'),full:est('full'),liveGain:est('live','raw'),gain:est('full','live'),
    coverageLive:est('liveHit'),coverageFull:est('fullHit'),tv:est('tv'),clipped:add('clipped'),
    nextLive:est('nextLive',null,'nextN'),nextFull:est('nextFull',null,'nextN'),
    nextGain:est('nextFull','nextLive','nextN'),nextTV:est('nextTV',null,'nextN'),
    maxResidual:Math.max(...totals.map(c=>c.maxResidual))}
}
function summarize(rows,plan){
  return {all:evaluate(rows),...Object.fromEntries(streets.map(s=>[s,evaluate(rows,c=>c.street===s)])),
    ...Object.fromEntries(plan.lineups.map(s=>[s,evaluate(rows,c=>c.label===s)]))}
}
function verify(result,study){
  const {rows,estimated}=result,c=study.config
  check(study.verified===630000&&study.name==='sessions'&&c.blocks===28&&
    result.format==='wpk2-blockers-1'&&result.protocol===study.plan&&
    sha(result.source)===sha(script())&&rows.length===c.blocks&&
    sha(rows.map(b=>b.digest))===study.records&&
    rows.every((b,i)=>b.index===i&&b.cells.length===4*c.lineups.length&&b.cells.every((x,j)=>
      x.label===c.lineups[Math.floor(j/4)]&&x.street===streets[j%4]&&Number.isInteger(x.n)&&
      x.heads>=0&&x.heads<=x.n&&x.n<=18&&x.nextN===(j%4===3?0:x.n)&&
      x.clipped>=0&&x.maxResidual>=0&&x.tv>=0&&x.tv<=x.n&&x.ms>=0&&
      ['raw','full','live','nextLive','nextFull'].every(k=>Number.isFinite(x[k]))))&&
    sha(estimated)===sha(summarize(rows,c)),'public removal audit changed')
  console.log('PASS removal audit',estimated.all.n,'decisions scored',estimated.all.next,'next cards')
  console.log('hole bits',estimated.all.gain,'card bits',estimated.all.nextGain)
}
const [op,path,dest]=process.argv.slice(2),smoke=op==='smoke'
if(op==='verify')verify(read(target),read(join(v,'history/sessions.json')))
else if((op==='run'||smoke)&&path&&dest){
  const dir=resolve(path),out=resolve(dest),plan=read(join(dir,'plan.json')),c=plan.config
  check(c.history==='ledger'&&c.room_ids.length===1&&c.room_ids[0]===0,'wrong table')
  const study=smoke?null:read(join(dir,'history.json'))
  if(!smoke)check(study.plan===sha(plan)&&sha(study.config)===sha(read(join(v,'history/sessions.json')).config),
    'wrong study')
  mkdirSync(out,{recursive:true})
  const env=Object.fromEntries(Object.keys(process.env).map(k=>[k,undefined]))
  env.WPK9_PREFLOP_FILE=join(v,'models/t7pd.wpk')
  env.WPK9_HISTORY_FILE=join(v,'history/history.wph')
  const dealer=new Worker(),probe=new Worker({binary:join(root,'build/wpk2_blockers'),env,timeoutMs:8000})
  try{
    const source=script(),binary=hashFile(join(root,'build/wpk2_blockers'))
    freeze(join(out,'version.json'),{source,binary,plan:sha(plan)})
    const rows=[]
    for(const b of blocks(dir,plan)){
      const path=join(out,'group-'+b.index+'.json')
      if(!existsSync(path))freeze(path,await assess(c,b,dealer,probe,smoke))
      const result=read(path)
      check(result.digest===sha(b),'changed record')
      rows.push(result)
      console.log(new Date().toISOString(),'posterior',rows.length+'/'+c.blocks)
      if(smoke){console.log(result.cells.map(c=>[c.street,c.n,c.full,c.live]));break}
    }
    if(!smoke){
      const result={format:'wpk2-blockers-1',protocol:sha(plan),source,binary,rows,estimated:summarize(rows,c)}
      verify(result,study)
      freeze(join(out,'result.json'),result)
      if(!existsSync(target)&&study.records===read(join(v,'history/sessions.json')).records)freeze(target,result)
    }
  }finally{dealer.close();probe.close()}
}else throw Error('audit.mjs smoke|run FINISHED_PILOT NEW_OUTPUT or verify')
