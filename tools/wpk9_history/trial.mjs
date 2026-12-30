// Separate pilot. The standard Trainer, policy projection, card addressing,
// accounting and full ledger replay are used unchanged. The hero observation
// hook is replaced explicitly, never applied to any of the opponents.
import {existsSync} from 'node:fs'
import {resolve,join} from 'node:path'
import {root,check,normalize,read,hashFile,sha,freeze,provenance,line,sum} from '../wpk9/config.mjs'
import {blockPath,blocks,loadBlock,lock,validateBlock,verifyLedger} from '../wpk9/run.mjs'
import {runtime,play,roster} from '../wpk9/play.mjs'
import {score} from '../wpk9/metrics.mjs'
import {critical,blockMean} from '../wepoker9_rating.mjs'
import {loadRoom} from '../wpk9_v2/engine.mjs'
import {compact} from '../wpk9_v2/evidence.mjs'
import {createObserver,bridge} from './agent.mjs'

const version=join(root,'versions/wpk9-v2')
const dir=join(version,'history')
const trainer=resolve(process.env.TRAINER_DIR??join(root,'../TexasHoldem-Trainer'))
const champion=loadRoom(0)
const worker='build/'+champion.spec.engine
const weights='versions/wpk9-v2/models/'+champion.spec.file
const parent={kind:'blueprint',binary:worker,weights}
const test={...parent,kind:'adaptive_hu'}
const source=()=>Object.fromEntries(['agent.mjs','trial.mjs','worker.cpp'].map(
  k=>[k,hashFile(join(import.meta.dirname,k))]).concat(
    [['style',hashFile(join(root,'include/wpk9_history/style.hpp'))],
     ['layer',hashFile(join(dir,'history.wph'))],['binary',hashFile(join(root,'build/wpk2_history'))]]))
function design(name) {
  const main=name==='sessions',smoke=name==='smoke'
  check(main||smoke||name==='compare','unknown history trial')
  const scales=main?{personal:850}:smoke?{zero:0,personal:850}:{blended:450,personal:850}
  const cfg={engine:'build/wpk9_search',phase:'pilot',seed:main?894318455:smoke?32319977:894318372,
    blocks:smoke?1:main?28:9,hands:smoke?60:main?250:200,rotations:smoke?1:9,jobs:smoke?1:2,
    history:'ledger',primary:'R',room_ids:[0],budget_ms:1200,switch_at:main?100:80,
    lineups:smoke?['R']:['R','Loose','Tight','Shifts','Peers'],
    guests:{peer:{kind:'blueprint',binary:'build/wpk2',weights:'versions/wpk9-v2/sparring/base.wpk'}},
    custom:{Loose:['station','lag','fit','maniac','station','lag','maniac','station'],
      Tight:['tag','nit','squeeze','tag','guide','nit','squeeze','tag'],
      Shifts:['switch','lag','switch','fit','guide','switch','switch','station'],
      Peers:['peer','peer','tag','peer','peer','guide_draw','squeeze','peer']},
    baseline:'static',arms:{static:parent,...Object.fromEntries(Object.keys(scales).map(k=>[k,test]))}}
  if(smoke){cfg.guests={};cfg.custom={}}
  return {name,kind:'history-duel-only',scales,config:normalize(cfg)}
}

