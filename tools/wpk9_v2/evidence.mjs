// v1 owns the dealer, information projection and receipts. This module
// combines the verified blocks under the predeclared family size.
import {join,resolve} from 'node:path'
import {pathToFileURL} from 'node:url'
import {execFileSync} from 'node:child_process'
import {blocks} from '../wpk9/run.mjs'
import {assess,score,gates} from '../wpk9/metrics.mjs'
import {check,freeze,read,sha,sum,root,normalize,hashFile,line,rooms} from '../wpk9/config.mjs'
import {critical,blockMean} from '../wepoker9_rating.mjs'

export function opponents(c) {
  return {panels:c.lineups.map(k=>[k,line(c,k)]),guests:c.guests,depths:c.depths,
    depth:c.depth_bb,rotation:c.rotations,mode:c.balance,hands:c.hands,
    primary:c.primary,strong:c.strong,external:c.external,engine:c.engine,
    switch_at:c.switch_at,clone:c.clone,iterations:c.iterations,budget:c.budget_ms}
}

// Bind the examiners, replay engine and dealer as well as their names.
// All six rooms were calibrated together. Only one GTOpen table (or none
// for fixed fees) belongs to any one confirmation experiment.
export function examDigest(plan,room){
  const {ante,mode}=rooms[room]
  const {gtopen,...other}=plan.external
  const table=mode==='fixed100'?null:gtopen[ante+'-'+mode]
  check(table!==undefined&&other.cfr_wide&&other.cfr_narrow,'missing external examiner')
  const {sources,...common}=plan.inputs
  const files={...sources}
  const target=plan.config.arms.champion
  for(const file of [target?.weights,target?.binary]){
    if(file&&file!==plan.config.engine&&!Object.values(plan.config.guests).some(
      g=>g.weights===file||g.binary===file))delete files[file]
  }
  return sha({common,files,other,table,projection:plan.projection})
}

export function judges(){
  return Object.fromEntries(['tools/wpk9_v2/league.mjs','tools/wpk9_v2/evidence.mjs',
    'tools/wpk9/metrics.mjs','tools/wpk9/ledger.mjs','tools/wpk9/profile.mjs',
    'tools/wepoker9_rating.mjs','tools/wpk9.mjs'].map(k=>[k,hashFile(join(root,k))]))
}

export function calibrate(dir,plan,count){
  const c=plan.config
  const ids=Object.keys(c.arms)
  check(c.phase==='validation'&&c.blocks>=40&&c.hands===100&&c.rotations===9&&
    c.balance==='carry'&&c.history==='ledger'&&ids.length>=2&&c.strong.length,'invalid calibration')
  check(Number.isSafeInteger(count)&&count>=ids.length*c.room_ids.length*c.strong.length,'invalid family')
  const rows=c.room_ids.flatMap(room=>c.strong.flatMap(label=>ids.map(arm=>({room,label,arm,data:[]}))))
  const commits=[]
  for(const b of blocks(dir,plan)){
    commits.push(sha(b))
    for(const {room,label,arm,data} of rows) {
      const net=t=>sum(b.panels.find(p=>p.room===room&&p.label===t).results[arm].map(z=>z.chips))/(6*c.rotations)
      data.push(net(label)-net(c.primary))
    }
  }
  check(commits.length===c.blocks,'incomplete calibration')
  const exams=Object.fromEntries(c.room_ids.map(id=>[id,examDigest(plan,id)]))
  return {format:'wpk2-calibration-1',config:c,plan:sha(plan),records:sha(commits),exams,count,checks:rows.map(
    ({room,label,arm,data})=>({room,label,arm,data,...blockMean(data,critical(c.blocks-1,.05/count))}))}
}

function verify(dir) {
  return execFileSync(process.execPath,[join(root,'tools/wpk9.mjs'),'verify',dir,'--ledger','--inputs'],
    {cwd:root,encoding:'utf8',maxBuffer:1024*1024}).trim()
}

