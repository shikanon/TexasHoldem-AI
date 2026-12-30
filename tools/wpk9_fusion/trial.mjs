// Five fresh paired studies. Calibration and the first-stage verdicts
// remain frozen. The fusion policy is selected only by the pilot league.
import {join,resolve} from 'node:path'
import {existsSync} from 'node:fs'
import {execFileSync} from 'node:child_process'
import {root,check,normalize,read,freeze,sha,hashFile,provenance,sum} from '../wpk9/config.mjs'
import {runtime,play,roster} from '../wpk9/play.mjs'
import {lock,blocks,blockPath,validateBlock,loadBlock,verifyLedger} from '../wpk9/run.mjs'
import {score} from '../wpk9/metrics.mjs'
import {compact,judge,examDigest,judges} from '../wpk9_v2/evidence.mjs'
import {panel,verifyRunouts} from '../wpk9_v2/checks.mjs'
import {assets,selected} from '../wpk9_combined/controller.mjs'
import {players} from './controller.mjs'
import {design,validateDesign} from './select.mjs'
import {dir as store,selectedResponse,weights,components} from './pilot.mjs'

const v=join(root,'versions/wpk9-v2')
const trainer=resolve(process.env.TRAINER_DIR??join(root,'../TexasHoldem-Trainer'))
const references=join(v,'evidence/references.json')
const original=read(join(v,'config/room0.json'))
const controls=Object.keys(design.tests)
const copies=design.blocks*9*100*3*2
const legacy=k=>['normal','current'].includes(k)
const policy=binary=>({kind:'adaptive_hu',binary,weights})
function settings(key,smoke=false){
  check(controls.includes(key),'unknown comparison')
  const control=key==='normal'?read(join(v,'config/main.json')).arms.normal:
    key==='current'?original.arms.current:policy('build/wpk2_combined')
  return normalize({...original,baseline:key,seed:design.tests[key]-(smoke?37:0),
    bootstrap:design.bootstrap,blocks:smoke?1:design.blocks,rotations:smoke?1:9,phase:smoke?'pilot':'holdout',
    arms:{[key]:control,champion:policy('build/wpk2_fusion')}})
}
function seal(binary){
  const source=components(false).source
  for(const k of ['verify','checks'])source[k]=hashFile(join(root,'tools/wpk9_v2/'+k+'.mjs'))
  for(const k of ['trial','profile','select'])
    source[k]=hashFile(join(root,'tools/wpk9_fusion/'+k+'.mjs'))
  return {format:'wpk2-fusion-final-1',proposal:validateDesign(),mode:selectedResponse(),
    combined:selected(),controls:{plain:assets('plain'),heads:assets('heads'),combined:assets(selected())},
    settings:Object.fromEntries(controls.map(k=>[k,settings(k)])),
    pilot:hashFile(join(store,'pilot.json')),source,judges:judges(),
    calibration:hashFile(references),binary,comparisons:design.comparisons}
}
function validate(base,local){
  const s=read(join(base,'protocol.json'))
  check(sha(s)===sha(seal(s.binary))&&sha(s.binary)===sha(read(join(store,'pilot.plan.json')).inputs.binary)&&
    (!local||sha(s.binary)===sha(components().binary)),'changed second-stage protocol')
  return s
}
function examiner(plan,spec){
  const p=structuredClone(plan)
  const c=p.config,base=c.arms[c.baseline]
  // The comparison solver is not an examiner. Bind it to the exact
  // protocol before dropping only its dedicated file from the jury digest.
  if(!legacy(c.baseline)){
    const k=base.binary
    check(k==='build/wpk2_combined'&&base.weights===weights&&
      !Object.values(c.guests).some(g=>g.binary===k)&&
      p.inputs.sources[k]===spec.binary[k],'unknown control process')
    delete p.inputs.sources[k]
  }
  check(p.inputs.sources['build/wpk2_fusion']===spec.binary['build/wpk2_fusion'],'wrong candidate')
  return examDigest(p,0)
}

async function trial(base,key,smoke=false){
  const dir=join(base,key),c=settings(key,smoke)
  const spec=smoke?{mode:'balanced',combined:'full',binary:components().binary}:validate(base,true)
  const free=lock(dir)
  const rival=key==='combined'?spec.combined:key
  const mix=players([spec.mode,...(legacy(key)?[]:[rival])])
  let rt
  try{
    rt=await runtime(c,trainer)
    const prepare=()=>{
      const external=structuredClone(rt.extras.identity)
      const entry=external.gtopen['3-flop_only']
      check(entry&&!entry.missing,'missing external pool')
      external.gtopen={'3-flop_only':entry}
      return {version:'wpk9-1.1',config:c,inputs:provenance(c,trainer),
        external,projection:rt.projection?.identity??null,protocol:sha(spec),mode:spec.mode,rival}
    }
    const plan=prepare()
    check(examiner(plan,spec)===read(references).exams[0],'unmatched examiners')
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
            const observed=!legacy(id)
            const lane=observed?{...rt,
              worker:p=>p===c.arms[id]?mix.primary:rt.worker(p),
              api:{createAgent(opts){
                if(opts.seat!==seat)return rt.api.createAgent(opts)
                check(opts.kind==='adaptive_hu','unexpected agent')
                return mix.session(id==='champion'?spec.mode:rival,seat)
              }}}:rt
            const row=await play(lane,c,trainer,b,0,label,rotation,id)
            if(observed)check(row.stats.adapters[seat]?.hands===c.hands,'missing receipts')
            results[id][j]=row
          }
        }
        data.panels.push({room:0,label,roster:roster(c,label,b),results})
      }
      validateBlock(plan,b,data)
      freeze(path,{hash:sha(data),data})
      console.log(new Date().toISOString(),key,(b+1)+'/'+c.blocks)
    }
    check(sha(plan)===sha(prepare()),'runtime changed')
    if(!smoke){validate(base,true);return}
    const count=await verifyLedger(dir,plan),r=score(dir,plan,controls.length)
    check(count===600&&r.replayed===count&&r.comparisons===design.comparisons,'invalid trial size')
    for(const {arms} of r.panels){
      const a=arms.champion,o=a.profiles.adapters['hero/combined']
      check(!a.search.fallbacks&&!a.search.limited&&o.decisions===a.search.decisions&&
        !o.fallbacks&&o.signals.count>0&&o.signals.disabled===0,'incomplete or failed policy')
    }
    console.log('PASS independent trial smoke',key,count)
  }finally{rt?.close();mix.close();free()}
}