async function trial(name,where){
  const tag=design(name)
  const c=tag.config
  const out=resolve(where)
  const release=lock(out)
  const workers=[]
  try{
    const setup=()=>({version:'wpk9-1.1',...tag,inputs:provenance(c,trainer),external:null,
      projection:null,historyFiles:source()})
    const plan=setup()
    freeze(join(out,'plan.json'),plan)
    for(let i=0;i<c.jobs;i++)workers.push({rt:await runtime(c,trainer),peer:bridge(champion.file)})
    const ids=Object.keys(c.arms)
    for(let b=0;b<c.blocks;b++){
      const file=blockPath(out,b)
      if(existsSync(file)){loadBlock(out,plan,b);continue}
      const data={index:b,plan:sha(plan),panels:[]}
      for(const label of c.lineups){
        check(line(c,label).every(k=>!k.startsWith('adaptive')),'unregistered observer')
        const results=Object.fromEntries(ids.map(k=>[k,[]]))
        const schedule=Array.from({length:c.rotations},(_,j)=>j)
        await Promise.all(workers.map(async({rt,peer})=>{
          while(schedule.length){
            const j=schedule.shift(),rotation=(b+j)%9
            for(let i=0;i<ids.length;i++){
              const key=ids[(i+j+b)%ids.length]
              const api={createAgent({kind,seat}){
                check(kind==='adaptive_hu'&&seat===(rotation+2)%9&&Object.hasOwn(tag.scales,key),
                  'unexpected opponent or policy')
                return createObserver(seat,tag.scales[key],peer)
              }}
              results[key][j]=await play({...rt,api},c,trainer,b,0,label,rotation,key)
            }
          }
        }))
        if(name==='smoke'){
          for(const id of ids){
            const r=results[id][0]
            check(!r.search.fallbacks&&!r.search.limited,'history fallback')
            if(id==='zero')check(r.actions===results.static[0].actions,'zero-conditioning mismatch')
          }
        }
        data.panels.push({room:0,label,roster:roster(c,label,b),results})
      }
      validateBlock(plan,b,data)
      freeze(file,{hash:sha(data),data})
      console.log(new Date().toISOString(),name,b+1,c.blocks)
    }
    check(sha(plan)===sha(setup()),'changed runtime')
    const verified=await verifyLedger(out,plan)
    const r=score(out,plan)
    check(verified===r.replayed,'missing receipts')
    const summary=compact(r)
    for(const [j,p] of summary.panels.entries()){
      p.scores=[]
      for(const [k,a] of Object.entries(p.arms))
        a.profiles.adapters=r.panels[j].arms[k].profiles.adapters??{}
    }
    const records=[]
    for(const b of blocks(out,plan)){
      records.push(sha(b))
      for(const [j,p] of b.panels.entries())
        summary.panels[j].scores.push(Object.fromEntries(Object.entries(p.results).map(
          ([k,v])=>[k,v.map(x=>x.chips)])))
    }
    check(sha(records)===r.records,'altered ledger')
    const evidence={...summary,format:'wpk2-history-pilot-1',name,verified,
      scale:tag.scales,source:plan.historyFiles,weights:champion.spec.sha256}
    verify(evidence)
    freeze(join(out,'history.json'),evidence)
    for(const p of summary.panels)console.log(p.label,...Object.entries(p.arms).map(
      ([k,v])=>[k,v.bb100.toFixed(1),v.delta95?.mean?.toFixed(1),v.search.fallbacks]))
    console.log('PASS',verified,r.records)
  }finally{
    for(const {rt,peer} of workers){rt.close();peer.close()}
    release()
  }
}
function verify(v) {
  const tag=design(v.name),c=tag.config
  check(v.format==='wpk2-history-pilot-1'&&v.weights===champion.spec.sha256&&
    v.source.layer===hashFile(join(dir,'history.wph'))&&sha(v.config)===sha(c)&&
    sha(v.scale)===sha(tag.scales)&&v.verified===v.replayed&&
    v.verified===c.hands*c.blocks*c.rotations*c.lineups.length*Object.keys(c.arms).length&&
    v.panels.length===c.lineups.length,
    'history design mismatch')
  const t=c.blocks>1?critical(c.blocks-1,.025):null
  for(const [i,p] of v.panels.entries()){
    check(p.label===c.lineups[i]&&p.scores.length===c.blocks&&
      sha(Object.keys(p.arms))===sha(Object.keys(c.arms)),'incomplete history panels')
    for(const [k,a] of Object.entries(p.arms)){
      const avg=s=>sum(s)*100/(6*c.hands*c.rotations)
      const dx=p.scores.map(x=>avg(x[k])-avg(x.static))
      check(a.hands===c.blocks*c.rotations*c.hands&&sum(p.scores.flatMap(x=>x[k]))===a.chips&&
        sha(dx)===sha(a.pairedBlocks)&&sha(blockMean(dx,t))===sha(a.delta95),'mismatched paired result')
      if(k!=='static')check(a.profiles.adapters['hero/history'].hands===a.hands,'incomplete observation')
    }
  }
}
const [name,out]=process.argv.slice(2)
if(name==='verify'){
  for(const k of ['compare','sessions'])verify(read(join(dir,k+'.json')))
  console.log('PASS history pilot score checks')
}else if(name&&out)await trial(name,out)
else throw Error('trial.mjs smoke|compare|sessions OUTPUT or verify')

