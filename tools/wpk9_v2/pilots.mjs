// Supplementary, non-promoting trials. No changes to the locked studies,
// no provider keys, no chargeable endpoints. Builds from published snapshots.
import {execFileSync} from 'node:child_process'
import {join,resolve} from 'node:path'
import {root,check,normalize,sha,read,freeze,hashFile,line,sum} from '../wpk9/config.mjs'
import {tables} from '../wpk9/opponents.mjs'
import {blocks} from '../wpk9/run.mjs'
import {score} from '../wpk9/metrics.mjs'
import {blockMean,critical} from '../wepoker9_rating.mjs'
import {loadRoom} from './engine.mjs'
import {compact} from './evidence.mjs'

const version=join(root,'versions/wpk9-v2'),modelStore='versions/wpk9-v2/sparring/'
const pilots=['stress','adapt','qwen','peers','phh','compute','precision','density','river','future']
const filepath=(id,folder='config')=>join(version,folder,id+'.json')
const model=(file,search=false)=>({kind:'blueprint',binary:'build/wpk2'+(search?'e':''),weights:modelStore+file+'.wpk'})
function settings(id){
  const spec=loadRoom(0).spec
  const mentor={kind:'blueprint',binary:'build/'+spec.engine,weights:'versions/wpk9-v2/models/'+spec.file}
  const common={engine:'build/wpk9_search',phase:'pilot',history:'ledger',hands:100,rotations:9,
    blocks:64,jobs:2,room_ids:[0],primary:'B',baseline:'current',arms:{current:{kind:'blueprint'},mentor}}
  switch(id){
  case 'future':
    return {...common,blocks:48,seed:82965942,lineups:['B','J','Field'],
      custom:{Field:['peer','squeeze','peer','lag','peer','cfr_wide','trap','peer']},
      guests:{peer:model('base')},baseline:'mentor',
      arms:{mentor,base:model('base'),student:model('student'),gated:{...mentor,binary:'build/wpk2_gated'},
        future:{...mentor,binary:'build/wpk2_future'}}}
  case 'river':
    return {...common,blocks:72,seed:82965781,lineups:['B','J','Field'],
      custom:{Field:['peer','squeeze','peer','lag','peer','cfr_wide','trap','peer']},
      guests:{peer:model('base')},baseline:'mentor',
      arms:{mentor,robust:{...mentor,binary:'build/wpk2_river'}}}
  case 'density':{
    const other=label=>({...mentor,weights:'versions/wpk9-v2/models/'+label+'.wpk'})
    return {...common,blocks:20,seed:82965592,primary:'A',lineups:['A','Half','Full'],
      guests:{incumbent:mentor},custom:{
        Half:Array.from({length:8},(_,k)=>k%2?'blueprint':'incumbent'),
        Full:Array(8).fill('incumbent')},baseline:'mentor',
      arms:{mentor,current:{kind:'blueprint'},aggressive:other('t7px'),ensemble:other('tnewd'),
        responsePair:model('both',true)}}
  }
  case 'precision':
    return {...common,blocks:48,seed:82965478,lineups:['B','Short','Action'],
      custom:{Short:tables.B,Action:['lag','maniac','squeeze','guide_draw','odd','station','squeeze','lag']},
      depths:{Short:Array(9).fill(25),Action:[30,24,40,60,35,30,28,50,16]},baseline:'mentor',
      arms:{mentor,integrated:{...mentor,binary:'build/wpk2_precise'}}}
  case 'compute':
    return {...common,blocks:48,seed:82965249,lineups:['B','J','Field'],
      custom:{Field:['peer','squeeze','peer','lag','peer','cfr_wide','trap','peer']},
      guests:{peer:model('base')},baseline:'mentor',
      arms:{mentor,quick:model('quick',true),deep:model('deep',true),broader:model('broader',true)}}
  case 'phh':
    return {...common,seed:82965198,clone:'versions/wpk9-v2/phh/model.json',
      lineups:['B','Pool','Split'],
      custom:{Pool:Array(8).fill('clone'),
        Split:['clone','tag','clone','cfr_narrow','clone','squeeze','clone','equity_loose']}}
  case 'stress':
    return {...common,seed:82965117,lineups:['B','D','P','C','E','Short','Deep','Wild','Solid'],
      custom:{Short:tables.B,Deep:tables.B,
        Wild:['maniac','lag','odd','maniac','station','lag','squeeze','station'],
        Solid:['nit','tag','squeeze','tag','guide_draw','squeeze','nit','tag']},
      depths:{Short:[25,120,50,210,60,100,160,35,80],Deep:Array(9).fill(250)}}
  case 'adapt':
    return {...common,seed:82965256,blocks:16,hands:400,primary:'F',lineups:['F','Fbase','Fadapt'],
      switch_at:150,baseline:'mentor',
      arms:{mentor,adaptive:{...mentor,kind:'adaptive'},hu:{...mentor,kind:'adaptive_hu'}}}
  case 'qwen':{
    const prev=read(join(root,'versions/wpk9-v1/config/llm-batch.json'))
    check(prev.llm.model==='qwen-local'&&prev.llm.endpoint==='http://127.0.0.1:18979/v1/chat/completions'
      &&prev.llm.maxUsd===0&&prev.llm.maxCalls===17000&&!prev.llm.keyEnv,'unexpected model')
    return {...common,blocks:8,hands:20,jobs:1,seed:82965145,primary:'G',
      lineups:prev.lineups,custom:prev.custom,llm:prev.llm}
  }
  case 'peers':
    return {...common,seed:read(filepath('counter')).seed_held_for_test,blocks:56,
      lineups:['B','Students','Versus','Mixed'],
      custom:{Students:Array(8).fill('apprentice'),
        Versus:['seeker','apprentice','seeker','apprentice','seeker','apprentice','seeker','apprentice'],
        Mixed:['teacher','apprentice','tag','cfr_wide','seeker','squeeze','apprentice','guide_draw']},
      guests:{apprentice:model('student'),seeker:model('seeker'),teacher:mentor},baseline:'mentor',
      arms:{mentor,base:model('base'),student:model('student'),response:model('response',true),
        reader:model('reader',true),both:model('both',true)}}
  default:throw Error('unknown supplementary trial')
  }
}

