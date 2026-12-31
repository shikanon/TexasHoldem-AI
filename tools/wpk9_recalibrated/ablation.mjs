// node tools/wpk9_recalibrated/ablation.mjs NAME [--check]
// Reuse the fitted model without refitting or playing new hands. --check
// also verifies the full scores against the trial directory's forecast.json.
import {execFileSync} from 'node:child_process'
import {join} from 'node:path'
import {root,name,read,sha,hashFile,check,sum} from '../wpk9/config.mjs'
import {loadBlock} from '../wpk9/run.mjs'
import {blockMean,critical} from '../wepoker9_rating.mjs'
import {Filter,model,symbols,encode,categorical} from './filter.mjs'

const map=(xs,f)=>Object.fromEntries(xs.map(k=>[k,f(k)]))
const ids=n=>Array.from({length:n},(_,i)=>i)
const spec=model(read(join(import.meta.dirname,'fit.json')).params)
const referee=join(root,'build/wpk2_public')
const phases=['post','first20','next30','next50','remaining']
const partitions={
  full:ids(symbols).map(i=>[i]),
  firstOnly:[[0],[1,2,3],[4,5,6,7,8,9,10,11,12]],
  noPost:[[0],[1,2,3],[4,5,6],[7,8,9],[10,11,12]],
  noSize:[[0],[1],[2,3],[4,7],[5,6,8,9],[10],[11,12]]
}
const variants=Object.keys(partitions)
// Each observed class has the summed mass of its constituent symbols.
// Keep the original transition, initial state and predictive moments.
const masks=map(variants,id=>{
  const groups=partitions[id]
  const code=ids(symbols).map(y=>groups.findIndex(g=>g.includes(y)))
  check(groups.flat().length===symbols&&code.every(i=>i>=0)&&
    groups.every(g=>g.every(y=>categorical(y)===categorical(g[0]))),'bad evidence partition')
  const emission=spec.emission.map(row=>groups.map(g=>sum(g.map(y=>row[y]))))
  check(emission.every(row=>Math.abs(sum(row)-1)<1e-8),'lost likelihood mass')
  return {code,params:{...spec,emission}}
})

function publicSymbols(ledger){
  const input=ledger.map(({request:{button,stack,actions}},i)=>
    JSON.stringify({op:'complete',button,stack,actions,request_id:i+1})).join('\n')+'\n'
  const lines=execFileSync(referee,[],{input,env:{},encoding:'utf8',maxBuffer:32*1024**2,timeout:30000})
    .trim().split('\n')
  check(lines.length===ledger.length,'truncated public stream')
  return lines.map((line,i)=>{
    const h=JSON.parse(line)
    check(h.request_id===i+1&&h.bb===6&&!h.error,'bad public hand')
    return encode(h)
  })
}

const empty=()=>({n:0,...map(variants,()=>0)})
function replay(panel,cut){
  const [row]=panel.results.active,hero=(row.rot+2)%9,g=panel.label
  const role=s=>panel.roster.byId[(s+9-row.rot)%9]
  const targets=ids(9).filter(s=>s!==hero&&
    (g==='R'||['switch','equity_tight','equity_loose'].includes(role(s))))
  check(targets.length===(g==='R'?8:4)&&(g!=='Wave'||targets.filter(s=>role(s)==='equity_tight').length===2),
    'different switching seats')
  const bins=map(['R','Transfer'].includes(g)?['all',...phases]:phases,empty)
  const wave=g==='Wave'?map(['up','down'],()=>map(phases.slice(0,3),empty)):null
  const stream=publicSymbols(row.ledger)
  for(const seat of targets){
    const filters=map(variants,id=>new Filter(masks[id].params))
    let seen=false
    for(const [i,line] of stream.entries()){
      const symbol=line[seat]
      if(symbol<0)continue
      const observed=categorical(symbol),age=i-cut,windows=[]
      if(bins.all)windows.push(bins.all)
      if(age>=0){
        windows.push(bins.post,bins[age<20?'first20':age<50?'next30':age<100?'next50':'remaining'])
        if(wave){
          const up=(role(seat)==='equity_tight')===(Math.floor(age/50)%2===0)
          const aligned=wave[up?'up':'down']
          windows.push(aligned.post,aligned[age%50<20?'first20':'next30'])
        }
      }
      for(const w of windows)w.n++
      if(windows.length)for(const id of variants){
        // In these uninterrupted, fully identified sessions HybridBook
        // has positive trust after the first observed preflop decision.
        const {paid,raise}=seen?filters[id].forecast(i+1):{paid:.35,raise:.21}
        const p=[1-paid,paid-raise,raise]
        const loss=sum(p.map((v,k)=>(v-Number(k===observed))**2))
        for(const w of windows)w[id]+=loss
      }
      // No filter receives the current symbol before scoring. The
      // original hand index also keeps missing-action gaps intact.
      for(const id of variants)filters[id].update(i+1,masks[id].code[symbol])
      seen=true
    }
  }
  return {bins,wave}
}

