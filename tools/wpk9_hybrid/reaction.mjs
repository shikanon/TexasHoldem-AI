// node tools/wpk9_hybrid/reaction.mjs HybridExam1 > .local/wpk2/HybridExam1/reaction.json
// A paired readout of a public input feature, not a new deal or a policy
// evaluation. Run the referee and the baseline filter serially, one session
// at a time. Neither receives private cards, earnings or switch schedules.
import {execFileSync} from 'node:child_process'
import {existsSync} from 'node:fs'
import {join} from 'node:path'
import {root,check,name,read,sha,hashFile,sum} from '../wpk9/config.mjs'
import {blockMean,critical} from '../wepoker9_rating.mjs'
import {countEvents} from '../wpk9_session/controller.mjs'
import {HybridBook} from './belief.mjs'

const seats=Array.from({length:9},(_,i)=>i)
const roster=seats.map(i=>'local-member-'+i)
const labels=['Swaps','Reverse','Wave']
const map=(keys,fn)=>Object.fromEntries(keys.map(k=>[k,fn(k)]))
const windows={before20:[-20,0],after1to10:[0,10],after11to20:[10,20],after21to50:[20,50],after51to100:[50,100]}
const groups=['Swaps','Reverse','WaveUp','WaveDown']
const names=g=>Object.keys(windows).slice(0,g.startsWith('Wave')?4:5)
const groupMap=fn=>map(groups,g=>map(names(g),key=>fn(g,key)))
const referee=join(root,'build/wpk2_public'),memory=join(root,'build/wpk2_memory')

function batch(binary,requests){
  const input=requests.map((q,i)=>JSON.stringify({...q,request_id:i+1})).join('\n')+'\n'
  const lines=execFileSync(binary,[],{input,env:{},encoding:'utf8',maxBuffer:32*1024**2,timeout:30000})
    .trim().split('\n')
  check(lines.length===requests.length,'partial reaction replay')
  return lines.map((s,i)=>{
    const r=JSON.parse(s)
    check(!r.error&&r.request_id===i+1,'bad public replay order')
    return r
  })
}

// The two preflop table branches attenuate evidence by sqrt(trust) before
// history::Counter::features(). Undo the centering of channel 1. This is
// the input's implied first-action raise rate, not a network output.
function implied(row,trust){
  const n=row[2],hits=row[3],scale=Math.sqrt(trust)
  check(n>=0&&hits>=0&&hits<=n+1e-6&&scale>=0&&scale<=1,'invalid prediction inputs')
  return (.21*13+scale*hits)/(13+scale*n)
}

// Public correction is the mean over eight OTHER seats. For a fixed
// frozen view, the sum of nine leave-one-out means equals the sum of the
// nine individual corrections. Never change the roster or commit twice.
function corrections(view,hero,q){
  const means=seats.map(seat=>(seat===q.seat?hero:view.project({...q,seat})).correction)
  const total=sum(means)
  return means.map(mean=>{
    const value=total-8*mean
    check(value>=-1e-9&&value<=1+1e-9,'invalid seat correction')
    return Math.max(0,Math.min(1,value))
  })
}

function intervals(c,label){
  // Zero-based time. The first changed action is on hand switch_at + 1.
  const slots=Array.from({length:c.hands},()=>[])
  const wave=label==='Wave'
  for(let t=c.switch_at;t+(wave?50:100)<=c.hands;t+=50){
    const g=wave?((t-c.switch_at)%100?'WaveDown':'WaveUp'):label
    for(const key of names(g)){
      const [lo,hi]=windows[key]
      for(let i=t+lo;i<t+hi;i++)slots[i].push([g,key])
    }
    if(!wave)break
  }
  return slots
}
function empty(){
  return {n:0,hits:0,active:0,hybrid:0,activeBrier:0,hybridBrier:0,correction:0}
}
function replay(row,panel,c,mode,stats){
  const seat=(row.rot+2)%9
  const marker=panel.label==='Swaps'?'switch':'equity_tight'
  const changed=seats.filter(i=>panel.roster.byId[(i+9-row.rot)%9]===marker)
  check(changed.length===4&&!changed.includes(seat)&&row.ledger.length===c.hands,'unexpected roster')
  const slots=intervals(c,panel.label)
  const hands=batch(referee,row.ledger.map(({request:{op,sb,bb,button,stack,actions}})=>{
    check(op==='settle'&&sb===3&&bb===6,'missing settlement')
    return {op:'complete',button,stack,actions}
  }))
  const events=hands.map(h=>{
    const now=countEvents(h)
    now[seat]=null
    return now
  })
  // Each native reply contains the state AFTER a hand. Only reply i-1
  // may be used for the ith observation. first=0 resets the native reader.
  const original=batch(memory,events.slice(0,-1).map((e,first)=>({op:'update',seat,events:[e],first})))
  const book=new HybridBook(mode)
  let trace=0
  for(const [i,receipt] of hands.entries()){
    const view=book.begin({hand:i+1,roster})
    const q={seat,button:receipt.button,board:''}
    const current=view.project(q)
    trace+=current.correction*receipt.actions.filter(e=>e.seat===seat).length
    if(slots[i].length){
      const previous=original[i-1],perSeat=corrections(view,current,q)
      check(previous.completed===i&&previous.seat===seat&&current.completed===i,'look-ahead in readout')
      for(const s of changed){
        const z=events[i][s]
        if(!z[2])continue
        const active=implied(previous.counts[s],previous.strength[s])
        const hybrid=implied(current.counts[s],current.trust[s])
        const y=z[3]
        check(z[2]===1&&(y===0||y===1),'invalid first decision')
        for(const [g,key] of slots[i]){
          const r=stats[g][key]
          r.n++
          r.hits+=y
          r.active+=active
          r.hybrid+=hybrid
          r.correction+=perSeat[s]
          r.activeBrier+=(active-y)**2
          r.hybridBrier+=(hybrid-y)**2
        }
      }
    }
    view.commit(receipt)
  }
  // Corrections depend only on the preceding deals, so preflop and later
  // projections of the same hand contribute identically to this checksum.
  check(Math.abs(trace-row.stats.adapters[seat].trace.correction)<1e-7,'hybrid correction trace mismatch')
}
function aggregate(rows){
  const n=sum(rows.map(r=>r.n))
  check(rows.every(r=>r.n>0),'empty comparison block')
  const total=k=>sum(rows.map(r=>r[k]))
  const avg=k=>total(k)/n
  const brier=rows.map(r=>(r.activeBrier-r.hybridBrier)/r.n)
  return {n,hits:total('hits'),observed:avg('hits'),active:avg('active'),hybrid:avg('hybrid'),
    correction:avg('correction'),activeBrier:avg('activeBrier'),hybridBrier:avg('hybridBrier'),
    pairedBrierGain:blockMean(brier,rows.length>1?critical(rows.length-1,.025):null)}
}

