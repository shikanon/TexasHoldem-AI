// node tools/wpk9_recalibrated/online_forecast.mjs NAME
// Read-only paired forecast audit. Every learner sees the active arm's
// public history, with fresh state for each table and each physical seat.
import {execFileSync} from 'node:child_process'
import {join} from 'node:path'
import {root,name,read,sha,hashFile,check,sum} from '../wpk9/config.mjs'
import {loadBlock} from '../wpk9/run.mjs'
import {blockMean,critical} from '../wepoker9_rating.mjs'
import {countEvents} from '../wpk9_session/controller.mjs'
import {Filter,model,encode,categorical} from './filter.mjs'
import {OnlineFilter} from './mixture.mjs'

const experts=['full','firstOnly','decayed','cumulative']
const arms=['active','calibrated','online']
const map=(keys,fn)=>Object.fromEntries(keys.map(k=>[k,fn(k)]))
const spec=model(read(join(import.meta.dirname,'fit.json')).params)
const prior={paid:.35,raise:.21}
const close=(x,y)=>Math.abs(x-y)<1e-10

function batch(binary,requests){
  const input=requests.map((q,i)=>JSON.stringify({...q,request_id:i+1})).join('\n')+'\n'
  const lines=execFileSync(join(root,'build',binary),[],{input,env:{},encoding:'utf8',maxBuffer:32*1024**2})
    .trim().split('\n')
  check(lines.length===requests.length,'truncated public stream')
  return lines.map((line,i)=>{
    const r=JSON.parse(line)
    check(!r.error&&r.request_id===i+1,'invalid public hand order')
    return r
  })
}

function implied({counts,strength},s){
  const [n,paid,m,raise]=counts[s],k=Math.sqrt(strength[s])
  return {paid:(13*.35+k*paid)/(13+k*n),raise:(13*.21+k*raise)/(13+k*m)}
}
function loss({paid:p,raise:r},y){
  check(0<=r&&r<=p&&p<=1,'invalid joint forecast')
  return (1-p-(y===0))**2+(p-r-(y===1))**2+(r-(y===2))**2
}

function replay(panel,cut){
  const [row]=panel.results.active,hero=(row.rot+2)%9
  const targets=Object.entries(panel.roster.byId)
    .filter(([,role])=>['switch','equity_tight','equity_loose'].includes(role))
    .map(([s])=>(Number(s)+row.rot)%9)
  check(targets.length===4&&!targets.includes(hero),'unexpected target seats')
  const publicHands=batch('wpk2_public',row.ledger.map(({request:{button,stack,actions}})=>
    ({op:'complete',button,stack,actions})))
  // Update the original filter through hand t-1 only. Chunk the warmup
  // into batches of up to 24 deals, then request one snapshot per hand.
  const requests=[]
  for(let first=0;first<publicHands.length-1;){
    const end=first<cut?Math.min(first+24,cut):first+1
    const events=publicHands.slice(first,end).map(h=>{
      const e=countEvents(h)
      e[hero]=null
      return e
    })
    requests.push({op:'update',seat:hero,first,events})
    first=end
  }
  const states=batch('wpk2_memory',requests).filter(r=>r.completed>=cut)
  const symbols=publicHands.map(encode)
  const result={n:0,classes:[0,0,0],weights:[0,0,0,0],active:0,calibrated:0,online:0}
  for(const s of targets){
    const online=new OnlineFilter(),calibrated=new Filter(spec)
    let seen=false
    for(const [i,line] of symbols.entries()){
      const hand=i+1,prediction=online.forecast(hand),y=categorical(line[s])
      if(i>=cut&&y>=0){
        const state=states[i-cut]
        check(state.completed===i&&state.seat===hero,'misaligned active estimate')
        const w=prediction.weights
        check(w.length===4&&w.every(v=>v>=0&&v<=1)&&close(sum(w),1),'invalid expert weights')
        result.classes[y]++
        result.n++
        for(let j=0;j<4;j++)result.weights[j]+=w[j]
        result.active+=loss(implied(state,s),y)
        // In a fixed roster trust first becomes positive after a first
        // decision. Confirm the reconstructed score against forecast.json.
        result.calibrated+=loss(seen?calibrated.forecast(hand):prior,y)
        result.online+=loss(prediction,y)
      }
      online.update(hand,line[s])
      calibrated.update(hand,line[s])
      if(y>=0)seen=true
    }
  }
  return result
}