function summarize(rows){
  const counts=rows.map(b=>sum(b.map(r=>r.n)))
  check(counts.every(n=>n>0),'empty block')
  const losses=map(variants,id=>rows.map((b,i)=>sum(b.map(r=>r[id]))/counts[i]))
  const t=critical(rows.length-1,.025)
  const fullGain=map(variants.slice(1),id=>blockMean(losses[id].map((v,i)=>v-losses.full[i]),t))
  return {n:sum(counts),brier:map(variants,id=>sum(losses[id])/rows.length),fullGain}
}

const [folder,flag,...extra]=process.argv.slice(2)
check(name(folder)&&(!flag||flag==='--check')&&!extra.length,'ablation.mjs NAME [--check]')
const dir=join(root,'.local/wpk2',folder),plan=read(join(dir,'plan.json')),c=plan.config
const saved=read(join(dir,'result.json')),records=sha(saved.digests)
const transfer=plan.extension.stage==='transfer'
const moving=transfer?['Transfer']:['Swaps','Reverse','Wave'],labels=transfer?moving:[...moving,'R']
check(saved.planHash===sha(plan)&&saved.digests.length===c.blocks&&c.blocks>1&&
  c.room_ids.join()==='0'&&c.rotations===1&&c.history==='ledger'&&c.hands>c.switch_at+100&&
  c.arms.active&&labels.every(g=>c.lineups.includes(g))&&c.lineups.length===labels.length&&
  saved.verified===labels.length*c.hands*c.blocks*Object.keys(c.arms).length,'different trial')
for(const f of ['book.mjs','filter.mjs','fit.json','trial.mjs'])
  check(hashFile(join(import.meta.dirname,f))===plan.extension.code['tools/wpk9_recalibrated/'+f],
    'changed model '+f)
const blocks=ids(c.blocks).map(i=>{
  const block=loadBlock(dir,plan,i)
  check(sha(block)===saved.digests[i],'different public stream')
  return map(labels,g=>replay(block.panels.find(p=>p.label===g),c.switch_at))
})
const pooled=map(phases,k=>summarize(blocks.map(b=>moving.map(g=>b[g].bins[k]))))
const panels=map(labels,g=>map(Object.keys(blocks[0][g].bins),k=>summarize(blocks.map(b=>[b[g].bins[k]]))))
const waveByDirection=transfer?{}:map(['up','down'],d=>map(phases.slice(0,3),
  k=>summarize(blocks.map(b=>[b.Wave.wave[d][k]]))))
const scopes={pooled,panels,waveByDirection}
let verifiedWindows=0
if(flag==='--check'){
  const reference=read(join(dir,'forecast.json'))
  check(reference.format==='wpk9-recalibrated-forecast-1'&&reference.source==='active'&&
    reference.planHash===saved.planHash&&reference.records===records,'different forecast archive')
  function verify(a,b){
    if(a.brier){
      check(a.n===b.n&&Math.abs(a.brier.full-b.brier.joint.calibrated)<1e-12,'full prediction mismatch')
      verifiedWindows++
    }else for(const k of Object.keys(a))verify(a[k],b[k])
  }
  verify(scopes,reference)
}
console.log(JSON.stringify({
  format:'wpk9-recalibrated-ablation-1',planHash:saved.planHash,records,script:hashFile(import.meta.filename),
  referee:hashFile(referee),source:'active',blocks:c.blocks,hands:c.hands,switchAfter:c.switch_at,
  verifiedWindows,partitions,method:{
    task:'Predict each first preflop fold/check, call or raise before receiving that hand. No refitting or changes in the public stream.',
    evidence:'FirstOnly retains the three classes. NoPost retains preflop symbols only. NoSize retains calls, opens, reraises and a flag for subsequent aggression without size buckets.',
    scoring:'Sum of three squared errors per observation. Pool within each deck block first, then average blocks. FullGain is masked minus full Brier with paired descriptive 95% t intervals.',
    windows:transfer?'Four changing opponents only. Post begins on hand 301 when all have switched.':
      'Pooled covers four changing opponents per moving table. R covers all eight. Next30 is hands 21-50 after the first switch. WaveByDirection resets every 50 hands.'
  },...scopes
},null,2))
