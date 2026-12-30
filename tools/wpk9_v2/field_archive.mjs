// A postprocessor for completed field pilot ledgers. The trial enumerates
// weights in filesystem order when creating the report and in config order
// when checking it. Preserve every hash, write the latter order and use
// the unmodified trial verifier. Only --replay starts new hands.
import {join,resolve} from 'node:path'
import {execFileSync} from 'node:child_process'
import {isDeepStrictEqual} from 'node:util'
import {root,read,hashFile,freeze,check,sha,sum,provenance} from '../wpk9/config.mjs'
import {blocks,verifyLedger} from '../wpk9/run.mjs'
import {score} from '../wpk9/metrics.mjs'
import {blockMean,critical} from '../wepoker9_rating.mjs'
import {compact} from './evidence.mjs'

const folder=join(root,'versions/wpk9-v2/field')
const trainer=resolve(process.env.TRAINER_DIR??join(root,'../TexasHoldem-Trainer'))
const src=resolve(process.argv[2])
const c=read(join(folder,'plan.json'))
const replay=process.argv[3]==='--replay'
if(replay){
  const saved=read(join(folder,'trial.json'))
  const {league}=await import('../wpk9_field/league.mjs')
  const {engines,createAgent}=await import('../wpk9_field/controller.mjs')
  const {tracker}=await import('../wpk9_session/controller.mjs')
  const hashes=o=>Object.fromEntries(Object.keys(o).map(k=>[k,hashFile(join(root,k))]))
  const identity=()=>({source:hashes(saved.source),binary:hashes(saved.binary)})
  check(sha(identity().source)===sha(saved.source),'different experiment implementation')
  await league(src,c,identity,engines,(id,seat,w)=>
    id==='heads'?tracker(seat,w.extra):createAgent(seat,w,id),'multiway')
}
const plan=read(join(src,'plan.json'))
check(sha(c)===sha(plan.config)&&sha(provenance(c,trainer))===sha(plan.inputs),'different sources')
for(const [file,digest] of Object.entries({...plan.extension.source,...plan.extension.binary}))
  check(hashFile(join(root,file))===digest,'changed file '+file)
const entries=Object.entries(plan.inputs.sources).filter(([k])=>k.endsWith('.wpk'))
const ordered=Object.values({...c.arms,...c.guests}).map(p=>p.weights)
const weights=Object.fromEntries(ordered.map(k=>[k,hashFile(join(root,k))]))
check(isDeepStrictEqual(Object.fromEntries(entries),weights),'different weights')
const verified=await verifyLedger(src,plan)
const raw=score(src,plan),r=compact(raw)
const keys=Object.keys(c.arms),digests=[]
for(const [i,p] of r.panels.entries()){
  p.scores=[]
  for(const id of keys)if(id!=='plain')p.arms[id].profiles.observed=
    raw.panels[i].arms[id].profiles.adapters[id==='heads'?'hero/session':'hero/field']
}
for(const b of blocks(src,plan)){
  digests.push(sha(b))
  for(const [i,p] of b.panels.entries())r.panels[i].scores.push(
    Object.fromEntries(keys.map(k=>[k,p.results[k].map(row=>row.chips)])))
}
check(sha(digests)===r.records&&verified===576000&&verified===r.replayed,'bad records')
const map={alone:[1,-1,0,0],with_heads:[0,0,1,-1],joint:[0,-1,1,0],interaction:[-1,1,1,-1]}
for(const p of r.panels)p.pairs=Object.fromEntries(Object.entries(map).map(([name,coef])=>[name,
  blockMean(p.scores.map(s=>sum(['multi','plain','both','heads'].map((k,i)=>
    coef[i]*sum(s[k])))/(6*s.plain.length)),critical(c.blocks-1,.025))]))
const report={...r,format:'wpk2-field-1',verified,...plan.extension,weights}
freeze(join(src,'result.json'),report)
if(!replay)freeze(join(folder,'trial.json'),report)
else{
  const saved=read(join(folder,'trial.json'))
  check(sha(saved.panels.map(p=>p.scores))===sha(report.panels.map(p=>p.scores)),
    'new trial differs from the archived scores')
}
execFileSync(process.execPath,['tools/wpk9_field/trial.mjs','verify'],{cwd:root,stdio:'inherit'})
console.log('PASS',r.records,'matched weight names and content digests')