function summarize(blocks,reference){
  const counts=blocks.map(rows=>sum(rows.map(r=>r.n))),n=sum(counts),all=blocks.flat()
  const classes=[0,1,2].map(i=>sum(all.map(r=>r.classes[i])))
  const weights=map(experts,k=>sum(all.map(r=>r.weights[experts.indexOf(k)]))/n)
  check(counts.every(v=>v>0)&&n===sum(classes),'empty cohort')
  if(reference)check(n===reference.n&&sha(classes)===sha(reference.classes),'different cohort')
  const rates=map(arms,a=>blocks.map((rows,i)=>sum(rows.map(r=>r[a]))/counts[i]))
  const joint=map(arms,a=>sum(rates[a])/blocks.length)
  const t=critical(blocks.length-1,.025)
  for(const a of ['active','calibrated']){
    if(reference)check(close(joint[a],reference.brier.joint[a]),'different '+a+' Brier')
    const key=a==='active'?'gainVsActive':'gainVsCalibrated'
    joint[key]=blockMean(rates[a].map((x,i)=>x-rates.online[i]),t)
  }
  return {n,classes,weights,brier:{joint}}
}

const [folder,...extra]=process.argv.slice(2)
check(name(folder)&&!extra.length,'online_forecast.mjs NAME under .local/wpk2')
const dir=join(root,'.local/wpk2',folder),plan=read(join(dir,'plan.json')),c=plan.config
const stage=plan.extension.stage,fresh=stage==='online'
const reference=fresh?null:read(join(dir,'forecast.json')),result=read(join(dir,'result.json'))
const labels=fresh?['Transfer','Pulse']:stage==='transfer'?['Transfer']:['Swaps','Reverse','Wave']
check(['dev','test','transfer','online'].includes(stage)&&c.rotations===1&&c.switch_at>0&&c.blocks>1&&
  c.room_ids.join()==='0'&&c.history==='ledger'&&result.planHash===sha(plan)&&
  result.digests.length===c.blocks&&result.verified===c.blocks*c.hands*c.lineups.length*Object.keys(c.arms).length,
  'incomplete trial')
if(fresh)check(sha(labels)===sha(c.lineups)&&plan.extension.code['tools/wpk9_recalibrated/mixture.mjs']===
  hashFile(join(import.meta.dirname,'mixture.mjs')),'wrong follow-up')
else check(reference.format==='wpk9-recalibrated-forecast-1'&&reference.source==='active'&&
  reference.planHash===result.planHash&&reference.records===sha(result.digests),'different trial')
for(const file of ['build/wpk2_memory','tools/wpk9_session/controller.mjs',
  'tools/wpk9_recalibrated/fit.json','tools/wpk9_recalibrated/filter.mjs'])
  check(plan.extension.code[file]===hashFile(join(root,file)),'changed predictor '+file)
const blocks=[]
for(let b=0;b<c.blocks;b++){
  const block=loadBlock(dir,plan,b)
  check(sha(block)===result.digests[b],'changed ledger')
  blocks.push(map(labels,g=>replay(block.panels.find(p=>p.label===g),c.switch_at)))
}
const pooled={post:summarize(blocks.map(b=>labels.map(g=>b[g])),reference?.pooled.post)}
const panels=map(labels,g=>({post:summarize(blocks.map(b=>[b[g]]),reference?.panels[g].post)}))
console.log(JSON.stringify({
  format:'wpk9-online-forecast-1',stage,source:'active',planHash:result.planHash,records:sha(result.digests),
  script:hashFile(import.meta.filename),mixture:hashFile(join(import.meta.dirname,'mixture.mjs')),
  forecast:fresh?null:sha(reference),referee:hashFile(join(root,'build/wpk2_public')),
  blocks:c.blocks,hands:c.hands,switchAfter:c.switch_at,
  method:'Joint Brier sums three squared errors per first action (fold/check, call, raise). Weights average over eligible actions. Scores first pool actions within each block. Gains are baseline minus online with descriptive 95% paired t intervals.',
  pooled,panels
},null,2))
