// One-shot reproducible local experiments. No background services or accounts.
import {join,resolve} from 'node:path'
import {existsSync,mkdirSync} from 'node:fs'
import {execFileSync} from 'node:child_process'
import {check,read,freeze,hashFile,root,normalize,sha} from '../wpk9/config.mjs'
import {judges} from './evidence.mjs'

const version=join(root,'versions/wpk9-v2')
const source=join(version,'config')
const run=(...args)=>execFileSync(process.execPath,args,{cwd:root,stdio:'inherit'})
const [op,base,key]=process.argv.slice(2)
check(op&&base,'expected references, seal or run followed by a new output directory')
const dest=resolve(base),ref=join(dest,'references.json'),protocol=join(dest,'protocol.json')
mkdirSync(dest,{recursive:true})

if(op==='references'){
  const dir=join(dest,'references')
  run('tools/wpk9.mjs','run',dir,join(source,'references.json'))
  run('tools/wpk9_v2/evidence.mjs','calibrate',dir,ref,'12')
}else if(op==='seal'){
  const plan=read(join(source,'studies.json'))
  const tests={}
  const weights={}
  const seeds=new Set()
  const calibrated=read(ref)
  const settings=read(join(source,'references.json'))
  const common={...settings,phase:'holdout',jobs:1,history:'ledger',bootstrap:plan.bootstrap}
  check(calibrated.receipt&&calibrated.count===12&&calibrated.checks.length===12&&
    sha(calibrated.config)===sha(normalize(settings)),'missing or mismatched calibration')
  for(const {id,room,baseline,engine,file,blocks,seed} of plan.tests){
    check(/^[a-z0-9_-]+$/.test(id)&&!tests[id]&&Number.isInteger(room)&&room>=0&&room<6&&
      /^[A-Za-z0-9_-]+\.wpk$/.test(file)&&['wpk2','wpk2r','wpk2e'].includes(engine)&&
      ['current','normal'].includes(baseline)&&Number.isInteger(blocks)&&blocks>=40,'invalid study')
    check(!seeds.has(seed)&&seed!==settings.seed,'shared test seed')
    seeds.add(seed)
    const code='build/'+engine,model='versions/wpk9-v2/models/'+file
    const incumbent=baseline==='current'?{kind:'blueprint'}:{kind:'research',scope:'selective',continuation:'normal'}
    const arms={[baseline]:incumbent,champion:{kind:'blueprint',binary:code,weights:model}}
    const config='versions/wpk9-v2/config/'+id+'.json'
    const full=join(root,config)
    if(!existsSync(protocol))check(!existsSync(join(dest,id)),'test output already exists')
    const experiment={...common,seed,room_ids:[room],blocks,require_blocks:blocks,baseline,arms}
    normalize(experiment)
    freeze(full,experiment)
    const info={config,hash:hashFile(full),weights:hashFile(join(root,model)),
      binary:hashFile(join(root,code)),calibration:hashFile(ref)}
    const digest=sha(arms.champion)
    if(weights[room])check(weights[room]===digest,'room changed models between references')
    weights[room]=digest
    tests[id]=info
  }
  check(Object.keys(weights).length===6,'specify all six rooms')
  const family=plan.family
  check(Number.isInteger(family)&&family>=plan.tests.length&&plan.bootstrap>=100*18*family+1,'invalid family')
  freeze(protocol,{format:'wpk2-protocol-1',tests,family,judges:judges(),design:hashFile(join(source,'studies.json'))})
  console.log('sealed',hashFile(protocol))
}else if(op==='run'){
  const sealed=read(protocol)
  check(sealed.design===hashFile(join(source,'studies.json'))&&sha(sealed.judges)===sha(judges()),'design changed')
  const entries=key?[key]:Object.keys(sealed.tests)
  for(const id of entries){
    const spec=sealed.tests[id]
    check(Object.hasOwn(sealed.tests,id)&&spec,'missing test')
    const cfg=join(root,spec.config),arm=read(cfg).arms.champion
    check(hashFile(cfg)===spec.hash&&hashFile(join(root,arm.weights))===spec.weights&&
      hashFile(join(root,arm.binary))===spec.binary&&hashFile(ref)===spec.calibration,'changed input')
    const result=join(dest,id+'.json'),profile=join(dest,id+'.profile.json'),dir=join(dest,id)
    if(existsSync(result)){
      const prior=read(result)
      check(prior.key===id&&prior.protocol===sha(sealed)&&prior.receipt&&
        sha(prior.config)===sha(normalize(read(cfg))),'wrong saved result')
      continue
    }
    if(!existsSync(profile))run('tools/wpk9/profile.mjs',profile,'run',dir,cfg)
    check(read(profile).code===0,'incomplete timing profile')
    run('tools/wpk9_v2/evidence.mjs','judge',dir,protocol,id,ref,profile,result)
  }
}else throw Error('unknown experiment')