export function judge(result,room,cal,profile) {
  const c=result.config
  const d=assess(result,'champion',room)
  const reference=cal.checks.filter(v=>v.room===room)
  check(sha(opponents(cal.config))===sha(opponents(c))&&cal.config.seed!==c.seed&&
    reference.length===Object.keys(cal.config.arms).length*c.strong.length,
    'unmatched or incomplete opponent calibration')
  d.checks.calibrated=reference.every(x=>x.upper!=null&&x.upper<0)?true:null
  d.checks.ledger=c.history==='ledger'
  d.checks.peak=profile.code===0&&profile.samples>=1&&profile.peakKiB>0&&profile.peakKiB<=2*1024*1024
  for(const p of result.panels){
    if(p.room!==room)continue
    const hero=p.arms.champion
    d.checks['budget/'+p.label]=hero.search.limited===0
    if(p.label==='Fresh')d.checks.fresh=hero.delta?.lower==null?null:
      hero.delta.lower>0?true:hero.delta.upper<=0?false:null
    if(!c.strong.includes(p.label))continue
    const rivals=line(c,p.label).filter(x=>/^(cfr_|gtopen)/.test(x))
    d.checks['rivals/'+p.label]=Object.values(p.arms).every(a=>rivals.every(id=>{
      const v=a.profiles.usage[id]
      return v?.lookup>0&&v.hit/v.lookup>=1-c.max_fallback
    }))?true:null
  }
  d.result=gates(d.checks)
  return d
}

export function compact(result){
  const panels=result.panels.map(p=>({room:p.room,label:p.label,
    arms:Object.fromEntries(Object.entries(p.arms).map(([id,a])=>{
      const {pairedBlocks,profiles,...values}=a
      const hero=Object.fromEntries(Object.entries(profiles.hero??{}).filter(([k])=>
        /^(vpip|pfr|rfi|rfi_[A-Z0-9+]+|three_bet|limp|four_bet|wtsd)(?:_n)?$/.test(k)))
      return [id,{...values,pairedBlocks,profiles:{hero,tags:profiles.tags,usage:profiles.usage}}]
    }))}))
  return {...result,panels}
}

// A few kilobytes of net chips are sufficient to independently recompute
// the paired estimates, win counts and both ES bounds without a Trainer.
function windows(dir,plan,result){
  const ledger=Object.fromEntries(plan.config.lineups.map(label=>[label,[]]))
  const commits=[]
  for(const data of blocks(dir,plan)){
    commits.push(sha(data))
    for(const {label,results} of data.panels){
      ledger[label].push({block:data.index,scores:Object.fromEntries(Object.entries(results).map(
        ([k,rs])=>[k,rs.map(r=>r.chips)]))})
    }
  }
  check(result.records===sha(commits),'block changed while archiving summaries')
  return ledger
}

function main(args) {
  const [op,dir0,file,a,b,c,output]=args
  const dir=resolve(dir0)
  const plan=read(join(dir,'plan.json'))
  if(op==='calibrate'){
    const receipt=verify(dir)
    const cal=calibrate(dir,plan,Number(a))
    freeze(file,{...cal,receipt})
    console.log(cal.checks)
    return
  }
  check(op==='judge'&&output,'usage: judge RUN PROTOCOL KEY CALIBRATION PROFILE OUTPUT')
  const protocol=read(file)
  const spec=protocol.tests[a]
  const settings=normalize(read(join(root,spec.config)))
  const room=settings.room_ids[0]
  const count=protocol.family
  check(settings.phase==='holdout'&&settings.room_ids.length===1&&settings.lineups.length===3&&
    settings.primary==='B'&&settings.lineups.includes('Fresh')&&settings.strong.includes('Challenge')&&
    sha(settings)===sha(plan.config)&&spec.hash===hashFile(join(root,spec.config))&&
    spec.weights===hashFile(join(root,settings.arms.champion.weights))&&
    spec.binary===hashFile(join(root,settings.arms.champion.binary))&&
    spec.calibration===hashFile(b)&&count>=Object.keys(protocol.tests).length&&
    sha(judges())===sha(protocol.judges),'protocol mismatch')
  const profile=read(c)
  const calibration=read(b)
  const exam=examDigest(plan,room)
  check(exam===calibration.exams[room],'examiner changed since calibration')
  const receipt=verify(dir)
  const result=score(dir,plan,count)
  const decision=judge(result,room,calibration,profile)
  const chips=windows(dir,plan,result)
  freeze(output,{...compact(result),receipt,profile,decision,exam,key:a,protocol:sha(protocol),calibration:sha(calibration),chips})
  console.log(JSON.stringify({key:a,hands:result.replayed,decision}))
}
if(process.argv[1]&&pathToFileURL(resolve(process.argv[1])).href===import.meta.url)main(process.argv.slice(2))

