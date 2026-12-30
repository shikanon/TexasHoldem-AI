// Two independent paired studies, each with its own deal stream. All arms
// use the one-pass engine. The seating, deal and settlement are unchanged.
import {join,resolve} from 'node:path'
import {existsSync,readdirSync} from 'node:fs'
import {execFileSync} from 'node:child_process'
import {root,check,normalize,read,freeze,sha,hashFile,provenance,sum} from '../wpk9/config.mjs'
import {runtime,play,roster} from '../wpk9/play.mjs'
import {lock,blocks,blockPath,validateBlock,loadBlock,verifyLedger} from '../wpk9/run.mjs'
import {score} from '../wpk9/metrics.mjs'
import {compact,judge,examDigest,judges} from '../wpk9_v2/evidence.mjs'
import {panel,verifyRunouts} from '../wpk9_v2/checks.mjs'
import {engine,assets,seatAgent} from './controller.mjs'
import {design,select} from './select.mjs'
const v=join(root,'versions/wpk9-v2'),store=join(v,'combined')
const trainer=resolve(process.env.TRAINER_DIR??join(root,'../TexasHoldem-Trainer'))
const references=join(v,'evidence/references.json')
const original=read(join(v,'config/room0.json'))
const binary='build/wpk2_combined'
const controls=Object.keys(design.tests)
const copies=design.blocks*9*100*3*2
const files=xs=>Object.fromEntries(xs.map(k=>[k,hashFile(join(root,k))]))
const code=['controller.mjs','profile.mjs','trial.mjs','select.mjs','worker.cpp'].map(
  k=>'tools/wpk9_combined/'+k).concat(['tools/wpk9_session/controller.mjs','tools/wepoker9_stats.mjs',
  'tools/wpk9_v2/verify.mjs','tools/wpk9_v2/checks.mjs','tools/wpk9_v2/engine.mjs','include/wpk9_field/public.hpp',
  'include/wpk9_field/search.hpp','include/wpk9_table/context.hpp','include/wpk9_table/network.hpp',
  'include/wpk9_history/style.hpp','include/hu/decision.hpp'],
  readdirSync(join(root,'include/wpk9_v2')).filter(k=>k.endsWith('.hpp')).sort()
    .map(k=>'include/wpk9_v2/'+k))


function settings(key,smoke=false){
  check(controls.includes(key),'unknown control')
  const arm={kind:'adaptive_hu',binary,weights:original.arms.champion.weights}
  return normalize({...original,baseline:key,seed:design.tests[key]-(smoke?31:0),
    blocks:smoke?1:design.blocks,rotations:smoke?1:9,phase:smoke?'pilot':'holdout',
    arms:{[key]:{...arm},champion:{...arm}}})
}
function proposal(){
  const spec=read(join(store,'design.json'))
  check(sha(spec)===sha({design,source:hashFile(join(root,'tools/wpk9_combined/select.mjs'))}),
    'preflop selection rule changed')
  return sha(spec)
}
function seal(digest){
  return {format:'wpk2-combined-study-1',proposal:proposal(),policy:select(),
    controls:Object.fromEntries(controls.map(k=>[k,assets(k)])),
    settings:Object.fromEntries(controls.map(k=>[k,settings(k)])),source:files(code),judges:judges(),
    calibration:hashFile(references),binary:digest,comparisons:design.comparisons}
}
function validate(base,local){
  const spec=read(join(base,'protocol.json'))
  check(/^[a-f0-9]{64}$/.test(spec.binary)&&(!local||hashFile(join(root,binary))===spec.binary)&&
    sha(spec)===sha(seal(spec.binary))&&sha(spec.policy)===sha(read(join(store,'policy.json'))),
    'combined protocol drift')
  return spec
}

