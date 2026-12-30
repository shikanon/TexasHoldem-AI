// An additional, separately sealed experiment. The earlier seven tests
// and the launch status of their static policies are never modified.
import {join,resolve} from 'node:path'
import {existsSync,mkdirSync} from 'node:fs'
import {execFileSync} from 'node:child_process'
import {root,check,normalize,read,freeze,sha,hashFile,provenance} from '../wpk9/config.mjs'
import {runtime,play,roster} from '../wpk9/play.mjs'
import {lock,blocks,blockPath,validateBlock,loadBlock,verifyLedger} from '../wpk9/run.mjs'
import {score} from '../wpk9/metrics.mjs'
import {compact,judge,examDigest,judges} from '../wpk9_v2/evidence.mjs'
import {panel,verifyRunouts} from '../wpk9_v2/verify.mjs'
import {loadRoom} from '../wpk9_v2/engine.mjs'
import {config,engines,tracker} from './controller.mjs'

const v=join(root,'versions/wpk9-v2'),store=join(v,'session')
const trainer=resolve(process.env.TRAINER_DIR??join(root,'../TexasHoldem-Trainer'))
const policy=join(store,'policy.json')
const source=join(v,'config/room0.json')
const references=join(v,'evidence/references.json')
const seed=687312513,original=read(source)
const plain=original.arms.champion
function setup(smoke){
  return normalize({...original,baseline:'plain',seed:smoke?687311996:seed,blocks:smoke?1:320,
    phase:smoke?'pilot':'holdout',rotations:smoke?1:9,arms:{plain,champion:{...plain,kind:'adaptive_hu'}}})
}
function identity(){
  return {format:'wpk2-session-policy-1',config,weights:loadRoom(0).spec.sha256,
    history:hashFile(join(v,'history/history.wph'))}
}
function sources(){
  return Object.fromEntries(['controller.mjs','profile.mjs','trial.mjs'].map(x=>'tools/wpk9_session/'+x)
    .concat(['tools/wepoker9_stats.mjs','tools/wpk9_history/worker.cpp','include/wpk9_history/style.hpp',
      'tools/wpk9_v2/verify.mjs','tools/wpk9_v2/engine.mjs']).map(k=>[k,hashFile(join(root,k))]))
}
function sealed(){
  const binaries=['build/wpk2e','build/wpk2_history']
  return {format:'wpk2-session-test-1',settings:setup(false),policy:identity(),sources:sources(),judges:judges(),
    executables:Object.fromEntries(binaries.map(k=>[k,hashFile(join(root,k))])),
    calibration:hashFile(references),comparisons:18}
}
function toolsCheck(r,local=false){
  const {executables,...rest}=r
  check(sha(rest)===sha({format:'wpk2-session-test-1',settings:setup(false),policy:identity(),sources:sources(),
    judges:judges(),calibration:hashFile(references),comparisons:18})&&sha(read(policy))===sha(identity())&&
    Object.keys(executables).length===2&&['build/wpk2e','build/wpk2_history'].every(
      k=>/^[a-f0-9]{64}$/.test(executables[k])&&(!local||hashFile(join(root,k))===executables[k])),
    'session assumptions changed')
}

async function trial(base,smoke){
  const dir=join(base,'session')
  const spec=read(join(base,'protocol.json'))
  toolsCheck(spec,true)
  const c=setup(smoke)
  const free=lock(dir)
  let rt,hero
  try{
    rt=await runtime(c,trainer)
    hero=engines()
    const external=structuredClone(rt.extras.identity)
    const key='3-flop_only'
    const projection=rt.projection?.identity??null
    const table=external.gtopen[key]
    check(table&&!table.missing,'missing room projection')
    external.gtopen={[key]:table}
    const prepare=()=>({version:'wpk9-1.1',config:c,inputs:provenance(c,trainer),external,projection,
                       protocol:sha(spec),sessionLayer:spec.policy.history})
    const plan=prepare()
    check(examDigest(plan,0)===read(references).exams[0],'wrong examiner pool')
    freeze(join(dir,'plan.json'),plan)
    for(let b=0;b<c.blocks;b++){
      const path=blockPath(dir,b)
      if(existsSync(path)){loadBlock(dir,plan,b);continue}
      const data={index:b,plan:sha(plan),panels:[]}
      for(const label of c.lineups){
        const results={plain:[],champion:[]}
        for(let j=0;j<c.rotations;j++){
          const rotation=(b+j)%9
          for(let i=0;i<2;i++){
            const id=(i+j+b)%2?'champion':'plain'
            const lane={...rt,
              worker:p=>p===c.arms[id]?hero.primary:rt.worker(p),
              api:{createAgent(opts){
                if(opts.seat!==(2+rotation)%9)return rt.api.createAgent(opts)
                check(id==='champion'&&opts.kind==='adaptive_hu','unexpected acting model')
                return tracker(opts.seat,hero.extra)
              }}}
            const result=await play(lane,c,trainer,b,0,label,rotation,id)
            if(id==='champion'){
              const stats=result.stats.adapters[(2+rotation)%9]
              check(stats?.kind==='session'&&stats.hands===c.hands,'missing completed hands')
            }
            results[id][j]=result
          }
        }
        data.panels.push({room:0,label,roster:roster(c,label,b),results})
      }
      validateBlock(plan,b,data)
      freeze(path,{hash:sha(data),data})
      console.log(new Date().toISOString(),'session',(b+1)+'/'+c.blocks)
    }
    toolsCheck(spec,true)
    check(sha(prepare())===sha(plan),'changed judges')
    if(smoke){
      const n=await verifyLedger(dir,plan)
      const result=score(dir,plan)
      check(n===600&&result.panels.every(p=>{
        const a=p.arms.champion
        return a.profiles.adapters['hero/session']?.adjusted>0&&!a.search.fallbacks&&!a.search.limited
      }),'session integration failure')
      console.log('PASS isolated session smoke',n)
    }
  }finally{rt?.close();hero?.close();free()}
}

