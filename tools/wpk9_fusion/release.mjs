import {join} from 'node:path'
import {root,read,sha,freeze,hashFile,check} from '../wpk9/config.mjs'
import {defaults} from '../wpk9_play/defaults.mjs'
import {selection} from '../wpk9_play/selection.mjs'
import {tests,advance,validateDesign} from './select.mjs'
import {currentMode} from './runtime.mjs'
import {selectedResponse} from './pilot.mjs'
const version=join(root,'versions/wpk9-v2')
const file=k=>join(version,k+'.json')
validateDesign()
const protocol=read(file('fusion/protocol'))
check(currentMode()===selectedResponse(),'different fusion policy')
const results={},evidence={}
for(const [k,seed] of Object.entries(tests)){
  const name='fusion/'+k
  const r=read(file(name)),c=r.config
  const {checks,result}=r.decision
  check(r.key===k&&c.seed===seed&&c.baseline===k&&r.protocol===sha(protocol)&&
    r.replayed===1728000&&c.phase==='holdout'&&sha(c)===sha(protocol.settings[k])&&r.comparisons===90&&
    r.receipt==='OK '+r.replayed+' 手已复算结算 '+r.records&&
    result===(Object.values(checks).includes(false)?'reject':
      Object.values(checks).includes(null)?'insufficient':'pass'),'changed trial '+k)
  const clean=r.panels.every(p=>{
    const a=p.arms.champion
    return a.complete&&a.search.timeouts===0&&a.search.fallbacks===0&&a.search.limited===0&&
      a.latencyMs.max<3000&&a.profiles.observation.signals.disabled===0
  })
  results[k]={result,clean}
  evidence[k]={sha256:hashFile(file(name)),records:r.records,replayed:r.replayed,
    failed:Object.keys(checks).filter(x=>checks[x]===false),uncertain:Object.keys(checks).filter(x=>checks[x]===null)}
}
const previous=defaults()
check(previous.verdicts,'first round not archived')
const report={format:'wpk2-fusion-release-1',previous:hashFile(file('practice')),
  protocol:hashFile(file('fusion/protocol')),plan:hashFile(file('fusion/design')),policy:currentMode(),
  selection:advance(previous,results),evidence}
const [op]=process.argv.slice(2)
if(op==='archive')freeze(file('fusion/release'),report)
else check(op==='verify','release.mjs archive | verify')
check(sha(read(file('fusion/release')))===sha(report)&&sha(selection())===sha(report.selection),
  'unexpected final result')
console.log('PASS final practice default',JSON.stringify(selection()))
