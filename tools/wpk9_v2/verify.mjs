// Replay the public window-level evidence without a GPU or private log files.
// Full per-action replay, when available, is done separately by evidence.mjs.
import {join,resolve} from 'node:path'
import {pathToFileURL} from 'node:url'
import {check,root,hashFile,read,sha,normalize,sum,line} from '../wpk9/config.mjs'
import {bootstrapTail} from '../wpk9/metrics.mjs'
import {rate,blockMean,critical} from '../wepoker9_rating.mjs'
import {judge,judges} from './evidence.mjs'

const version=join(root,'versions/wpk9-v2')
export const evidence=join(version,'evidence')
const near=(a,b)=>Number.isFinite(a)&&Number.isFinite(b)&&Math.abs(a-b)<1e-7
function interval(x,y,label){
  check(['mean','se','lower','upper'].every(k=>near(x[k],y[k])),label+' interval mismatch')
}
function receipt(report,hands){
  check(report.receipt==='OK '+hands+' 手已复算结算 '+report.records&&/^[a-f0-9]{64}$/.test(report.records),
    'missing settlement receipt')
}
export function references(dir){
  const calibration=read(join(dir,'references.json'))
  const c=calibration.config
  const n=c.blocks*c.rotations*c.hands*c.lineups.length*c.room_ids.length*Object.keys(c.arms).length
  receipt(calibration,n)
  check(calibration.format==='wpk2-calibration-1'&&calibration.count===12&&calibration.checks.length===12&&
    sha(normalize(read(join(version,'config/references.json'))))===sha(c),'altered calibration design')
  const seen=new Set()
  for(const probe of calibration.checks){
    const id=[probe.room,probe.label,probe.arm].join('/')
    check(!seen.has(id)&&c.room_ids.includes(probe.room)&&c.strong.includes(probe.label)&&
      Object.hasOwn(c.arms,probe.arm)&&probe.data.length===c.blocks,'bad reference '+id)
    seen.add(id)
    interval(probe,blockMean(probe.data,critical(c.blocks-1,.05/calibration.count)),id)
  }
  return calibration
}

export function panel(p,rows,c,comparisons,full=true){
  const count=c.hands*c.rotations*c.blocks
  check(rows.length===c.blocks&&rows.every((r,i)=>r.block===i),'incomplete window scores')
  const results=rate(rows,{...c,comparisons})
  const target=results.ratings.champion
  const hero=p.arms.champion
  const other=p.arms[c.baseline]
  const delta=rows.map(r=>(sum(r.scores.champion)-sum(r.scores[c.baseline]))/(6*c.rotations))
  check(hero.pairedBlocks.length===c.blocks&&hero.pairedBlocks.every((d,i)=>near(d,delta[i]))&&
    hero.positiveBlocks===delta.filter(x=>x>0).length,'mispaired blocks')
  interval(hero.delta,target.paired,'adjusted difference')
  interval(hero.delta95,blockMean(delta,critical(c.blocks-1,.025)),'paired')
  interval(hero.tailChange,target.paired_es5,'ES5')
  check(near(hero.bootstrap.point,hero.tailChange.mean)&&
    near(hero.bootstrap.alpha,.05/comparisons)&&hero.bootstrap.count===c.bootstrap,'bad tail metadata')
  if(full){
    const boot=bootstrapTail(rows,'champion',c.baseline,c.bootstrap,.05/comparisons,c.seed)
    check(sha(boot)===sha(hero.bootstrap),'bootstrap changed')
  }
  for(const [id,v] of [[c.baseline,other],['champion',hero]]){
    const chips=rows.flatMap(r=>r.scores[id])
    const values=rows.map(r=>sum(r.scores[id])/(6*c.rotations))
    check(v.hands===count&&v.windows===chips.length&&v.chips===sum(chips)&&
      near(v.profit100,chips.filter(x=>x>0).length/chips.length)&&
      near(v.bb100,100*sum(chips)/(6*count))&&near(v.es5,results.ratings[id].es5),'bad net results')
    interval(v.absolute,results.ratings[id].absolute,'absolute')
    interval(v.absolute95,blockMean(values,critical(c.blocks-1,.025)),'unadjusted')
    const seats='UTG UTG+1 MP LJ HJ CO BTN SB BB'.split(' ')
    check(sum(seats.map(k=>v.segments[k].n))===count&&
      sum(seats.map(k=>v.segments[k].chips))===v.chips,'position net mismatch')
    for(const k of line(c,p.label).filter(x=>x.startsWith('cfr_'))){
      const q=v.profiles.usage[k]
      check(q?.lookup>0&&q.hit+q.fallback===q.lookup,'missing CFR examiner')
    }
  }
}

