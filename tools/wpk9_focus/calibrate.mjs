// V6 reference distribution. The fixed split is by deal block and includes
// no decision or outcome from the new policy. Only earlier active trajectories
// are replayed. No settlement fields are inspected.
import {join,resolve} from 'node:path'
import {root,check,read,sha,hashFile,freeze} from '../wpk9/config.mjs'
import {others} from '../wpk9/opponents.mjs'
import {Worker} from '../wepoker9_worker.mjs'
import {DriftBook} from '../wpk9_guard/drift.mjs'
import {release,member} from '../wpk9_guard/diagnose.mjs'
import {advance} from '../wpk9_response/controller.mjs'
import {prepare,route,schedules} from '../wpk9_response/trial.mjs'
import {tail} from './tail.mjs'

const modelFile=join(import.meta.dirname,'model.json')
const reportFile=join(root,'reports/wpk9-focus-calibration.json')
const source='ResponseExam1',base=join(root,'.local/wpk2',source,'controls')
const proof='reports/wpk9-response-match.json'
const by=(keys,f)=>Object.fromEntries(keys.map(k=>[k,f(k)]))
const labels=Object.keys(schedules),seed=83395147
const windows={all:[1,500],pre:[1,200],post:[201,500],early:[201,250],mid:[251,350],late:[351,500]}
const bins=Object.keys(windows),groups=['table','changing','steady','newStyle']
const paths=[proof,'tools/wpk9_focus/calibrate.mjs','tools/wpk9_focus/tail.mjs','tools/wpk9_guard/drift.mjs',
  'tools/wpk9_guard/diagnose.mjs','tools/wpk9_guard/guard.json','tools/wpk9_context/predict.mjs',
  'tools/wpk9_context/fit.json','tools/wpk9_response/controller.mjs','tools/wpk9_response/model.json',
  'tools/wpk9_response/trial.mjs','tools/wpk9/opponents.mjs','tools/wepoker9_worker.mjs']
