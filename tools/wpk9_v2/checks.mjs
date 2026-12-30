// The original verifier is part of the sealed first session experiment.
// Keep it unchanged for scoring, calibration, bootstrap and the underlying
// checks. The terminal audit below recomputes every interval, including
// the baseline minus itself (zero mean, zero SE, two null bounds).
import {join,resolve} from 'node:path'
import {pathToFileURL} from 'node:url'
import {check,root,hashFile,read,sha,sum,normalize} from '../wpk9/config.mjs'
import {blockMean,critical} from '../wepoker9_rating.mjs'
import {verify as raw,references,evidence,panel} from './verify.mjs'
import {judge,judges} from './evidence.mjs'
import {config} from '../wpk9_session/controller.mjs'
import {loadRoom} from './engine.mjs'
export {references,evidence,panel}

const version=join(root,'versions/wpk9-v2')
const near=(a,b)=>Number.isFinite(a)&&Number.isFinite(b)&&Math.abs(a-b)<1e-7
export function conditional(x,values,t,self=false){
  check(values.length>=2&&values.every(Number.isFinite),'nonfinite terminal input')
  const expected=blockMean(values,t)
  if(self)check(values.every(v=>v===0)&&expected.mean===0&&expected.se===0&&
    expected.lower===null&&expected.upper===null,'incorrect baseline self contrast')
  check(sha(x)===sha(expected),'conditional interval mismatch')
}
export function verifyRunouts(dir,r){
  const audit=read(join(dir,r.key+'.runouts.json'))
  check(audit.format==='wpk2-runouts-1'&&audit.key===r.key&&audit.plan===r.plan&&
    audit.records===r.records&&audit.replayed===r.replayed&&
    audit.script===hashFile(join(root,'tools/wpk9_v2/runouts.mjs'))&&/^[0-9a-f]{64}$/.test(audit.source),
    'unmatched terminal audit')
  const {blocks,baseline}=r.config,t=critical(blocks-1,.025)
  check(audit.panels.length===r.panels.length&&audit.baseline===baseline,'missing audit panels')
  for(const [i,p] of r.panels.entries()){
    const item=audit.panels[i]
    check(item.label===p.label&&sha(Object.keys(item.arms))===sha(Object.keys(p.arms)),
      'missing runout panel')
    for(const [k,a] of Object.entries(p.arms)){
      const v=item.arms[k]
      const count=sum(Object.values(v.streets).map(z=>z.locked))
      const correction=sum(Object.values(v.streets).map(z=>z.adjustment))
      check(Object.keys(v.streets).length===3&&v.showdowns===a.showdowns&&v.showdowns>=count&&
        v.blocks.length===blocks&&near(v.observed,a.bb100)&&near(a.bb100+correction,v.absolute95.mean),
        'wrong runout totals')
      for(const [name,n] of Object.entries({pre:278256,flop:465,turn:30})){
        const {locked,runouts}=v.streets[name]
        check(Number.isInteger(locked)&&locked>=0&&runouts===n*locked,'wrong conditional deck size')
      }
      conditional(v.absolute95,v.blocks,t)
      conditional(v.delta95,v.blocks.map((x,j)=>x-item.arms[baseline].blocks[j]),t,k===baseline)
    }
  }
  return audit.panels
}
export function verify(dir=evidence,{full=true,only=null,runouts=true}={}){
  const reports=raw(dir,{full,only,runouts:false})
  if(runouts)for(const r of reports)verifyRunouts(dir,r)
  return reports
}
function session(base){
  const spec=read(join(base,'protocol.json')),file=k=>join(version,'session',k)
  const r=read(join(base,'session.json')),ref=join(evidence,'references.json'),cal=references(evidence)
  const fixed=read(join(version,'config/room0.json')),plain=fixed.arms.champion
  const settings=normalize({...fixed,baseline:'plain',seed:687312513,blocks:320,phase:'holdout',rotations:9,
    arms:{plain,champion:{...plain,kind:'adaptive_hu'}}})
  const expected={format:'wpk2-session-policy-1',config,weights:loadRoom(0).spec.sha256,
    history:hashFile(join(version,'history/history.wph'))}
  check(sha(spec)===sha(read(file('protocol.json')))&&spec.format==='wpk2-session-test-1'&&
    spec.calibration===hashFile(ref)&&sha(spec.policy)===sha(expected)&&
    sha(expected)===sha(read(file('policy.json')))&&sha(spec.settings)===sha(settings)&&
    spec.comparisons===18&&sha(spec.judges)===sha(judges())&&Object.keys(spec.executables).length===2&&
    ['build/wpk2e','build/wpk2_history'].every(k=>/^[a-f0-9]{64}$/.test(spec.executables[k])),
    'different session protocol')
  const files=['tools/wpk9_session/controller.mjs','tools/wpk9_session/profile.mjs','tools/wpk9_session/trial.mjs',
    'tools/wepoker9_stats.mjs','tools/wpk9_history/worker.cpp','include/wpk9_history/style.hpp',
    'tools/wpk9_v2/verify.mjs','tools/wpk9_v2/engine.mjs']
  check(sha(spec.sources)===sha(Object.fromEntries(files.map(k=>[k,hashFile(join(root,k))]))),'session code changed')
  check(r.protocol===sha(spec)&&r.key==='session'&&r.exam===cal.exams[0]&&r.replayed===1728000&&
    sha(r.config)===sha(settings)&&r.receipt==='OK '+r.replayed+' 手已复算结算 '+r.records&&
    r.panels.length===3&&r.comparisons===18,'bad session evidence')
  for(const [i,p] of r.panels.entries()){
    check(p.room===0&&r.config.lineups[i]===p.label,'wrong exam')
    panel(p,r.chips[p.label],r.config,spec.comparisons,true)
    const a=p.arms.champion,h=a.profiles.history
    check(h.hands===a.hands&&h.adjusted>0&&h.changed<=h.adjusted&&
      h.decisions<=a.search.decisions&&h.fallbacks<=a.search.fallbacks,'wrong session coverage')
  }
  check(sha(r.decision)===sha(judge(r,0,cal,r.profile)),'different decision')
  verifyRunouts(base,r)
  console.log('PASS session',r.replayed,r.decision.result)
}
if(process.argv[1]&&pathToFileURL(resolve(process.argv[1])).href===import.meta.url){
  const [dir,id]=process.argv.slice(2)
  if(dir==='--session')session(id?resolve(id):join(version,'session'))
  else{
    const reports=verify(dir?resolve(dir):evidence,{only:id})
    for(const t of reports)console.log(t.key,t.replayed,t.decision.result)
    console.log('PASS',sum(reports.map(t=>t.replayed)),'replays, net results, checks, tails, runouts')
  }
}
