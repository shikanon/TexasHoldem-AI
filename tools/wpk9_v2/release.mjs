// Assemble a new folder from the named frozen snapshots. No live system
// registration or deployment. Any existing model is compared, never replaced.
import {execFileSync} from 'node:child_process'
import {mkdtempSync,mkdirSync,rmSync,existsSync,copyFileSync,constants} from 'node:fs'
import {tmpdir} from 'node:os'
import {join,resolve} from 'node:path'
import {root,check,read,hashFile,freeze,sha} from '../wpk9/config.mjs'
import {rules,loadRoom} from './engine.mjs'
import {verify,evidence} from './checks.mjs'

const [action,folder]=process.argv.slice(2)
const version=join(root,'versions/wpk9-v2')
const design=join(version,'config/studies.json')
const catalog=read(join(version,'config/training.json'))
const scores=read(join(version,'training.json'))
const specifications=read(design)
const guests=read(join(version,'config/references.json')).guests
const examKeys=new Set(['red','warden'])
const targets=new Set()
const cache=new Map()
function inputs(k,path=[]){
  if(cache.has(k))return cache.get(k)
  const result=trace(k,path)
  cache.set(k,result)
  return result
}
function trace(k,path){
  check(!path.includes(k),'cyclic training dependency')
  const stack=path.concat(k)
  if(catalog.data[k]){
    const {inputs:parents,fit,seed,parts,per}=catalog.data[k]
    const record=scores[k]
    check(record?.seed===seed&&record.hands===parts*per&&record.epoch===fit.epochs&&
      hashFile(join(version,'snapshots',k+'.wpk'))===record.sha256,'bad training record '+k)
    return [...new Set([k,...parents.concat(fit.warm?[fit.warm]:[]).flatMap(p=>inputs(p,stack))])]
  }
  if(catalog.models[k])return [...new Set(catalog.models[k].inputs.flatMap(p=>inputs(p,stack)))]
  const cfg=catalog.resolve[k]
  check(cfg,'missing package spec '+k)
  return [...new Set([cfg.value,cfg.actor].flatMap(p=>inputs(p,stack)))]
}
for(const k of Object.keys(catalog.data)){
  if(examKeys.has(k))continue
  check(inputs(k).every(x=>!examKeys.has(x)),'examiner leakage '+k)
}
for(const {weights} of Object.values(guests)){
  const m=weights.match(/^versions\/wpk9-v2\/models\/([A-Za-z0-9_-]+)\.wpk$/)
  check(m&&inputs(m[1]).some(x=>examKeys.has(x)),'missing independent examiner')
  targets.add(m[1])
}

const rooms=rules.map((rule,id)=>{
  const group=specifications.tests.filter(t=>t.room===id)
  check(group.length&&group.some(t=>t.baseline==='current'),'missing room '+id)
  const {engine,file}=group[0]
  check(engine==='wpk2e'&&/^[A-Za-z0-9_-]+\.wpk$/.test(file)&&
    group.every(t=>t.engine===engine&&t.file===file),'mismatched room specification')
  const name=file.slice(0,-4)
  targets.add(name)
  const lineage=inputs(name)
  check(lineage.every(x=>!examKeys.has(x))&&catalog.resolve[name],'invalid candidate '+name)
  return {id,...rule,engine,file,lineage,experiments:group.map(t=>t.id)}
})

const out=action==='check'?version:resolve(folder||'.')
check((action==='check'&&!folder)||(['build','archive'].includes(action)&&folder),
  'release.mjs build NEW_DIR | archive NEW_DIR | check')
const models=join(out,'models')
const work=mkdtempSync(join(tmpdir(),'wpk2-pack-'))
try{
  const dst=join(work,'weights')
  execFileSync('python3',['-B',join(root,'tools/wpk9_v2/recipe.py'),dst,'--frozen',...targets],{cwd:root})
  if(action!=='check')mkdirSync(models,{recursive:true})
  for(const name of targets){
    const from=join(dst,name+'.wpk'),to=join(models,name+'.wpk')
    if(action!=='check'&&!existsSync(to))copyFileSync(from,to,constants.COPYFILE_EXCL)
    check(hashFile(to)===hashFile(from),'packaged weights changed '+name)
  }
  const experiments=action!=='build'?verify(evidence,{full:action==='archive'}):[]
  for(const r of rooms){
    r.sha256=hashFile(join(models,r.file))
    r.status='research'
    if(action!=='build'){
      const outcomes=experiments.filter(t=>t.config.room_ids.includes(r.id))
      const eligible=outcomes.length===r.experiments.length&&outcomes.every(t=>t.decision.result==='pass')
      if(eligible)r.status='validated_offline'
      if(action==='check')check(sha(loadRoom(r.id).spec)===sha(r),'release metadata or status changed in room '+r.id)
    }
    console.log(r.id,r.file,r.status,r.sha256.slice(0,16))
  }
  if(action!=='check')freeze(join(out,'release.json'),{format:'wpk9-v2',rooms})
  console.log('PASS training separation, package hashes and six rooms')
}finally{rmSync(work,{recursive:true,force:true})}