async function capture(base){
  const dir=join(base,'session')
  const spec=read(join(base,'protocol.json'))
  toolsCheck(spec,true)
  const plan=read(join(dir,'plan.json'))
  const calibration=read(references)
  const exam=examDigest(plan,0)
  check(sha(plan.config)===sha(setup(false))&&sha(spec)===plan.protocol&&exam===calibration.exams[0]&&
        sha(plan.inputs)===sha(provenance(plan.config,trainer)),'changed session policy')
  const profile=read(join(base,'session.profile.json'))
  check(profile.code===0&&profile.command==='trial'&&profile.samples>0,'incomplete profile')
  const count=await verifyLedger(dir,plan)
  const report=score(dir,plan)
  const data=compact(report)
  check(count===report.replayed&&data.comparisons===18,'missing records')
  const chips=Object.fromEntries(plan.config.lineups.map(k=>[k,[]]))
  const records=[]
  for(const b of blocks(dir,plan)){
    records.push(sha(b))
    for(const p of b.panels)chips[p.label].push({block:b.index,scores:Object.fromEntries(
      Object.entries(p.results).map(([id,rows])=>[id,rows.map(x=>x.chips)]))})
  }
  check(sha(records)===report.records,'receipt changed')
  for(const [i,p] of data.panels.entries())
    p.arms.champion.profiles.history=report.panels[i].arms.champion.profiles.adapters['hero/session']
  const decision=judge(report,0,calibration,profile)
  const result={...data,key:'session',profile,decision,chips,exam,protocol:sha(spec),
                receipt:'OK '+count+' 手已复算结算 '+report.records}
  freeze(join(base,'session.json'),result)
  console.log('PASS',result.replayed,result.decision)
}
function verify(base){
  const spec=read(join(base,'protocol.json'))
  toolsCheck(spec)
  const r=read(join(base,'session.json'))
  const cal=read(references)
  check(r.protocol===sha(spec)&&r.key==='session'&&r.exam===cal.exams[0]&&r.replayed===1728000&&
    sha(r.config)===sha(spec.settings)&&r.receipt==='OK '+r.replayed+' 手已复算结算 '+r.records&&
    r.panels.length===3&&r.comparisons===18,'bad session evidence')
  for(const [i,p] of r.panels.entries()){
    check(p.room===0&&r.config.lineups[i]===p.label,'wrong exam')
    panel(p,r.chips[p.label],r.config,spec.comparisons,true)
    const a=p.arms.champion
    const h=a.profiles.history
    check(h.hands===a.hands&&h.adjusted>0&&h.changed<=h.adjusted&&
      h.decisions<=a.search.decisions&&h.fallbacks<=a.search.fallbacks,'wrong session coverage')
  }
  check(sha(r.decision)===sha(judge(r,0,cal,r.profile)),'different decision')
  verifyRunouts(base,r)
  console.log('PASS session study',r.replayed,r.decision.result)
}
const [op,arg]=process.argv.slice(2)
const base=arg?resolve(arg):store
if(op==='prepare'){
  mkdirSync(base,{recursive:true})
  freeze(policy,identity())
  const plan=sealed()
  freeze(join(base,'protocol.json'),plan)
  console.log('locked session',sha(plan))
}else if(op==='trial'||op==='smoke'){
  check(arg,'expected isolated output directory')
  await trial(base,op==='smoke')
}else if(op==='run'){
  check(arg,'expected output')
  const p=join(base,'session.profile.json')
  if(!existsSync(p))execFileSync(process.execPath,['tools/wpk9_session/profile.mjs',p,'trial',base],{cwd:root,stdio:'inherit'})
  if(!existsSync(join(base,'session.json')))await capture(base)
}else if(op==='verify')verify(base)
else throw Error('expected prepare, smoke, run, trial or verify')
