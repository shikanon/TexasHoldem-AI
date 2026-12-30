// Confirm exactly one adaptive response on four fresh sets of deals.
// The original release and the earlier two selection stages stay immutable.
import {join} from 'node:path'
import {root,read,check,hashFile,sha,normalize} from '../wpk9/config.mjs'
import {judges} from '../wpk9_v2/evidence.mjs'
import {selected,settings} from '../wpk9_pool/controller.mjs'
import {summarize} from '../wpk9_pool/trial.mjs'
import {evidence} from '../wpk9_balance/trial.mjs'

export const rel='versions/wpk9-v2/',v=join(root,rel),dir=join(v,'finalist')
export const file=k=>join(dir,k+'.json')
export const seeds=Object.freeze({normal:1927580493,current:1927633229,plain:1927883377,fusion:1928190047})
export const keys=Object.freeze(Object.keys(seeds))
const list=['river1','river2','memory1','memory2']
const original=read(join(v,'config/room0.json'))
const cases={
  normal:read(join(v,'config/main.json')).arms.normal,current:original.arms.current,
  plain:original.arms.champion,fusion:{...original.arms.champion,kind:'adaptive_hu',binary:'build/wpk2_fusion'}
}
export const hashes=names=>Object.fromEntries(names.map(k=>[k,hashFile(join(root,k))]))
export const binaries=['build/wpk2_retry_fusion','build/wpk2_memory','build/wpk2_balance','build/wpk2_fusion',
  'build/wpk2e','build/wpk9_search','build/wpk2_runouts']
export function config(key,id,smoke=false){
  check(keys.includes(key)&&list.includes(id),'invalid finalist match')
  const candidate={kind:'adaptive_hu',binary:'build/wpk2_retry_fusion',weights:rel+settings(id).model}
  return normalize({...original,baseline:key,arms:{[key]:cases[key],champion:candidate},
    phase:smoke?'pilot':'holdout',seed:seeds[key]-(smoke?90:0),require_blocks:320,
    rotations:smoke?1:9,blocks:smoke?1:320,bootstrap:smoke?2000:100000})
}
export function design(){
  const sources=['tools/wpk9_finalist/design.mjs','tools/wpk9_finalist/trial.mjs','tools/wpk9_finalist/profile.mjs',
    'tools/wpk9_pool/trial.mjs','tools/wpk9_pool/controller.mjs','tools/wpk9_v2/checks.mjs','tools/wpk9_v2/verify.mjs',
    'tools/wpk9_v2/runouts.mjs','tools/wpk9_retry/overlay.py',rel+'pool/design.json',rel+'pool/training.json',
    rel+'config/practice.json',rel+'fusion/design.json',rel+'evidence/references.json']
  return {format:'wpk9-finalist-1',seeds,priority:list,
    selection:'clean, then maximum existing screen quality, then priority order',
    required:keys,comparisons:72,agreements:['pass','positive-net-lower-every-table',
      'no-timeout','no-limited','no-fallback','no-disabled','no-river-failure','screen-clean'],
    settings:list.map(id=>Object.fromEntries(keys.map(k=>[k,sha(config(k,id))]))),
    source:{...evidence({}).source,...judges(),...hashes(sources)}}
}
export function winner(group){
  check(list.every(k=>typeof group[k]?.clean==='boolean'&&Number.isFinite(group[k]?.quality)),
    'missing finalist score')
  const order=list.slice().sort((a,b)=>Number(group[b].clean)-Number(group[a].clean)
    ||group[b].quality-group[a].quality)
  const id=order[0]
  return {id,style:id.startsWith('river')?'guarded':'population',clean:group[id].clean,
    quality:group[id].quality,order}
}
export function nominee(){
  check(sha(read(file('design')))===sha(design()),'changed finalist rules')
  const screen=read(join(v,'pool/screen.json'))
  check(screen.key==='screen'&&screen.verified===630000&&
    sha(screen.outcome)===sha(summarize(screen)),'invalid development ranking')
  const choice=winner(screen.outcome.group)
  check(choice.id===selected(choice.style==='guarded'?'river':'memory'),'different selected network')
  return {...choice,design:hashFile(file('design')),screen:hashFile(join(v,'pool/screen.json')),
    pool:hashFile(join(v,'pool/selected.json')),snapshots:hashFile(join(v,'pool/snapshots.json'))}
}
export function grade(r){
  const valid=r.panels.every(p=>{
    const a=p.arms.champion,s=a.profiles.observation.signals
    return a.complete&&a.search.timeouts===0&&a.search.limited===0&&a.search.fallbacks===0&&
      a.latencyMs.max<3000&&s.disabled===0&&(s.balance?.failed??0)===0
  })
  const positive=r.panels.every(p=>p.arms.champion.absolute.lower>0)
  return {result:r.decision.result,valid,positive}
}
export function choose(n,results){
  check(list.includes(n.id)&&n.style===(n.id.startsWith('river')?'guarded':'population')&&
    typeof n.clean==='boolean'&&Object.keys(results).length===keys.length&&keys.every(k=>
      ['pass','reject','insufficient'].includes(results[k]?.result)&&
      ['valid','positive'].every(x=>typeof results[k][x]==='boolean')),'incomplete graduation criteria')
  const promote=n.clean&&keys.every(k=>{
    const r=results[k]
    return r.result==='pass'&&r.valid&&r.positive
  })
  return {id:n.id,style:n.style,screenClean:n.clean,results,promote}
}