async function trial(base,key,smokeMode){
  const dir=join(base,key),smoke=!!smokeMode
  const c=settings(key,smoke)
  const spec=smoke?{policy:assets(smokeMode), proposal:proposal()}:validate(base,true)
  const free=lock(dir)
  const solvers={}
  let rt
  try{
    rt=await runtime(c,trainer)
    solvers[key]=engine(key)
    solvers.champion=engine(spec.policy.mode)
    const prepare=()=>{
      const external=structuredClone(rt.extras.identity)
      const entry=external.gtopen['3-flop_only']
      check(entry&&!entry.missing,'missing external pool')
      external.gtopen={'3-flop_only':entry}
      return {version:'wpk9-1.1',config:c,inputs:provenance(c,trainer),
        external,projection:rt.projection?.identity??null,protocol:sha(spec),mode:spec.policy.mode}
    }
    const plan=prepare()
    check(examDigest(plan,0)===read(references).exams[0],'unmatched examiner identity')
    freeze(join(dir,'plan.json'),plan)
    for(let b=0;b<c.blocks;b++){
      const path=blockPath(dir,b)
      if(existsSync(path)){loadBlock(dir,plan,b);continue}
      const data={index:b,plan:sha(plan),panels:[]}
      for(const label of c.lineups){
        const results={[key]:[],champion:[]}
        for(let j=0;j<c.rotations;j++){
          const rotation=(b+j)%9,seat=(2+rotation)%9
          for(let i=0;i<2;i++){
            const id=(i+j+b)%2?'champion':key
            const agent=seatAgent(seat,solvers[id])
            const lane={...rt,
              worker:p=>p===c.arms[id]?agent:rt.worker(p),
              api:{createAgent(opts){
                if(opts.seat!==seat)return rt.api.createAgent(opts)
                check(opts.kind==='adaptive_hu','wrong history hook')
                // Only receive settlements through the observer interface.
                // The native reply has already selected the final action.
                return {observe:agent.observe,stats:agent.stats,close:agent.close,
                  async decide({q,base,sequence}){
                    check(q.seat===seat&&agent.stats().hands+1===sequence&&base.actor===seat,
                      'unsynchronized observer')
                    return {action:base.action}
                  }}
              }}}
            const row=await play(lane,c,trainer,b,0,label,rotation,id)
            check(row.stats.adapters[seat]?.hands===c.hands,'incomplete public receipts')
            results[id][j]=row
          }
        }
        data.panels.push({room:0,label,roster:roster(c,label,b),results})
      }
      validateBlock(plan,b,data)
      freeze(path,{hash:sha(data),data})
      console.log(new Date().toISOString(),key,(b+1)+'/'+c.blocks)
    }
    check(sha(plan)===sha(prepare()),'changed input files')
    if(!smoke){validate(base,true);return}
    const count=await verifyLedger(dir,plan),r=score(dir,plan,2)
    check(count===600&&r.replayed===count&&r.comparisons===design.comparisons,'smoke ledger count')
    let coverage=0
    for(const p of r.panels)for (const [k,v] of Object.entries(p.arms)){
      const o=v.profiles.adapters['hero/combined']
      check(!v.search.fallbacks&&!v.search.limited&&o.decisions===v.search.decisions&&!o.fallbacks,
        'solver error or missing observer')
      if(k==='plain')check(o.adjusted===0,'static arm changed')
      if(k==='heads')check(!o.signals.multi&&!o.signals.table,'single-opponent arm changed')
      if(k==='champion')coverage+=o.signals.multi??0
    }
    check(coverage>0,'missing multiway history coverage')
    console.log('PASS combined smoke',key,smokeMode,count,coverage)
  }finally{rt?.close();for(const w of Object.values(solvers))w.close();free()}
}


async function archive(base,key){
  const dir=join(base,key),spec=validate(base,true)
  const plan=read(join(dir,'plan.json')),reference=read(references)
  const exam=examDigest(plan,0)
  check(exam===reference.exams[0]&&sha(plan.config)===sha(spec.settings[key])&&
    sha(plan.inputs)===sha(provenance(plan.config,trainer))&&plan.protocol===sha(spec)&&
    plan.mode===spec.policy.mode,'missing decision binding')
  const profile=read(join(base,key+'.profile.json'))
  check(profile.command==='trial'&&profile.code===0&&profile.samples>0,'incomplete study')
  const count=await verifyLedger(dir,plan)
  const result=score(dir,plan,controls.length)
  check(count===copies&&result.replayed===count&&result.comparisons===design.comparisons,
    'incomplete ledger or wrong family size')
  const compacted=compact(result)
  const chips=Object.fromEntries(plan.config.lineups.map(label=>[label,[]]))
  const records=[]
  for(const b of blocks(dir,plan)){
    records.push(sha(b))
    for(const p of b.panels){
      const scores=Object.fromEntries(Object.entries(p.results).map(
        ([id,rows])=>[id,rows.map(row=>row.chips)]))
      chips[p.label].push({block:b.index,scores})
    }
  }
  check(sha(records)===result.records,'changed ledger')
  for(const [i,p] of compacted.panels.entries())for(const [k,a] of Object.entries(p.arms))
    a.profiles.observation=result.panels[i].arms[k].profiles.adapters['hero/combined']
  const decision=judge(result,0,reference,profile)
  const receipt='OK '+count+' 手已复算结算 '+result.records
  freeze(join(base,key+'.json'),{...compacted,key,profile,decision,chips,exam,protocol:sha(spec),receipt})
  console.log('PASS',key,result.replayed,decision)
}

