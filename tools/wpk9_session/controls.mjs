// Negative controls. The sample requirement always uses the real rival;
// only the historical counts are exchanged. Never read a future receipt.
import {join,resolve} from 'node:path'
import {existsSync} from 'node:fs'
import {root,check,normalize,read,freeze,sha,hashFile,provenance,sum} from '../wpk9/config.mjs'
import {runtime,play,roster} from '../wpk9/play.mjs'
import {lock,blocks,blockPath,validateBlock,loadBlock,verifyLedger} from '../wpk9/run.mjs'
import {score} from '../wpk9/metrics.mjs'
import {blockMean,critical} from '../wepoker9_rating.mjs'
import {compact} from '../wpk9_v2/evidence.mjs'
import {engines,tracker} from './controller.mjs'

const dir=join(root,'versions/wpk9-v2/session')
const trainer=resolve(process.env.TRAINER_DIR??join(root,'../TexasHoldem-Trainer'))
const {plain,champion}=read(join(dir,'protocol.json')).settings.arms
const settings=(smoke=false)=>{
  const peer=weights=>({kind:'blueprint',binary:'build/wpk2',weights:'versions/wpk9-v2/sparring/'+weights+'.wpk'})
  return normalize({engine:'build/wpk9_search',phase:'pilot',history:'ledger',room_ids:[0],hands:100,
    rotations:smoke?1:9,jobs:smoke?1:2,seed:smoke?126787543:126788123,blocks:smoke?1:48,
    lineups:smoke?['R']:['R','Switches','Peers','Strong','Same'],switch_at:45,primary:'R',baseline:'plain',
    guests:smoke?{}:{peer:peer('base'),student:peer('student'),seeker:peer('seeker'),network:{...plain}},
    custom:smoke?{}:{
      Switches:['switch','fit','switch','lag','switch','station','switch','pressure'],
      Peers:['peer','student','seeker','student','peer','seeker','student','peer'],
      Strong:['network','pressure','peer','seeker','fit','student','guide_draw','trap'],
      Same:Array(8).fill('tag')},
    arms:{plain,pooled:champion,permuted:champion,actual:champion}})
}
const observe=['actual','pooled','permuted']
const filenames=['tools/wpk9_session/controls.mjs','tools/wpk9_session/controller.mjs',
  'versions/wpk9-v2/session/policy.json','versions/wpk9-v2/history/history.wph']
const sources=()=>Object.fromEntries(filenames.map(k=>[k,hashFile(join(root,k))]))
function differences(rows) {
  const t=rows.length>1?critical(rows.length-1,.025):null
  return Object.fromEntries(['plain','pooled','permuted'].map(k=>[k,
    blockMean(rows.map(r=>(sum(r.actual)-sum(r[k]))/(r[k].length*6)),t)]))
}
function verify(report,smoke=false){
  const c=settings(smoke),n=c.hands*c.rotations*c.blocks
  check(report.format==='session-controls-1'&&report.verified===report.replayed&&
    report.verified===n*c.lineups.length*4&&sha(report.config)===sha(c)&&
    report.panels.length===c.lineups.length&&sha(report.source)===sha(sources()),'unmatched controls')
  for(const {label,arms,scores,pairs} of report.panels){
    check(c.lineups.includes(label)&&scores.length===c.blocks&&sha(differences(scores))===sha(pairs),
      'invalid paired controls')
    for(const [id,r] of Object.entries(arms)){
      const chips=scores.flatMap(row=>row[id])
      const xs=scores.map(row=>sum(row[id])/(6*c.rotations))
      const delta=scores.map((row,i)=>xs[i]-sum(row.plain)/(6*c.rotations))
      check(r.hands===n&&chips.length===n/100&&sum(chips)===r.chips&&
        Math.abs(r.bb100-100*r.chips/(6*n))<1e-7&&sha(delta)===sha(r.pairedBlocks),'different records')
      if(id!=='plain')check(r.profiles.control.hands===n&&r.profiles.control.adjusted>0,'unobserved controls')
    }
  }
  console.log('PASS public-only controls',report.replayed)
}

async function run(output,smoke){
  const path=resolve(output),free=lock(path),lanes=[]
  const c=settings(smoke),keys=Object.keys(c.arms)
  const setup=()=>({version:'wpk9-1.1',config:c,inputs:provenance(c,trainer),external:null,
    projection:null,source:sources(),historyWorker:hashFile(join(root,'build/wpk2_history'))})
  try{
    const plan=setup()
    if(!smoke)check(sha(c)===sha(read(join(dir,'controls-plan.json'))),'unexpected config')
    freeze(join(path,'plan.json'),plan)
    for(let k=0;k<c.jobs;k++)lanes.push({rt:await runtime(c,trainer),hero:engines()})
    for(let b=0;b<c.blocks;b++){
      const file=blockPath(path,b)
      if(existsSync(file)){loadBlock(path,plan,b);continue}
      const data={index:b,plan:sha(plan),panels:[]}
      for(const label of c.lineups){
        const results=Object.fromEntries(keys.map(k=>[k,[]]))
        const queue=Array.from({length:c.rotations},(_,i)=>i)
        await Promise.all(lanes.map(async({rt,hero})=>{
          while(queue.length){
            const j=queue.shift(),rotation=(b+j)%9
            for(let i=0;i<keys.length;i++){
              const k=keys[(b+j+i)%keys.length]
              const engine={...rt,worker:p=>p===c.arms[k]?hero.primary:rt.worker(p),
                api:{createAgent(opts){
                  check(opts.seat===(2+rotation)%9&&opts.kind==='adaptive_hu'&&observe.includes(k),
                        'unexpected adaptive policy')
                  return tracker(opts.seat,hero.extra,k)
                }}}
              results[k][j]=await play(engine,c,trainer,b,0,label,rotation,k)
            }
          }
        }))
        data.panels.push({room:0,label,roster:roster(c,label,b),results})
      }
      validateBlock(plan,b,data)
      freeze(file,{hash:sha(data),data})
      console.log(new Date().toISOString(),'controls',(b+1)+'/'+c.blocks)
    }
    check(sha(plan)===sha(setup()),'altered controls')
    const verified=await verifyLedger(path,plan)
    const original=score(path,plan),r=compact(original)
    for(const [i,p] of r.panels.entries()){
      p.scores=[]
      for(const k of observe)
        p.arms[k].profiles.control=original.panels[i].arms[k].profiles.adapters['hero/session']
    }
    const records=[]
    for(const block of blocks(path,plan)){
      records.push(sha(block))
      for(const [i,p] of block.panels.entries())r.panels[i].scores.push(Object.fromEntries(
        keys.map(k=>[k,p.results[k].map(x=>x.chips)])))
    }
    check(sha(records)===r.records,'changed ledger')
    for(const p of r.panels)p.pairs=differences(p.scores)
    const report={...r,verified,format:'session-controls-1',source:plan.source,historyWorker:plan.historyWorker}
    verify(report,smoke)
    freeze(join(path,'controls.json'),report)
  }finally{
    for(const {rt,hero} of lanes){rt.close();hero.close()}
    free()
  }
}
const [op,path]=process.argv.slice(2)
if(op==='plan')freeze(join(dir,'controls-plan.json'),settings())
else if(op==='verify')verify(read(join(dir,'controls.json')))
else if((op==='smoke'||op==='run')&&path)await run(path,op==='smoke')
else throw Error('controls.mjs plan | smoke DIR | run DIR | verify')
