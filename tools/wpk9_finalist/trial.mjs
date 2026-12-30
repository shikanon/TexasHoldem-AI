// One process per paired holdout. Do not use any exam outcome for selection.
import {join,resolve} from 'node:path'
import {existsSync} from 'node:fs'
import {execFileSync} from 'node:child_process'
import {root,read,freeze,check,hashFile,sha,provenance} from '../wpk9/config.mjs'
import {runtime,play,roster} from '../wpk9/play.mjs'
import {lock,blocks,blockPath,validateBlock,loadBlock,verifyLedger} from '../wpk9/run.mjs'
import {score} from '../wpk9/metrics.mjs'
import {compact,judge,examDigest} from '../wpk9_v2/evidence.mjs'
import {panel,verifyRunouts,references} from '../wpk9_v2/checks.mjs'
import {analyze} from '../wpk9_v2/runouts.mjs'
import {players} from '../wpk9_pool/controller.mjs'
import {players as fusion} from '../wpk9_fusion/controller.mjs'
import {currentMode} from '../wpk9_fusion/runtime.mjs'
import {design,nominee,hashes,binaries,config,grade,choose,keys,file,v,dir} from './design.mjs'

const trainer=resolve(process.env.TRAINER_DIR??join(root,'../TexasHoldem-Trainer'))
const ref=()=>references(join(v,'evidence'))
const copies=1728000,family=72
function protocol(binary){
  const choice=nominee()
  check(sha(Object.keys(binary))===sha(binaries)&&Object.values(binary).every(s=>/^[a-f0-9]{64}$/.test(s)),
    'unrecognized release binaries')
  return {format:'wpk9-finalist-match-1',choice,binary,family,response:currentMode(),
    matches:Object.fromEntries(keys.map(k=>[k,config(k,choice.id)]))}
}
function validate(local=false){
  const p=read(file('protocol'))
  check(sha(p)===sha(protocol(local?hashes(binaries):p.binary)),'changed finalist protocol')
  return p
}
function exam(plan,spec){
  const p=structuredClone(plan),c=p.config,control=c.arms[c.baseline]
  for(const item of [control.binary,control.weights].filter(Boolean)){
    check(!(item===c.engine||Object.values(c.guests).some(s=>s.binary===item||s.weights===item))&&
      p.inputs.sources[item]===(spec.binary[item]??hashFile(join(root,item))),'altered baseline')
    delete p.inputs.sources[item]
  }
  for(const item of ['build/wpk2_retry_fusion','build/wpk9_search'])
    check(p.inputs.sources[item]===spec.binary[item],'unbound program')
  check(p.inputs.sources[c.arms.champion.weights]===hashFile(join(root,c.arms.champion.weights)),
    'unbound candidate')
  const id=examDigest(p,0)
  check(id===ref().exams[0],'different calibrated opponents')
  return id
}
async function run(base,key,smoke,testId){
  const path=join(base,key)
  const spec=smoke?{binary:hashes(binaries),choice:{id:testId},response:currentMode()}:validate(true)
  const c=config(key,spec.choice.id,smoke)
  const unlock=lock(path),newLane=players([spec.choice.id]),old=key==='fusion'?fusion([spec.response]):null
  let rt
  try{
    rt=await runtime(c,trainer)
    function prepare(){
      const external=structuredClone(rt.extras.identity),table=external.gtopen['3-flop_only']
      check(table&&!table.missing,'missing GTOpen')
      external.gtopen={'3-flop_only':table}
      return {version:'wpk9-1.1',config:c,inputs:provenance(c,trainer),
        external,projection:rt.projection?.identity??null,protocol:sha(spec)}
    }
    const plan=prepare()
    exam(plan,spec)
    freeze(join(path,'plan.json'),plan)
    for(let b=0;b<c.blocks;b++){
      const where=blockPath(path,b)
      if(existsSync(where)){loadBlock(path,plan,b);continue}
      const data={index:b,plan:sha(plan),panels:[]}
      for(const label of c.lineups){
        const results={[key]:[],champion:[]}
        for(let j=0;j<c.rotations;j++){
          const rot=(b+j)%9,seat=(2+rot)%9
          for(let i=0;i<2;i++){
            const arm=(i+j+b)%2?'champion':key
            const hero=arm==='champion'?newLane:old
            const rt2=hero?{...rt,worker:p=>p===c.arms[arm]?hero.primary:rt.worker(p),
              api:{createAgent(opts){
                if(opts.seat!==seat)return rt.api.createAgent(opts)
                check(opts.kind==='adaptive_hu','wrong adaptive hook')
                return hero.session(arm==='champion'?spec.choice.id:spec.response,seat)
              }}}:rt
            const row=await play(rt2,c,trainer,b,0,label,rot,arm)
            if(hero)check(row.stats.adapters[seat].hands===c.hands,'missing public receipts')
            results[arm][j]=row
          }
        }
        data.panels.push({room:0,label,roster:roster(c,label,b),results})
      }
      validateBlock(plan,b,data)
      freeze(where,{data,hash:sha(data)})
      console.log(new Date().toISOString(),'final-'+key,(b+1)+'/'+c.blocks)
    }
    check(sha(plan)===sha(prepare()),'runtime drift')
    if(!smoke){validate(true);return}
    const n=await verifyLedger(path,plan),r=score(path,plan,keys.length)
    check(n===600&&r.replayed===n&&r.comparisons===family,'smoke size')
    for(const p of r.panels){
      const a=p.arms.champion
      check(!a.search.limited&&!a.search.fallbacks&&a.profiles.adapters['hero/combined'].signals.count>0,
        'incomplete finalist smoke')
    }
    console.log('PASS match smoke',key,spec.choice.id,n)
  }finally{rt?.close();newLane.close();old?.close();unlock()}
}
async function archive(base,key){
  const path=join(base,key),s=validate(true),plan=read(join(path,'plan.json'))
  const profile=read(join(base,key+'.profile.json'))
  const hash=exam(plan,s)
  check(plan.protocol===sha(s)&&sha(plan.config)===sha(s.matches[key])&&
    sha(plan.inputs)===sha(provenance(plan.config,trainer))&&profile.command==='trial'&&
    profile.code===0&&profile.samples>0,'unconfirmed host')
  const n=await verifyLedger(path,plan),raw=score(path,plan,keys.length),r=compact(raw)
  check(n===copies&&r.replayed===n&&raw.comparisons===family,'incomplete match')
  const chips=Object.fromEntries(plan.config.lineups.map(k=>[k,[]])),ledger=[]
  for(const b of blocks(path,plan)){
    ledger.push(sha(b))
    for(const p of b.panels){
      const scores=Object.fromEntries(Object.entries(p.results).map(([k,rs])=>[k,rs.map(a=>a.chips)]))
      chips[p.label].push({block:b.index,scores})
    }
  }
  check(sha(ledger)===r.records,'changed ledger')
  for(const [i,p] of r.panels.entries())for(const [k,a] of Object.entries(p.arms))
    if(k==='champion'||k==='fusion')a.profiles.observation=raw.panels[i].arms[k].profiles.adapters['hero/combined']
  const decision=judge(r,0,ref(),profile)
  return {...r,key,profile,decision,chips,exam:hash,protocol:sha(s),receipt:'OK '+n+' 手已复算结算 '+r.records}
}
function verify(base,key){
  const spec=validate(),r=read(join(base,key+'.json'))
  check(r.key===key&&r.replayed===copies&&r.multiple===keys.length&&r.comparisons===family&&
    r.protocol===sha(spec)&&r.exam===ref().exams[0]&&sha(r.config)===sha(spec.matches[key])&&
    r.receipt==='OK '+copies+' 手已复算结算 '+r.records&&r.panels.length===3&&
    r.profile.command==='trial'&&r.profile.code===0&&r.profile.samples>0,'unmatched trial')
  for(const [i,p] of r.panels.entries()){
    check(p.label===r.config.lineups[i]&&p.room===0&&Object.keys(p.arms).join()===key+',champion',
      'unexpected opponent')
    panel(p,r.chips[p.label],r.config,family,true)
    for(const [k,a] of Object.entries(p.arms))if(k==='champion'||k==='fusion'){
      const o=a.profiles.observation,s=o.signals,z=s.balance
      check(o.hands===a.hands&&s.count>0&&s.count<=o.adjusted&&o.decisions+o.fallbacks===a.search.decisions&&
        s.tv<=s.weight+1e-5&&s.changed===o.changed&&s.weight<=s.count&&s.capped<=s.count&&
        !!z===(k==='champion'&&spec.choice.style==='guarded'),'observation mismatch')
      if(z)check(z.first>0&&z.first+z.continued===z.solved&&z.solved<=a.search.decisions&&
        z.altered<=z.solved&&z.allowance+z.securityChange>=-1e-5,'local protection mismatch')
    }
  }
  check(sha(r.decision)===sha(judge(r,0,ref(),r.profile)),'changed judgment')
  verifyRunouts(base,r)
  check(read(join(base,key+'.runouts.json')).source===spec.binary['build/wpk2_runouts'],'wrong runouts program')
  console.log('PASS complete finalist match',key,r.replayed,grade(r))
  return r
}
function release(){
  const spec=validate(),u={},records={}
  for(const k of keys){
    const r=verify(dir,k)
    u[k]=grade(r)
    records[k]={records:r.records,sha256:hashFile(file(k)),adjusted:hashFile(file(k+'.runouts'))}
  }
  return {format:'wpk9-finalist-release-1',protocol:hashFile(file('protocol')),
    previous:hashFile(join(v,'fusion/release.json')),records,choice:choose(spec.choice,u)}
}