const hashes=()=>by(paths,p=>hashFile(join(root,p)))
const unit=x=>Number.isFinite(x)&&x>=0&&x<=1
const format={format:'wpk9-focus-v6',score:'max(held*quality)',source,blocks:16,hands:8000,alpha:.10}
export function fit(maxima){
  check(maxima.length===8000&&maxima.every(unit),'wrong stable sample')
  const sorted=maxima.slice().sort((a,b)=>a-b)
  // Nearest rank at each centile, so strict exceedance is conservative at ties.
  const quantiles=Array.from({length:101},(_,i)=>sorted[Math.max(0,80*i-1)])
  return {...format,cutoff:quantiles[90],quantiles}
}
const counter=()=>({n:0,exceed:0,rate:null})
function count(r,v,model){
  r.n++
  r.exceed+=Number(v>model.cutoff)
  r.rate=r.exceed/r.n
}
const cells=()=>by(bins,()=>by(groups,counter))
function project(out,model,label,b,t,values){
  for(const [k,[lo,hi]] of Object.entries(windows))if(t>=lo&&t<=hi){
    const cell=out[k]
    count(cell.table,Math.max(...values),model)
    for(const [i,x] of values.entries()){
      const changes=typeof schedules[label][i]==='object'
      count(changes?cell.changing:cell.steady,x,model)
      if(changes&&route(label,seed,b,i,t)==='new')count(cell.newStyle,x,model)
    }
  }
}
// Snapshots are taken BEFORE the current hand. Only a sealed receipt can
// advance the persona. Folded or inactive members are not selected away.
export async function replay(r,b,reader,visit){
  const hero=(2+b)%9,book=new DriftBook({hero})
  let held=Array(9).fill(0)
  for(const [j,{request}] of r.ledger.entries()){
    const rows=book.snapshot(),values=Array(8)
    for(let seat=0;seat<9;seat++)if(seat!==hero)
      values[member(seat,b)]=held[seat]*rows[seat].quality
    visit(j+1,values)
    const receipt=release(request,await reader.request(request),j+1)
    book.observe(receipt)
    held=advance(held,book.snapshot(),receipt.actions)
  }
}
async function compute(){
  const plan=read(join(base,'plan.json')),original=read(join(root,proof))
  check(sha(prepare())===sha(plan)&&sha(prepare(true))===sha(original.plan)&&
    sha(plan)===original.result.controlsPlan,'wrong V5 inputs')
  const reader=new Worker({timeoutMs:3500}),maxima=[],digests=[],decks=new Set()
  const panels=by(labels,cells),training=counter(),stableBlocks=[]
  let model
  try{
    for(let b=0;b<24;b++){
      const {hash,data}=read(join(base,'block-'+b+'.json'))
      check(hash===sha(data)&&data.index===b&&data.plan===sha(plan)&&data.panels.length===4,'bad V5 block')
      digests.push(hash)
      const cards=data.panels[0].results.active[0].cards
      decks.add(cards)
      if(b===16){
        model=fit(maxima)
        for(const x of maxima)count(training,x,model)
      }
      for(const [i,p] of data.panels.entries()){
        const r=p.results.active[0]
        check(p.label===labels[i]&&r.ledger.length===500&&r.rot===b%9&&r.cards===cards,'bad V5 panel')
        if(b<16&&p.label!=='Stable')continue
        const block=counter()
        await replay(r,b,reader,(t,values)=>{
          if(b<16){maxima.push(Math.max(...values));return}
          project(panels[p.label],model,p.label,b,t,values)
          if(p.label==='Stable')count(block,Math.max(...values),model)
        })
        if(b>=16&&p.label==='Stable')stableBlocks.push(block)
      }
    }
  }finally{reader.close()}
  check(decks.size===24&&sha(digests)===original.result.controlsHash,'wrong or repeated V5 controls')
  return {model,report:{modelHash:sha(model),controlsHash:sha(digests),sources:hashes(),
    design:'Earlier V5 active trajectories only. Fit Stable blocks 0–15, then freeze and check blocks 16–23 on all panels. One table maximum per hand before observing any actions. No returns or private cards in the score.',
    interpretation:'Strict exceedance of the stable-table 90th percentile, descriptive only. changing includes scheduled members even before shifts and after reversion. newStyle counts only assigned new-style seat-hands. Repeated measures are correlated. No independent claim of profitability.',
    windows,training,stableBlocks,panels}}
}
export function validate(m,r){
  check(Object.entries(format).every(([k,v])=>m[k]===v)&&m.quantiles.length===101&&
    m.quantiles.every((v,i,q)=>unit(v)&&(!i||v>=q[i-1]))&&m.cutoff===m.quantiles[90]&&
    tail(m,m.cutoff)>=m.alpha&&sha(m)===r.modelHash,'bad calibration')
  check(sha(r.windows)===sha(windows)&&sha(r.sources)===sha(hashes())&&
    r.controlsHash===read(join(root,proof)).result.controlsHash,'wrong calibration source')
  const verify=(x,n)=>check(x.n===n&&Number.isInteger(x.exceed)&&x.exceed>=0&&x.exceed<=n&&
    x.rate===(n?x.exceed/n:null),'invalid exceedance')
  verify(r.training,8000)
  check(r.training.rate<=.1&&r.stableBlocks.length===8&&
    r.stableBlocks.reduce((s,x)=>s+x.exceed,0)===r.panels.Stable.all.table.exceed,'bad stable split')
  for(const block of r.stableBlocks)verify(block,500)
  for(const l of labels){
    const p=r.panels[l],changed=others.map((_,i)=>i).filter(i=>typeof schedules[l][i]==='object')
    for(const [w,[a,b]] of Object.entries(windows)){
      const n=8*(b-a+1),x=p[w]
      let assigned=0
      for(const i of changed)for(let d=16;d<24;d++)for(let t=a;t<=b;t++)assigned+=Number(route(l,seed,d,i,t)==='new')
      verify(x.table,n);verify(x.changing,n*changed.length);verify(x.steady,n*(8-changed.length));verify(x.newStyle,assigned)
      const alerts=x.changing.exceed+x.steady.exceed
      check(x.newStyle.exceed<=x.changing.exceed&&x.table.exceed<=alerts&&alerts<=8*x.table.exceed,'bad alerts')
    }
    for(const k of groups)check(p.all[k].exceed===p.pre[k].exceed+p.post[k].exceed&&
      p.post[k].exceed===p.early[k].exceed+p.mid[k].exceed+p.late[k].exceed,'window mismatch')
  }
  check(sha(r.panels.Abrupt.pre)===sha(r.panels.Gradual.pre),'different control prefixes')
}
if(process.argv[1]&&resolve(process.argv[1])===import.meta.filename){
  const mode=process.argv[2]
  check(['write','verify','check'].includes(mode)&&process.argv.length===3,'write|verify|check')
  const {model,report}=mode==='check'?{model:read(modelFile),report:read(reportFile)}:await compute()
  validate(model,report)
  if(mode==='write'){freeze(modelFile,model);freeze(reportFile,report)}
  check(sha(model)===sha(read(modelFile))&&sha(report)===sha(read(reportFile)),'changed reference')
  console.log('PASS V6 stable table calibration',model.cutoff,report.panels.Stable.all.table,sha(report))
}