function verify(base,key){
  const spec=validate(base,false),r=read(join(base,key+'.json')),ref=read(references)
  check(r.key===key&&r.replayed===copies&&r.comparisons===design.comparisons&&r.multiple===2&&
    r.protocol===sha(spec)&&r.exam===ref.exams[0]&&sha(r.config)===sha(spec.settings[key])&&
    r.receipt==='OK '+copies+' 手已复算结算 '+r.records&&r.panels.length===3,
    'unexpected receipt')
  for(const [i,p] of r.panels.entries()){
    check(p.room===0&&p.label===r.config.lineups[i]&&Object.keys(p.arms).join()===key+',champion',
      'unrecognized test')
    panel(p,r.chips[p.label],r.config,design.comparisons,true)
    for(const [k,a] of Object.entries(p.arms)){
      const o=a.profiles.observation
      check(o.hands===a.hands&&o.decisions+o.fallbacks===a.search.decisions&&
        o.fallbacks===a.search.fallbacks&&o.adjusted===sum(Object.values(o.signals))&&
        o.decisions===o.adjusted+sum(Object.values(o.reasons)),'bad observation counts')
      for(const [tag,n] of Object.entries({...o.reasons,...o.signals}))
        check(n===a.profiles.tags['trigger_'+tag],'wrong observation coverage')
      if(k==='plain')check(!o.adjusted,'static mode changed')
      if(k==='heads')check(o.signals.heads>0&&!o.signals.multi&&!o.signals.table,'multiway leakage')
      if(k==='champion')check(o.signals.heads>0&&o.signals.multi>0&&
        !!o.signals.table===!!spec.policy.table,'wrong combined components')
    }
  }
  check(sha(r.decision)===sha(judge(r,0,ref,r.profile)),'judging mismatch')
  verifyRunouts(base,r)
  console.log('PASS combined',key,r.replayed,r.decision.result)
}

const [op,out,k,mode]=process.argv.slice(2)
const base=out?resolve(out):store
if(k)check(controls.includes(k),'expected plain or heads')
if(op==='prepare'){
  check(out,'expected working directory')
  for(const task of [['tools/wpk9_table/trial.mjs','verify'],['tools/wpk9_field/trial.mjs','verify']])
    execFileSync(process.execPath,task,{cwd:root,stdio:'inherit'})
  const protocol=seal(hashFile(join(root,binary)))
  freeze(join(store,'policy.json'),protocol.policy)
  // A later rebuild can differ at the executable level. Keep the originally
  // measured executable bound to the archive and bind this build only in out.
  if(!existsSync(join(store,'protocol.json')))freeze(join(store,'protocol.json'),protocol)
  freeze(join(base,'protocol.json'),protocol)
  console.log('locked',sha(validate(base,true)),protocol.policy.mode)
}else if(op==='smoke'){
  check(out&&k&&['field','full'].includes(mode),'expected smoke directory, control and mode')
  await trial(base,k,mode)
}else if(op==='trial'||op==='run'){
  check(out&&k&&!mode,'expected output directory and control')
  validate(base,true)
  if(op==='trial')await trial(base,k)
  else {
    const profile=join(base,k+'.profile.json')
    if(!existsSync(profile))execFileSync(process.execPath,
      ['tools/wpk9_combined/profile.mjs',profile,'trial',base,k],{cwd:root,stdio:'inherit'})
    if(!existsSync(join(base,k+'.json')))await archive(base,k)
  }
}else if(op==='verify'){
  for(const key of k?[k]:controls)verify(base,key)
}else throw Error('expected prepare, trial, run, smoke or verify')

