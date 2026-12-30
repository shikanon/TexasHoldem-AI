// Immutable generations. Training and validation can steer the next proposal.
// Only the final fresh paired run is allowed to advance a room's incumbent.
import {existsSync,mkdirSync,renameSync,readdirSync} from 'node:fs'
import {resolve,join} from 'node:path'
import {spawnSync} from 'node:child_process'
import {randomUUID} from 'node:crypto'
import {check,root,read,hashFile,freeze,sha,sum,int,only,normalize,contexts,policy,provenance} from './config.mjs'
import {critical,blockMean} from '../wepoker9_rating.mjs'
import {lock,run,blocks} from './run.mjs'
import {score,assess, gates} from './metrics.mjs'
import {tables} from './opponents.mjs'

export const cycleDefaults={
  seed:961275,room_ids:[0],baseline:{kind:'blueprint'},engine:'build/wpk9_search',
  trainer:'build/wpk9_train',deals:65536,seed_training:71001,open_to:0,
  population:4,step:.18,train:['R','B'],validation:['B','C'],holdout:['B','C','H'],
  primary:'B',strong:['C','H'],variants:[],jobs:1,
  train_size:[3,50,3],validation_size:[3,100,3],holdout_size:[4,100,9],
  require_blocks:40,bootstrap:5000,max_fallback:.2,iterations:5408,budget_ms:2400,
  calibration_size:null,max_generations:10
}
const average=xs=>sum(xs)/xs.length
const slot=k=>'generation-'+String(k).padStart(4,'0')
const opponents=lineups=>new Set(lineups.flatMap(k=>tables[k]??[]))
const derive=(...keys)=>parseInt(sha(keys).slice(0,12),16)
export function config(input){
  only(input,Object.keys(cycleDefaults),'cycle')
  const z={...cycleDefaults,...input}
  policy(z.baseline)
  check(int(z.seed_training,0,4294967295)&&int(z.deals,4096,50000000)&&
    int(z.max_generations,1,1000)&&z.max_generations*z.deals<=4294967295&&int(z.seed,0,2**47)&&
    (z.open_to===0||int(z.open_to,12,127))&&int(z.population,2,12)&&
    Number.isFinite(z.step)&&z.step>0&&z.step<=1,'invalid training parameters')
  check(Array.isArray(z.variants)&&z.variants.length<=6,'invalid variants')
  z.variants.forEach(policy)
  for(const stage of ['train','validation','holdout']){
    const spec=z[stage+'_size']
    check(Array.isArray(spec)&&spec.length===3,'expected [blocks,hands,rotations]')
    const [blocks,hands,rotations]=spec
    normalize({blocks,hands,rotations,room_ids:z.room_ids,lineups:z[stage],primary:z[stage][0],jobs:z.jobs,
      bootstrap:z.bootstrap,require_blocks:z.require_blocks,max_fallback:z.max_fallback,
      iterations:z.iterations,budget_ms:z.budget_ms})
  }
  check(z.holdout.includes(z.primary)&&z.validation.includes(z.primary)&&z.strong.length&&
    z.strong.every(k=>z.holdout.includes(k)&&k!==z.primary)&&new Set(z.strong).size===z.strong.length,'invalid guard panels')
  const exposed=opponents([...z.train,...z.validation])
  for(const x of ['guide','guide_draw','nit','tag','station','lag','squeeze','passive','maniac','blueprint'])
    exposed.add(x)
  const unseen=[...opponents(z.strong)].filter(x=>!exposed.has(x)&&x!=='switch')
  check(unseen.length>0,'hold back at least one opponent type on a guard panel')
  check(z.holdout.length*z.room_ids.length*z.max_generations*600<1000000,'too many simultaneous claims')
  if(z.calibration_size!==null){
    const [blocks,hands,rotations]=z.calibration_size
    check(z.calibration_size.length===3&&int(blocks,40,10000)&&hands===100&&rotations===9,
      'calibration requires at least 40 independent 100-hand blocks with all rotations')
    check(z.strong.includes('J')&&![...exposed].some(x=>x.startsWith('equity_')),
      'calibrated season requires independent equity agents in J, withheld from development')
  }
  return z
}
function settings(z,phase,iteration,room,track) {
  const [blocks,hands,rotations]=z[phase+'_size']
  return {phase,blocks,hands,rotations,room_ids:[room],lineups:z[phase],
    seed:derive('wpk9-league',z.seed,iteration,room,phase,track),
    primary:phase==='train'?z.train[0]:z.primary,strong:phase==='holdout'?z.strong:[],
    engine:z.engine,iterations:z.iterations,budget_ms:z.budget_ms,max_fallback:z.max_fallback,
    jobs:phase==='holdout'?1:z.jobs,require_blocks:z.require_blocks,bootstrap:z.bootstrap}
}
function indexed(z,iter,dir) {
  const target=join(dir,slot(iter),'training')
  const weights=join(target,'strategy.json'),checkpoint=join(target,'state.bin')
  const previous=join(dir,slot(iter-1),'training/state.bin')
  const cfg={seed:z.seed_training,deals:z.deals*iter,openTo:z.open_to,
    trainer:hashFile(resolve(root,z.trainer)),parent:iter>1?hashFile(previous):null}
  const prefix=target+'-'+randomUUID()
  if(!existsSync(target)){
    mkdirSync(prefix,{recursive:true})
    const args=['--deals',cfg.deals,'--seed',cfg.seed,'--opponent-open-to',z.open_to,
      '--checkpoint',join(prefix,'state.bin'),'--output',join(prefix,'strategy.json')]
    if(iter>1)args.push('--resume',previous)
    const r=spawnSync(resolve(root,z.trainer),args.map(String),{encoding:'utf8',cwd:root})
    check(!r.error&&r.status===0,'training failed '+(r.error??r.stderr))
    freeze(join(prefix,'training.json'),{cfg,weights:hashFile(join(prefix,'strategy.json')),
      checkpoint:hashFile(join(prefix,'state.bin'))})
    renameSync(prefix,target)
  }
  const meta=read(join(target,'training.json'))
  check(sha(cfg)===sha(meta.cfg)&&hashFile(weights)===meta.weights&&hashFile(checkpoint)===meta.checkpoint,'invalid training checkpoint')
  return {weights,meta}
}