export function verifyRunouts(dir,r){
  const audit=read(join(dir,r.key+'.runouts.json'))
  check(audit.key===r.key&&audit.plan===r.plan&&audit.records===r.records&&
    audit.replayed===r.replayed&&audit.script===hashFile(join(root,'tools/wpk9_v2/runouts.mjs')),
    'unmatched terminal audit')
  const {blocks,baseline}=r.config,t=critical(blocks-1,.025)
  check(audit.panels.length===r.panels.length&&audit.baseline===baseline,'missing audit panels')
  for(const [i,p] of r.panels.entries()){
    const item=audit.panels[i]
    check(item.label===p.label,'missing runout panel')
    for(const [k,a] of Object.entries(p.arms)){
      const v=item.arms[k]
      const count=sum(Object.values(v.streets).map(z=>z.locked))
      const correction=sum(Object.values(v.streets).map(z=>z.adjustment))
      check(v.showdowns===a.showdowns&&v.showdowns>=count&&v.blocks.length===blocks&&
        near(v.observed,a.bb100)&&near(a.bb100+correction,v.absolute95.mean),'wrong runout totals')
      for(const [name,n] of Object.entries({pre:278256,flop:465,turn:30})){
        const {locked,runouts}=v.streets[name]
        check(Number.isInteger(locked)&&locked>=0&&runouts===n*locked,'wrong conditional deck size')
      }
      interval(v.absolute95,blockMean(v.blocks,t),'conditional net')
      interval(v.delta95,blockMean(v.blocks.map((x,j)=>x-item.arms[baseline].blocks[j]),t),'conditional difference')
    }
  }
  return audit.panels
}

export function verify(dir=evidence,{full=true,only=null,runouts=true}={}){
  const calibration=references(dir)
  const protocol=read(join(dir,'protocol.json'))
  const design=join(version,'config/studies.json')
  const {tests,family,bootstrap}=read(design)
  check(protocol.format==='wpk2-protocol-1'&&protocol.family===family&&family>=tests.length&&
    Object.keys(protocol.tests).length===tests.length&&protocol.design===hashFile(design)&&
    sha(judges())===sha(protocol.judges),'design or judges changed')
  const studies=[]
  for(const {id,room,baseline,blocks,seed,file,engine} of tests){
    if(only&&id!==only)continue
    const r=read(join(dir,id+'.json'))
    const spec=protocol.tests[id]
    const c=r.config
    const raw=join(root,spec.config)
    const arm=c.arms.champion
    check(spec.config==='versions/wpk9-v2/config/'+id+'.json'&&hashFile(raw)===spec.hash&&
      sha(normalize(read(raw)))===sha(c)&&r.key===id&&r.protocol===sha(protocol)&&
      c.room_ids.length===1&&c.room_ids[0]===room&&c.baseline===baseline&&c.seed===seed&&
      c.blocks===blocks&&c.jobs===1&&c.bootstrap===bootstrap&&arm.weights==='versions/wpk9-v2/models/'+file&&
      arm.binary==='build/'+engine&&hashFile(join(root,arm.weights))===spec.weights,'experiment changed')
    check(r.calibration===sha(calibration)&&spec.calibration===hashFile(join(dir,'references.json'))&&
      calibration.exams[room]===r.exam&&r.comparisons===18*family&&r.multiple===family,'wrong reference')
    check(r.replayed===blocks*900*6&&r.panels.length===3,'incomplete experiment')
    receipt(r,r.replayed)
    for(const [i,p] of r.panels.entries()){
      check(p.room===room&&p.label===c.lineups[i],'wrong panel')
      panel(p,r.chips[p.label],c,r.comparisons,full)
    }
    check(sha(judge(r,room,calibration,r.profile))===sha(r.decision),'inconsistent gate')
    if(runouts)verifyRunouts(dir,r)
    studies.push(r)
  }
  check(studies.length>0,'missing experiment')
  return studies
}

if(process.argv[1]&&pathToFileURL(resolve(process.argv[1])).href===import.meta.url){
  const tests=verify(process.argv[2]||evidence,{only:process.argv[3]})
  for(const t of tests)console.log(t.key,t.replayed,t.decision.result)
  console.log('PASS',sum(tests.map(t=>t.replayed)),'hands, window scores, calibration, adjusted intervals and tail bounds')
}
