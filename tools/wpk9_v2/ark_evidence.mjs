// Verify completed synthetic trials without a key, a provider request, or
// the original short-lived relay. Archive only table scores and token counts.
import {execFileSync} from 'node:child_process'
import {join,resolve} from 'node:path'
import {read,check,root,freeze,hashFile,sha,sum} from '../wpk9/config.mjs'
import {sourceFiles} from '../wpk9_ark/index.mjs'
import {models,endpoint} from '../wpk9_ark/provider.mjs'
import {blocks} from '../wpk9/run.mjs'
import {loadRoom} from './engine.mjs'

const version=join(root,'versions/wpk9-v2')
const config=read(join(version,'config/ark.json'))
const {spec}=loadRoom(config.room)
const keys=['current','champion']
const aliases=['deepseek','kimi']
const script=hashFile(join(root,'tools/wpk9_v2/ark.mjs'))
function validate(trial,alias){
  const n=config.hands*config.rotations*config.blocks
  const u=trial.usage
  check(trial.alias===alias&&u.model===models[alias]&&trial.simulation===false&&u.simulation===false&&
    trial.receipt==='OK '+2*n+' 手已复算结算 '+trial.records&&trial.weights===spec.sha256&&
    sha(config)===sha(trial.limits)&&u.calls>0&&u.calls<=config.maxCalls&&u.confirmed===u.calls&&
    u.failed===0&&u.held===0&&u.pending===0&&u.input+u.output===u.total&&u.total<=config.maxTotalTokens,
    'Ark usage receipt mismatch')
  for(const k of keys){
    const a=trial.arms[k]
    check(a.hands===n&&a.rows.length===n&&sum(a.rows.map(v=>v.hero))===a.chips&&
      sum(a.rows.map(v=>v.opponent))===a.rival&&a.fallbacks===0&&a.executed_invalid===0&&
      a.decisions===sum(Object.values(a.actions))&&a.decisions===a.times.length&&
      a.times.every(t=>t>=0&&Number.isFinite(t)),'invalid arm')
  }
  check(sum(keys.map(k=>trial.arms[k].calls))===u.calls,'unreconciled provider calls')
  return trial
}
function capture(base,alias) {
  const dir=join(base,alias),name=k=>join(dir,k+'.json')
  const usage=read(name('ark-usage')),meta=read(name('ark')),plan=read(name('plan'))
  const result=read(name('results'))
  check(meta.endpoint===endpoint&&meta.script===script&&meta.model===models[alias]&&
    sha(meta.source)===sha(sourceFiles())&&meta.alias===alias&&meta.simulation===false&&
    usage.manifest===sha(meta)&&usage.journal===hashFile(join(dir,'ark-calls.jsonl'))&&
    usage.plan===sha(plan)&&plan.config.llm.model===meta.model&&
    plan.inputs.sources[plan.config.arms.champion.weights]===spec.sha256&&
    result.plan===sha(plan)&&sha(result.config)===sha(plan.config)&&
    plan.config.room_ids.length===1&&plan.config.room_ids[0]===spec.id,'wrong source')
  const receipt=execFileSync(process.execPath,['tools/wpk9.mjs','verify',dir,'--ledger','--inputs'],
    {cwd:root,encoding:'utf8'}).trim()
  const items=Array.from(blocks(dir,plan))
  check(result.records===sha(items.map(b=>sha(b))),'corrupt score report')
  const arms={}
  for(const k of keys){
    const a=result.panels[0].arms[k],p=a.profiles.adapters['opponent/'+config.mode]
    const {decisions,calls,repairs,fallbacks,raw_invalid,executed_invalid,actions}=p
    const rows=[],times=[]
    for(const b of items){
      const panel=b.panels[0]
      const seats=Object.keys(panel.roster.byId).filter(i=>panel.roster.byId[i]===config.mode)
      check(seats.length===1,'expected exactly one Ark opponent')
      for(const r of panel.results[k]){
        for(const {event} of r.audit)if(event.task==='decision')times.push(event.elapsed_ms)
        for(const h of r.ledger){
          const net=h.net
          check(sum(net)===-h.fee,'unbalanced chips')
          rows.push({hero:net[(2+r.rot)%9],opponent:net[(+seats[0]+r.rot)%9],fee:h.fee})
        }
      }
    }
    arms[k]={hands:a.hands,chips:a.chips,rival:sum(rows.map(r=>r.opponent)),
      search:a.search,latencyMs:a.latencyMs,decisions,calls,repairs,fallbacks,raw_invalid,executed_invalid,
      actions,rows,times}
  }
  return validate({alias,limits:meta.limits,simulation:meta.simulation,weights:meta.weights,
    receipt,records:result.records,usage,arms},alias)
}
const [op,base]=process.argv.slice(2)
const archive=join(version,'evidence/ark.json')
if(op==='capture'&&base){
  freeze(archive,{format:'wpk2-ark-1',script,studies:aliases.map(k=>capture(resolve(base),k))})
}else check(op==='verify'&&!base,'ark_evidence.mjs capture BASE | verify')
const archiveData=read(archive)
check(archiveData.format==='wpk2-ark-1'&&archiveData.script===script&&archiveData.studies.length===2,'bad Ark file')
for(const [i,v] of archiveData.studies.entries()){
  validate(v,aliases[i])
  console.log(v.alias,v.usage.calls,v.usage.total,v.arms.current.chips,v.arms.champion.chips)
}
