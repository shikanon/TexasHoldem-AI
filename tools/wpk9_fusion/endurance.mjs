// Four hundred consecutive deals. The later part is measured on the
// actual carried stacks and does not condition on surviving a big loss.
import {join,resolve} from 'node:path'
import {root,read,hashFile,normalize,freeze,check,sha,sum} from '../wpk9/config.mjs'
import {blocks,verifyLedger} from '../wpk9/run.mjs'
import {score} from '../wpk9/metrics.mjs'
import {blockMean,critical} from '../wepoker9_rating.mjs'
import {compact} from '../wpk9_v2/evidence.mjs'
import {league} from '../wpk9_field/league.mjs'
import {selected} from '../wpk9_combined/controller.mjs'
import {players} from './controller.mjs'
import {components,weights,dir,selectedResponse} from './pilot.mjs'

const keys=['plain','combined','fusion'],stops=[10,25,50,100,200,210,225,250,300,400]
const agent=k=>({kind:'adaptive_hu',weights,binary:k==='fusion'?'build/wpk2_fusion':'build/wpk2_combined'})
const guest=k=>({kind:'blueprint',binary:'build/wpk2',weights:'versions/wpk9-v2/sparring/'+k+'.wpk'})
function setup(smoke){
  return normalize({phase:'pilot',engine:'build/wpk9_search',history:'ledger',hands:400,
    room_ids:[0],seed:smoke?1379391100:1379391160,primary:'R',switch_at:200,
    blocks:smoke?1:32,rotations:smoke?1:9,jobs:smoke?1:2,baseline:'plain',
    clone:'versions/wpk9-v2/phh/model.json',arms:Object.fromEntries(keys.map(k=>[k,agent(k)])),
    guests:{peer:guest('base'),student:guest('student'),seeker:guest('seeker'),
      response:{...guest('response'),binary:'build/wpk2e'}},
    lineups:['R','Moves','Network','PoolMix'],custom:{
      Moves:['lag','switch','tag','switch','switch','squeeze','switch','trap'],
      Network:['seeker','student','peer','response','student','peer','seeker','student'],
      PoolMix:['clone','clone','lag','pressure','clone','clone','station','tag']}})
}
const plan=()=>({config:setup(false),code:hashFile(import.meta.filename),stops,
  screen:hashFile(join(dir,'pilot.plan.json')),against:hashFile(join(dir,'../combined/design.json'))})
const mapping=smoke=>({plain:'plain',combined:smoke?'full':selected(),fusion:smoke?'active':selectedResponse()})
function summarize(c,data){
  const t=c.blocks>1?critical(c.blocks-1,.025):null
  function one(index,start,end){
    const first=(stops[start-1]??0)+1,last=stops[end]
    const width=last-first+1
    const samples=data.map(b=>b[index].slice(start,end+1).reduce((out,w)=>
      w.map((v,i)=>v+out[i]),[0,0,0]))
    const k=100/(6*c.rotations*width)
    const difference=(a,b)=>blockMean(samples.map(x=>(x[a]-x[b])*k),t)
    const value=i=>sum(samples.map(row=>row[i]))*k/samples.length
    return {first,last,n:c.blocks*c.rotations*width,plain:value(0),combined:value(1),fusion:value(2),
      vsStatic:difference(2,0),vsFixed:difference(2,1)}
  }
  return c.lineups.map((label,i)=>({label,parts:stops.map((_,j)=>one(i,j,j)),
    all:one(i,0,9),first100:one(i,0,3),mature:one(i,4,4),transition:one(i,5,7),late:one(i,8,9)}))
}