async function archive(base,key){
  const dir=join(base,key),spec=validate(base,true)
  const plan=read(join(dir,'plan.json')),reference=read(references)
  const exam=examiner(plan,spec)
  check(exam===reference.exams[0]&&sha(plan.config)===sha(spec.settings[key])&&
    sha(plan.inputs)===sha(provenance(plan.config,trainer))&&plan.protocol===sha(spec)&&
    plan.mode===spec.mode,'missing decision binding')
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
    if(!legacy(k))a.profiles.observation=result.panels[i].arms[k].profiles.adapters['hero/combined']
  const decision=judge(result,0,reference,profile)
  const receipt='OK '+count+' 手已复算结算 '+result.records
  freeze(join(base,key+'.json'),{...compacted,key,profile,decision,chips,exam,protocol:sha(spec),receipt})
  console.log('PASS',key,result.replayed,decision)
}

function verify(base,key){
  const spec=validate(base,false),r=read(join(base,key+'.json')),ref=read(references)
  check(r.key===key&&r.replayed===copies&&r.comparisons===design.comparisons&&r.multiple===controls.length&&
    r.protocol===sha(spec)&&r.exam===ref.exams[0]&&sha(r.config)===sha(spec.settings[key])&&
    r.receipt==='OK '+copies+' 手已复算结算 '+r.records&&r.panels.length===3,
    'unexpected receipt')
  for(const [i,p] of r.panels.entries()){
    check(p.room===0&&p.label===r.config.lineups[i]&&Object.keys(p.arms).join()===key+',champion',
      'unrecognized test')
    panel(p,r.chips[p.label],r.config,design.comparisons,true)
    for(const [k,a] of Object.entries(p.arms)){
      if(legacy(k))continue
      const o=a.profiles.observation
      const tags=['heads','multi','table']
      const s=o.signals
      check(o.hands===a.hands&&o.decisions+o.fallbacks===a.search.decisions&&
        o.fallbacks===a.search.fallbacks&&o.adjusted===sum(tags.map(t=>s[t]??0))&&
        o.decisions===o.adjusted+sum(Object.values(o.reasons)),'bad observation counts')
      for(const tag of tags)check((s[tag]??0)===(a.profiles.tags['trigger_'+tag]??0),'wrong coverage')
      if(k==='plain')check(!o.adjusted,'static mode changed')
      if(k==='heads')check(s.heads>0&&!s.multi&&!s.table,'single-opponent mode changed')
      if(k==='combined')check(s.multi>0&&s.heads>0&&!!s.table===(spec.combined==='full'),
        'wrong combined mode')
      if(k==='champion'){
        check(s.multi>0&&s.heads>0&&!!s.table===(spec.mode!=='search')&&s.count>0&&s.count<=o.adjusted&&
          s.weight<=s.count&&s.tv<=s.weight+.01&&s.capped<=s.count&&s.changed===o.changed&&
          s.count===(s.count10??0)+(s.count25??0)+(s.count50??0),'incomplete evidence of fusion')
      }
    }
  }
  check(sha(r.decision)===sha(judge(r,0,ref,r.profile)),'judging mismatch')
  verifyRunouts(base,r)
  console.log('PASS fusion',key,r.replayed,r.decision.result)
}
const [op,out,k]=process.argv.slice(2)
const base=out?resolve(out):store
if(k)check(controls.includes(k),'unexpected control')
if(op==='prepare'){
  check(out&&!k,'use a fresh trial folder')
  const protocol=seal(components().binary)
  freeze(join(base,'protocol.json'),protocol)
  if(!existsSync(join(store,'protocol.json')))freeze(join(store,'protocol.json'),protocol)
  console.log('locked',sha(validate(base,true)),protocol.mode)
}else if(op==='smoke'){
  check(out&&k,'expected smoke directory and comparison')
  await trial(base,k,true)
}else if(op==='trial'||op==='run'){
  check(out&&k,'expected output directory and comparison')
  validate(base,true)
  if(op==='trial')await trial(base,k)
  else {
    const profile=join(base,k+'.profile.json')
    if(!existsSync(profile))execFileSync(process.execPath,
      ['tools/wpk9_fusion/profile.mjs',profile,'trial',base,k],{cwd:root,stdio:'inherit'})
    if(!existsSync(join(base,k+'.json')))await archive(base,k)
  }
}else if(op==='verify'){
  for(const key of k?[k]:controls)verify(base,key)
}else throw Error('expected prepare, trial, run, smoke or verify')
