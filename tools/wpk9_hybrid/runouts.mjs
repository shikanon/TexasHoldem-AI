// Conditional all-in readout AFTER a completed experiment. The action
// histories, starting stacks of later hands, fees and hole cards stay fixed.
// No model or simulation controller imports this file.
import {join} from 'node:path'
import {createHash} from 'node:crypto'
import {isMainThread,Worker,workerData,parentPort} from 'node:worker_threads'
import {name,root,check,read,sum,hashFile,sha} from '../wpk9/config.mjs'
import {loadBlock} from '../wpk9/run.mjs'
import {pack,evaluate} from '../wpk9_v2/runouts.mjs'
import {critical,blockMean} from '../wepoker9_rating.mjs'

const from=fn=>Object.fromEntries(['active','hybrid'].map(k=>[k,fn(k)]))
const total=(xs,k)=>sum(xs.map(x=>x[k]))
function calculate({dir,plan,digests,candidate,lane,jobs}){
  const c=plan.config
  for(let b=lane;b<c.blocks;b+=jobs){
    const block=loadBlock(dir,plan,b)
    check(sha(block)===digests[b],'invalid ledger digest')
    const deals=Array.from({length:c.hands},(_,i)=>pack(c,b,i))
    const digest=createHash('sha256').update(deals.join('')).digest('hex')
    const batch=[],index=[],cells={}
    for(const p of block.panels){
      cells[p.label]=from(id=>{
        const row=p.results[id==='hybrid'?candidate:id][0]
        const hero=(row.rot+2)%9
        check(row.cards===digest,'bad physical deals')
        return row.history.map((history,i)=>{
          const net=history[0],showdown=history[7]
          const cell={raw:net,adjusted:net,runouts:0,early:0}
          if(showdown){
            const t=row.ledger[i],q=t.request
            check(t.net[hero]===net&&q.show[hero]&&q.board===deals[i].slice(36),'showdown mismatch')
            batch.push([p.room,hero,q.button,q.stack,q.actions,deals[i],net,t.fee])
            index.push(cell)
          }
          return cell
        })
      })
    }
    const results=evaluate(batch)
    check(results.length===batch.length,'incomplete all-in integration')
    for(const [i,x] of results.entries())if(x){
      const [street,n,chips,actual,min,max]=x
      const cell=index[i]
      check(n===[278256,465,30][street]&&Number.isSafeInteger(chips)&&
        actual===cell.raw&&min<=chips/n&&chips/n<=max,'invalid conditional payoff')
      Object.assign(cell,{adjusted:chips/n,runouts:n,early:1})
    }
    const window=(labels,start,end)=>from(id=>{
      const entries=labels.flatMap(k=>cells[k][id].slice(start,end))
      return Object.fromEntries(['raw','adjusted','runouts','early'].map(k=>[k,total(entries,k)]))
    })
    const moving=c.lineups.filter(k=>k!=='R'),cut=c.switch_at
    const stats={all:window(c.lineups,0,c.hands),post:window(moving,cut,c.hands)}
    for(const k of c.lineups)stats[k]=window([k],k==='R'?0:cut,c.hands)
    parentPort.postMessage({b,stats})
  }
}
async function run(folder){
  check(name(folder),'provide a completed hybrid run name')
  const dir=join(root,'.local/wpk2',folder),plan=read(join(dir,'plan.json'))
  const {scores,planHash,digests,verified}=read(join(dir,'result.json'))
  const c=plan.config,jobs=Math.min(c.phase==="pilot"?2:6,c.blocks),rows=[]
  const candidate=plan.extension.selection?.mode?'hybrid':read(join(import.meta.dirname,'selection.json')).mode
  check(planHash===sha(plan)&&c.rotations===1&&digests.length===c.blocks&&
    verified===c.blocks*c.hands*c.lineups.length*Object.keys(c.arms).length,'need a completed trial')
  await Promise.all(Array.from({length:jobs},(_,lane)=>new Promise((ok,fail)=>{
    const w=new Worker(import.meta.filename,{workerData:{dir,plan,digests,candidate,lane,jobs}})
    w.on('message',({b,stats})=>{rows[b]=stats})
    w.once('error',fail);w.once('exit',code=>code?fail(Error('worker exit '+code)):ok())
  })))
  check(rows.filter(Boolean).length===c.blocks,'incomplete conditional study')
  const panels={}
  for(const k of Object.keys(rows[0])){
    const record=scores[k]??scores.panels[k][k==='R'?'all':'post']
    const scale=c.blocks*100/(6*record.arms.active.hands)
    const arms=from(id=>{
      const xs=rows.map(r=>r[k][id]),raw=total(xs,'raw')*scale/c.blocks
      check(Math.abs(raw-record.arms[id==='hybrid'?candidate:id].bb100)<1e-8,'raw score mismatch')
      return {raw,adjusted:total(xs,'adjusted')*scale/c.blocks,early:total(xs,'early'),runouts:total(xs,'runouts')}
    })
    const diffs=rows.map(r=>(r[k].hybrid.adjusted-r[k].active.adjusted)*scale)
    panels[k]={arms,adjustedDelta:{...blockMean(diffs,critical(c.blocks-1,.025)),diffs}}
  }
  console.log(JSON.stringify({planHash,records:sha(digests),candidate,script:hashFile(import.meta.filename),
    solver:hashFile(join(root,'build/wpk2_runouts')),driver:hashFile(join(root,'tools/wpk9_v2/runouts.mjs')),
    method:'Postmortem only. Exact unordered board completions at closed all-ins, conditional on all nine private hands and the public board so far. No change to actions, stacks of later deals, or the frozen decision. R is full-session. Each changing group uses post only.',panels},null,2))
}
if(isMainThread)await run(process.argv[2])
else calculate(workerData)