// Coordinate search over public contexts, with paired +/- perturbations.
// Incumbent is always included. Mutations are constrained to the base support.
export function mutations(z,parent,seed,focus=contexts){
  const proposals={}
  let current
  for(let i=0;i<z.population;i++){
    if(i%2===0){
      const n=i>>1
      current={ctx:focus[n%focus.length],feature:derive(seed,n,'feature')%3}
    }
    const {ctx,feature}=current
    const bias=structuredClone(parent.bias??{})
    const v=bias[ctx]??=[0,0,0]
    const x=v[feature]+(i%2?-1:1)*z.step
    v[feature]=Math.max(-1.5,Math.min(1.5,Math.round(x*1e6)/1e6))
    proposals['alt'+i]=policy({...parent,bias})
  }
  return proposals
}
function order(scores,primary) {
  return Object.keys(scores.config.arms).filter(k=>k!==scores.config.baseline).map(id=>{
    const values=scores.panels.map(p=>p.arms[id])
    const central=values[scores.panels.findIndex(p=>p.label===primary)]
    const usable=values.every(r=>r.complete&&r.search.timeouts===0&&
      r.search.fallbacks/Math.max(r.search.decisions,1)<=scores.config.max_fallback)
    const gains=values.map(x=>x.delta.mean)
    return {id,usable,score:.5*central.delta.mean+.25*average(gains)+.25*Math.min(...gains),
      change:central.delta.mean,worst:Math.min(...gains)}
  }).sort((a,b)=>Number(b.usable)-Number(a.usable)||b.score-a.score||a.id.localeCompare(b.id))
}
async function stage(spec,dir,trainer,progress,multiple=1){
  const plan=await run(spec,dir,trainer,progress)
  const result=score(dir,plan,multiple)
  freeze(join(dir,'results.json'),result)
  const ranking=order(result,spec.primary)
  freeze(join(dir,'ranking.json'),ranking)
  return {plan:sha(plan),records:result.records,ranking,result}
}
function memoryItem(x) {
  return {plan:x.plan,records:x.records,ranking:x.ranking}
}
function bestFocus(report,id){
  const item=report.panels.find(p=>p.label===report.config.primary).arms[id]
  return [...contexts].sort((a,b)=>(item.segments[a]?.contribution??0)-(item.segments[b]?.contribution??0))
}
const asset=p=>({policy:p,files:Object.fromEntries(['binary','weights','book'].filter(k=>p[k]).map(k=>[k,hashFile(resolve(root,p[k]))]))})
const verifyAsset=p=>check(sha(asset(p.policy))===sha(p),'champion asset drift')