function verify(v,id){
  const c=v.config,b=c.baseline,n=c.blocks*c.rotations*c.hands
  check(v.format==='wpk2-pilot-1'&&v.id===id&&c.phase==='pilot'&&v.panels.length===c.lineups.length&&
    v.replayed===n*c.lineups.length*Object.keys(c.arms).length&&
    v.receipt==='OK '+v.replayed+' 手已复算结算 '+v.records&&
    sha(c)===sha(normalize(settings(id)))&&sha(c)===sha(normalize(read(filepath(id)))),'trial changed '+id)
  for(const s of [...Object.values(c.arms),...Object.values(c.guests)])if(s.weights)
    check(v.weights[s.weights]===hashFile(join(root,s.weights)),'changed pilot weights')
  const t=critical(c.blocks-1,.025)
  for(const [i,p] of v.panels.entries()){
    const label=p.label
    check(label===c.lineups[i]&&p.room===0&&sha(line(c,label))===sha(p.roster),'wrong pilot panel')
    const scores=p.scores
    check(sha(Object.keys(c.arms))===sha(Object.keys(p.arms))&&scores.length===c.blocks,'wrong pilot arms')
    for(const [k,a] of Object.entries(p.arms)){
      const net=scores.flatMap(x=>x[k]),avg=s=>100*sum(s)/(6*c.rotations*c.hands)
      const xs=scores.map(s=>avg(s[k]))
      const delta=xs.map((x,i)=>x-avg(scores[i][b]))
      const diff=blockMean(delta,t)
      const mean=blockMean(xs,t)
      check(a.complete&&a.hands===n&&net.length===c.blocks*c.rotations&&
        net.every(Number.isSafeInteger)&&sum(net)===a.chips&&Math.abs(mean.mean-a.bb100)<1e-7&&
        sha(mean)===sha(a.absolute95)&&sha(diff)===sha(a.delta95)&&sha(delta)===sha(a.pairedBlocks),
        'block score mismatch '+id+'/'+label+'/'+k)
      if(c.hands===100){
        const x=net.slice().sort((a,b)=>a-b)
        const tail=-sum(x.map((y,j)=>y*Math.min(1,Math.max(0,n/2000-j))))/(6*n/2000)
        check(Math.abs(a.es5-tail)<1e-7&&Math.abs(a.profit100-net.filter(x=>x>0).length/net.length)<1e-7,
          'incorrect window statistics')
      }
    }
  }
  if(c.llm)check(v.usage&&v.usage.calls<=c.llm.maxCalls&&v.corpus?.model==='74a4da8c9fdbcd15bd1f6d01d621410d31c6fc00986f5eb687824e7b93d7a9db',
    'missing local LLM evidence')
  if(id==='phh')check(v.pool===hashFile(join(root,c.clone)),'population changed')
  if(id==='future')check(v.panels.every(p=>p.arms.future.profiles.tags.trigger_future>0&&
    p.arms.gated.profiles.tags.trigger_proxy>0)&&['future','gated'].every(k=>
      /^[a-f0-9]{64}$/.test(v.solvers[k])),'continuation engine missing')
  if(id==='river')check(v.panels.every(p=>p.arms.robust.profiles.tags.trigger_river_game>0)&&
    /^[a-f0-9]{64}$/.test(v.solver),'missing river solver')
  if(id==='precision')check(v.table===hashFile(join(version,'precision/preflop.wpo'))&&
    v.panels.every(p=>p.arms.integrated.profiles.tags.trigger_integrated>0)&&
    /^[a-f0-9]{64}$/.test(v.integrator),'missing showdown integration')
  return v
}
function capture(id,dir,output) {
  const plan=read(join(dir,'plan.json'))
  check(sha(normalize(settings(id)))===sha(plan.config),'wrong trial input')
  const receipt=execFileSync(process.execPath,['tools/wpk9.mjs','verify',dir,'--ledger','--inputs'],
    {cwd:root,encoding:'utf8'}).trim()
  const result=score(dir,plan)
  const data=compact(result)
  const digests=[]
  for(const [i,p] of data.panels.entries()){
    p.roster=line(data.config,p.label)
    p.scores=[]
    for(const [k,a] of Object.entries(p.arms)){
      const profile=result.panels[i].arms[k].profiles
      a.profiles.adapters=profile.adapters??{}
      a.profiles.reasons=profile.reasons??{}
    }
  }
  for(const b of blocks(dir,plan)){
    digests.push(sha(b))
    for(const [j,p] of b.panels.entries()){
      data.panels[j].scores.push(Object.fromEntries(Object.entries(p.results).map(([k,rows])=>[k,rows.map(v=>v.chips)])))
    }
  }
  check(sha(digests)===data.records,'pilot ledgers changed')
  const weights=Object.fromEntries(Object.entries(plan.inputs.sources).filter(([x])=>x.endsWith('.wpk')))
  const extra=data.config.llm?{usage:read(join(dir,'usage.json')),corpus:read(join(dir,'corpus.json'))}:{}
  if(id==='phh')extra.pool=plan.inputs.sources[plan.config.clone]
  if(id==='future')extra.solvers=Object.fromEntries(['future','gated'].map(
    k=>[k,plan.inputs.sources[plan.config.arms[k].binary]]))
  if(id==='river')extra.solver=plan.inputs.sources[plan.config.arms.robust.binary]
  if(id==='precision'){
    extra.table=hashFile(join(version,'precision/preflop.wpo'))
    extra.integrator=plan.inputs.sources[plan.config.arms.integrated.binary]
  }
  const out={...data,format:'wpk2-pilot-1',id,receipt,weights,...extra}
  freeze(output,verify(out,id))
  return out
}
const [op,id,dir,output]=process.argv.slice(2)
if(op==='plan'){
  for(const key of pilots){
    const c=settings(key)
    normalize(c)
    freeze(filepath(key),c)
    console.log('pilot',key,c.blocks*c.rotations*c.hands*c.lineups.length*Object.keys(c.arms).length)
  }
}else if(op==='capture'&&pilots.includes(id)&&dir&&output){
  const r=capture(id,resolve(dir),resolve(output))
  console.log('PASS',id,r.replayed,r.records)
}else if(op==='verify'){
  for(const key of pilots){
    const trial=verify(read(filepath(key,'evidence')),key)
    console.log('PASS',key,trial.replayed)
  }
}else throw Error('pilots.mjs plan | capture NAME RUN OUTPUT.json | verify')