const [op,where,key,id]=process.argv.slice(2)
const base=where?resolve(where):dir
if(key)check(keys.includes(key),'unrecognized control')
if(op==='plan'){
  check(!existsSync(join(v,'pool/screen.json')),'screen already available')
  freeze(file('design'),design())
  console.log('Finalist plan',hashFile(file('design')))
}else if(op==='prepare'){
  execFileSync(process.execPath,['tools/wpk9_pool/trial.mjs','verify','screen'],{stdio:'inherit'})
  freeze(file('protocol'),protocol(hashes(binaries)))
  console.log('Finalist',JSON.stringify(validate().choice))
}else if(op==='verify'&&key)verify(base,key)
else if(op==='archive'||op==='verify'){
  const data=release()
  if(op==='archive')freeze(file('release'),data)
  check(sha(read(file('release')))===sha(data),'wrong final release')
  console.log('PASS complete third round',JSON.stringify(data.choice))
}else if(op==='smoke'&&key)await run(base,key,true,id)
else if(op==='trial'&&key)await run(base,key,false)
else if(op==='run'&&key){
  validate(true)
  const perf=join(base,key+'.profile.json'),result=join(base,key+'.json'),adjust=join(base,key+'.runouts.json')
  if(!existsSync(perf))execFileSync(process.execPath,['tools/wpk9_finalist/profile.mjs',perf,'trial',base,key],
    {cwd:root,stdio:'inherit'})
  if(!existsSync(result))freeze(result,await archive(base,key))
  const data=read(result)
  if(!existsSync(adjust))analyze(join(base,key),adjust,data)
  verify(base,key)
  for(const postfix of [key,key+'.runouts'])freeze(file(postfix),read(join(base,postfix+'.json')))
}else throw Error('trial.mjs plan | prepare | run DIR CONTROL | smoke DIR CONTROL POLICY | archive | verify')