async function oneRoom(dir,z,iteration,room,trained,previous,trainer,progress,calibration) {
  const here=join(dir,slot(iteration),'room-'+room)
  const champion=previous?.champion??asset(z.baseline)
  verifyAsset(champion)
  if(previous)verifyAsset(previous.development)
  const incumbent=champion.policy
  const explore={kind:'blueprint',weights:trained.weights,bias:previous?.development.policy.bias??{}}
  const train=settings(z,'train',iteration,room,'development')
  // A single responding seat plays a frozen champion plus seven other
  // independent opponents. It gets neither the target identity nor its cards.
  const adversary=settings(z,'train',iteration,room,'counter')
  const counterStart=previous?.counter.policy??{kind:'blueprint'}
  if(previous)verifyAsset(previous.counter)
  const counter=await stage({...adversary,lineups:['probe'],primary:'probe',
    custom:{probe:['champ','tag','guide','lag','guide_draw','nit','station','squeeze']},
    guests:{champ:incumbent},baseline:'parent',
    arms:{parent:counterStart,...mutations(z,counterStart,adversary.seed,previous?.focus)}},
    join(here,'counter'),trainer,progress)
  const winner=counter.ranking.find(item=>item.usable&&item.score>0)
  const response=counter.result.config.arms[winner?.id??'parent']
  const candidates={incumbent,fresh:explore,...mutations(z,explore,train.seed,previous?.focus)}
  z.variants.forEach((p,i)=>{candidates['variant'+i]=p})
  const history=previous?['history']:[],pool=previous?{former:previous.development.policy}:{}
  const prep=await stage({...train,arms:candidates,baseline:'incumbent',lineups:[...train.lineups,'spar',...history],
    custom:{spar:['counter','guide','nit','lag','tag','passive','squeeze','maniac'],
      ...(previous?{history:['former','squeeze','maniac','counter','guide','lag','tag','passive']}:{})},
    guests:{counter:response,...pool}},
    join(here,'train'),trainer,progress)
  const selected=prep.ranking.filter(x=>x.usable).slice(0,2)
  check(selected.length,'no stable candidate in development')
  const shortlist={incumbent,...Object.fromEntries(selected.map(x=>[x.id,candidates[x.id]]))}
  const valid=await stage({...settings(z,'validation',iteration,room,'select'),
    arms:shortlist,baseline:'incumbent'},join(here,'validation'),trainer,progress)
  const best=valid.ranking.find(x=>x.usable)
  check(best,'no stable candidate in validation')
  const challenger=asset(shortlist[best.id])
  const chosen={iteration,room,champion,challenger,counter:asset(response),selection:best.id,
    validation:memoryItem(valid),training:memoryItem(prep),counterSearch:memoryItem(counter),
    focus:bestFocus(valid.result,best.id)}
  freeze(join(here,'selection.json'),chosen)
  // One family of claims, including all rooms and all scheduled generations.
  const multiple=z.max_generations*z.room_ids.length
  const blind=await stage({...settings(z,'holdout',iteration,room,'blind'),
    arms:{incumbent,challenger:challenger.policy},baseline:'incumbent'},
    join(here,'holdout'),trainer,progress,multiple)
  const decision=judge(blind.result,room,calibration)
  const result={iteration,room,selection:sha(chosen),counter:chosen.counter,development:challenger,focus:chosen.focus,
    champion:decision.result==='pass'?challenger:champion,previous:champion,decision,calibration:sha(calibration),
    holdout:memoryItem(blind),primary:blind.result.panels.find(p=>p.label===z.primary).arms.challenger.delta95}
  freeze(join(here,'decision.json'),result)
  return result
}