function windows(b){
  return b.panels.map(p=>{
    const cells=stops.map(()=>[0,0,0])
    for(const [j,r] of p.results.plain.entries()){
      for(const [k,id] of keys.entries()){
        const v=p.results[id][j],seat=(2+r.rot)%9
        check(r.cards===v.cards&&r.rot===v.rot&&v.ledger.length===400,'unpaired rotation')
        for(const [i,z] of v.ledger.entries()){
          if(i<10&&id==='fusion')
            check(sha(z.request)===sha(r.ledger[i].request)&&sha(z.net)===sha(r.ledger[i].net),
              'early change')
          cells[stops.findIndex(n=>n>i)][k]+=z.net[seat]
        }
      }
    }
    return cells
  })
}
function verify(r,smoke=false){
  const c=setup(smoke),n=c.hands*c.blocks*c.rotations
  const info=r.inputs
  check(r.format==='wpk2-endurance-1'&&r.replayed===r.verified&&n*keys.length*c.lineups.length===r.verified&&
    sha(c)===sha(r.config)&&sha(info.map)===sha(mapping(smoke))&&
    sha(components(false).source)===sha(info.source)&&sha(plan())===sha(info.plan)&&
    r.curves.length===c.blocks&&r.curves.every(b=>b.length===c.lineups.length&&
      b.every(x=>x.length===stops.length&&x[0][0]===x[0][2]&&x.every(y=>y.every(Number.isSafeInteger))))&&
    sha(summarize(c,r.curves))===sha(r.windows),'changed endurance evidence')
  for(const [i,p] of r.panels.entries())for(const [j,key] of keys.entries()){
    const a=p.arms[key],o=a.profiles.observation
    const totals=r.curves.map(b=>sum(b[i].map(x=>x[j])))
    const delta=totals.map((v,b)=>v*100/(6*c.hands*c.rotations)-
      sum(r.curves[b][i].map(x=>x[0]))*100/(6*c.hands*c.rotations))
    check(p.label===c.lineups[i]&&a.complete&&a.hands===n&&sum(totals)===a.chips&&
      Math.abs(a.bb100-a.chips*100/(6*n))<1e-7&&sha(a.pairedBlocks)===sha(delta)&&
      o.hands===n&&o.decisions+o.fallbacks===a.search.decisions,'bad per-arm results')
    if(key==='fusion')check(o.signals.count100>0&&o.signals.count10>0&&
      o.signals.count===o.signals.count10+o.signals.count25+o.signals.count50+o.signals.count100,
      'missing long history')
    if(smoke)check(!a.search.fallbacks&&!a.search.limited,'failed smoke decision')
  }
  check(r.panels[1].arms.fusion.profiles.observation.signals.resets>0,'no change detection')
  console.log('PASS 400-hand sessions',r.verified,info.map)
}
async function run(out,smoke){
  const c=setup(smoke)
  if(!smoke)check(sha(read(join(dir,'endurance.plan.json')))===sha(plan()),'changed design')
  const map=mapping(smoke)
  const protocol=await league(out,c,()=>({...components(),map,plan:plan()}),
    ()=>players(Object.values(map)),(id,seat,l)=>l.session(map[id],seat),'endurance')
  const verified=await verifyLedger(out,protocol),raw=score(out,protocol),r=compact(raw)
  const hashes=[],curves=[]
  for(const [i,p] of r.panels.entries())for(const [id,a] of Object.entries(p.arms))
    a.profiles.observation=raw.panels[i].arms[id].profiles.adapters['hero/combined']
  for(const b of blocks(out,protocol)){hashes.push(sha(b));curves.push(windows(b))}
  check(sha(hashes)===r.records,'different records')
  const report={...r,format:'wpk2-endurance-1',inputs:protocol.extension,curves,verified,windows:summarize(c,curves)}
  verify(report,smoke)
  freeze(join(out,'result.json'),report)
  if(!smoke)freeze(join(dir,'endurance.json'),report)
}

const [op,path]=process.argv.slice(2)
if(op==='plan')freeze(join(dir,'endurance.plan.json'),plan())
else if(op==='verify')verify(read(join(dir,'endurance.json')))
else if(path&&['run','smoke'].includes(op))await run(resolve(path),op==='smoke')
else throw Error('endurance.mjs plan | smoke DIR | run DIR | verify')