const [folder,...extra]=process.argv.slice(2)
check(name(folder)&&extra.length===0,'usage: reaction.mjs NAME under .local/wpk2')
const dir=join(root,'.local/wpk2',folder),plan=read(join(dir,'plan.json')),c=plan.config
const {stage,selection,code}=plan.extension
const source=stage==='dev'?'recover':'hybrid',mode=stage==='dev'?'recover':selection.mode
check(['dev','test'].includes(stage)&&c.history==='ledger'&&c.room_ids.join()==='0'&&
  c.rotations===1&&c.switch_at>=20&&c.hands>=c.switch_at+100&&c.arms.active&&c.arms[source],
  'unexpected experiment')
const inputs=['tools/wpk9_hybrid/belief.mjs','tools/wpk9_hybrid/trial.mjs','tools/wpk9_bayes/events.mjs',
  'tools/wpk9_bayes/model.mjs','tools/wpk9_bayes/adaptive.mjs','tools/wpk9_bayes/adaptive_priors.json',
  'tools/wpk9_session/controller.mjs','build/wpk2_memory']
for(const f of inputs)check(code[f]===hashFile(join(root,f)),'changed observer '+f)
const planHash=sha(plan),hashes=[],blocks=[]
for(let i=0;i<c.blocks;i++){
  const {data,hash}=read(join(dir,'block-'+i+'.json'))
  check(hash===sha(data)&&data.plan===planHash&&data.index===i&&
    data.panels.map(p=>p.label).join()===c.lineups.join(),'changed block '+i)
  hashes.push(hash)
  const stats=groupMap(empty)
  for(const label of labels){
    const p=data.panels.find(panel=>panel.label===label)
    const rows=p.results[source]
    check(p.room===0&&rows.length===1&&rows[0].rot===i%9,'unexpected rotation')
    replay(rows[0],p,c,mode,stats)
  }
  blocks.push(stats)
}
const resultFile=join(dir,'result.json')
if(existsSync(resultFile)){
  const result=read(resultFile)
  check(result.planHash===planHash&&sha(result.digests)===sha(hashes),'mismatched trial results')
}
const panels=groupMap((g,k)=>aggregate(blocks.map(b=>b[g][k])))
console.log(JSON.stringify({
  format:'wpk9-hybrid-reaction-1',planHash,records:sha(hashes),stage,source,mode,blocks:c.blocks,
  script:hashFile(import.meta.filename),referee:hashFile(referee),cut:c.switch_at,hands:c.hands,
  method:{
    target:'Raise on first preflop action, including forced no-raise choices if a decision exists. No action means no observation.',
    forecast:'Diagnostic table input (13*0.21 + sqrt(trust)*hits)/(13 + sqrt(trust)*n) from previous hands. Both observers see the same public stream. This is not a policy probability or a return estimate.',
    correction:'Mean individual correction of the four changing opponents with observed first actions. Reconstructed from frozen leave-one-seat-out projections.',
    windows:'Before20 ends on the last hand of the old style. WaveUp is nit to maniac, WaveDown is maniac to nit. Only complete 50-hand Wave phases. Pre-windows can overlap preceding post-windows.',
    brier:'Rates and squared errors pool eligible decisions. Paired gain is active minus hybrid Brier per block, averaged over blocks with a descriptive two-sided 95% t interval. Positive favors hybrid.'
  },panels
},null,2))