// Freeze two reference players and test, on separate deals, whether replacing
// the table reduces both players' payoffs. This calibrates a synthetic table
// relative to this primary table. It is not a rating of any individual seat.
function calibrate(z,dir,plan){
  const {config:c}=plan
  const checks={}
  const ids=Object.keys(c.arms)
  const samples=z.room_ids.flatMap(room=>z.strong.flatMap(guard=>ids.map(id=>({room,guard,id,rows:[]}))))
  for(const b of blocks(dir,plan)){
    for(const {room,guard,id,rows} of samples){
      const total=label=>sum(b.panels.find(p=>p.room===room&&p.label===label).results[id].map(r=>r.chips))
      rows.push((total(guard)-total(z.primary))/(6*c.rotations))
    }
  }
  for(const {room,guard,id,rows} of samples){
    const diff=blockMean(rows,critical(rows.length-1,.05/(z.room_ids.length*z.strong.length*ids.length)))
    checks[room]??={}
    checks[room][guard+'/'+id]=diff
  }
  return checks
}
function judge(result,room,calibration){
  const d=assess(result,'challenger',room)
  const reference=calibration?.checks[room]
  d.checks.calibrated=reference&&Object.values(reference).every(x=>x.upper!=null&&x.upper<0)?true:null
  for(const p of result.panels)if(result.config.strong.includes(p.label)){
    const available=Object.values(p.arms).every(a=>Object.entries(a.profiles.usage).every(([kind,v])=>
      !/^(gtopen|cfr_)/.test(kind)||v.lookup>0&&v.hit/v.lookup>=1-result.config.max_fallback))
    d.checks['rivals/'+p.label]=available?true:null
  }
  d.result=gates(d.checks)
  return d
}
function calibrationSettings(z){
  const [blocks,hands,rotations]=z.calibration_size
  return normalize({engine:z.engine,phase:'validation',blocks,hands,rotations,
    room_ids:z.room_ids,primary:z.primary,lineups:[z.primary,...z.strong],
    jobs:z.jobs,seed:derive('reference',z.seed),baseline:'base',
    arms:{base:{kind:'blueprint'},prior:{kind:'prior'}}})
}
function verifyScore(folder,multiple=1,expected){
  const plan=read(join(folder,'plan.json'))
  if(expected)check(sha(plan.config)===sha(expected),'schedule drift '+folder)
  const r=score(folder,plan,multiple)
  check(sha(r)===sha(read(join(folder,'results.json'))),'changed scores '+folder)
  return {plan,r}
}
function calibrationRecord(z,dir,plan,r){
  return {plan:sha(plan),records:r.records,checks:calibrate(z,dir,plan)}
}
function manifestFor(z,trainer){
  const cfg=normalize({engine:z.engine,room_ids:z.room_ids,
    lineups:[...new Set([...z.train,...z.validation,...z.holdout])],
    primary:z.primary,baseline:'initial',arms:{initial:z.baseline,test:{kind:'adaptive'}}})
  const inputs=provenance(cfg,trainer)
  const files=['cycle.mjs','metrics.mjs','ledger.mjs'].map(f=>join('tools/wpk9',f))
  if(cfg.lineups.some(label=>tables[label].some(x=>/^(cfr_|gtopen)/.test(x)))){
    files.push('.local/wpk9_external/cfr_wide','.local/wpk9_external/cfr_narrow')
    const folder='tools/wpk9_external/data'
    for(const f of readdirSync(join(root,folder)).sort())if(f.endsWith('.json'))files.push(join(folder,f))
  }
  const runtime=Object.fromEntries(files.map(f=>[f,hashFile(join(root,f))]))
  return {version:'wpk9-league-2',config:z,engine:hashFile(resolve(root,z.engine)),
    trainer:hashFile(resolve(root,z.trainer)),inputs,runtime,trainerDir:resolve(trainer),
    initial:asset(z.baseline),variants:z.variants.map(asset)}
}

export async function cycle(input,dir,trainer,until,progress=()=>{}) {
  dir=resolve(dir)
  const z=config(input)
  check(int(until,1,z.max_generations),'until exceeds frozen generations')
  const release=lock(dir)
  try {
    const manifest=manifestFor(z,trainer)
    freeze(join(dir,'league.json'),manifest)
    let calibration=null
    if(z.calibration_size){
      const folder=join(dir,'calibration'),cfg=calibrationSettings(z)
      const {result}=await stage(cfg,folder,trainer,progress)
      calibration=calibrationRecord(z,folder,read(join(folder,'plan.json')),result)
      freeze(join(dir,'calibration.json'),calibration)
    }
    const {history}=latest(dir)
    check(until>=history.length,'requested generation is older than the current head, use export')
    let prev=history.at(-1)??null
    for(let iteration=history.length+1;iteration<=until;iteration++){
      const gen=join(dir,slot(iteration))
      const trained=indexed(z,iteration,dir)
      const rooms={}
      for(const room of z.room_ids){
        rooms[room]=await oneRoom(dir,z,iteration,room,trained,prev?.rooms[room],trainer,progress,calibration)
      }
      check(sha(manifest)===sha(manifestFor(z,trainer)),'league inputs changed')
      const result={iteration,manifest:sha(manifest),parent:prev?sha(prev):null,training:trained.meta,rooms}
      freeze(join(gen,'complete.json'),result)
      prev=result
    }
    return prev
  }finally{release()}
}

export function latest(dir) {
  dir=resolve(dir)
  const manifest=read(join(dir,'league.json')),z=config(manifest.config)
  check(sha(manifest)===sha(manifestFor(z,manifest.trainerDir)),'changed league assets or implementation')
  let calibration=null
  if(z.calibration_size){
    const folder=join(dir,'calibration')
    const {plan,r}=verifyScore(folder,1,calibrationSettings(z))
    calibration=calibrationRecord(z,folder,plan,r)
    check(sha(calibration)===sha(read(join(dir,'calibration.json'))),'changed calibration')
  }
  const history=[]
  for(let i=1;i<=z.max_generations;i++) {
    const gen=join(dir,slot(i)),file=join(gen,'complete.json')
    if(!existsSync(file))break
    const g=read(file),prev=history.at(-1)
    check(g.iteration===i&&g.manifest===sha(manifest)&&g.parent===(prev?sha(prev):null),'broken league chain')
    check(Object.keys(g.rooms).length===z.room_ids.length,'missing room')
    const path=join(gen,'training')
    check(g.training.cfg.deals===z.deals*i&&g.training.cfg.parent===(prev?.training.checkpoint??null)&&
      sha(g.training)===sha(read(join(path,'training.json')))&&
      hashFile(join(path,'strategy.json'))===g.training.weights&&
      hashFile(join(path,'state.bin'))===g.training.checkpoint,'training artifacts changed')
    for(const room of z.room_ids){
      const here=join(gen,'room-'+room),v=g.rooms[room],selection=read(join(here,'selection.json'))
      const base=prev?.rooms[room].champion??manifest.initial
      check(v.room===room&&v.iteration===i&&sha(v)===sha(read(join(here,'decision.json')))&&
        sha(selection)===v.selection&&sha(selection.champion)===sha(base)&&sha(v.previous)===sha(base)&&
        sha(v.development)===sha(selection.challenger)&&sha(v.counter)===sha(selection.counter)&&
        sha(v.focus)===sha(selection.focus)&&v.calibration===sha(calibration),'changed room selection')
      for(const a of [v.champion,v.development,v.counter])verifyAsset(a)
      for(const [phase,record] of [['counter',selection.counterSearch],['train',selection.training],
        ['validation',selection.validation],['holdout',v.holdout]]){
        const folder=join(here,phase)
        const blind=phase==='holdout'
        const cfg=blind?normalize({...settings(z,'holdout',i,room,'blind'),
          arms:{incumbent:base.policy,challenger:v.development.policy},baseline:'incumbent'}):undefined
        const {plan,r}=verifyScore(folder,blind?z.room_ids.length*z.max_generations:1,cfg)
        const ranking=order(r,r.config.primary)
        check(sha(record)===sha({plan:sha(plan),records:r.records,ranking})&&
          sha(ranking)===sha(read(join(folder,'ranking.json'))),'changed '+phase+' rankings')
        if(phase==='validation'){
          const best=ranking.find(x=>x.usable)
          check(best?.id===selection.selection&&sha(r.config.arms[best.id])===sha(v.development.policy)&&
            sha(bestFocus(r,best.id))===sha(v.focus),'changed selected strategy')
        }
        if(blind){
          const decision=judge(r,room,calibration)
          const delta=r.panels.find(p=>p.label===z.primary).arms.challenger.delta95
          check(sha(decision)===sha(v.decision)&&sha(delta)===sha(v.primary)&&
            sha(v.champion)===sha(decision.result==='pass'?v.development:base),'changed promotion')
        }
      }
    }
    history.push(g)
  }
  const done=readdirSync(dir).filter(f=>/^generation-\d+$/.test(f)&&existsSync(join(dir,f,'complete.json')))
  check(done.length===history.length,'generation gap')
  return {manifest,history}
}
