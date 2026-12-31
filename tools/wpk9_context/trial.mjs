// Run controls first. They are reused byte-for-byte, never used as training data.
import {join} from 'node:path'
import {existsSync} from 'node:fs'
import {Worker,isMainThread,workerData} from 'node:worker_threads'
import {root,sha,read,check,freeze,name} from '../wpk9/config.mjs'
import {lock,blockPath,loadBlock,validateBlock,verifyLedger} from '../wpk9/run.mjs'
import {roster,runtime,play} from '../wpk9/play.mjs'
import {trainer,prepare,session,auditRoutes,controls,candidates,by} from './protocol.mjs'

async function runLane({dir,base,lane,plan,reference,snapshot,mode}){
  const c=plan.config,rt=await runtime(c,trainer)
  const build=mode==='controls'?null:(await import('./controller.mjs')).contextSeat
  const ids=mode==='controls'?controls:mode==='pilot'?[...controls,...candidates]:candidates
  try{
    for(let b=lane;b<c.blocks;b+=c.jobs){
      const file=blockPath(dir,b)
      if(existsSync(file)){auditRoutes(loadBlock(dir,plan,b),plan);continue}
      const rot=b%9,block={index:b,plan:sha(plan),panels:[]}
      const previous=mode==='run'?loadBlock(base,reference,b):null
      for(const [k,label] of c.lineups.entries()){
        const results={...previous?.panels[k].results,...by(ids,()=>[])}
        for(let j=0;j<ids.length;j++){
          const id=ids[(b+j+k)%ids.length]
          const local=session(rt,c,b,rot,id,label,snapshot,build)
          results[id].push(await play(local,c,trainer,b,0,label,rot,id))
        }
        block.panels.push({room:0,label,roster:roster(c,label,b),results})
      }
      validateBlock(plan,b,block)
      auditRoutes(block,plan)
      freeze(file,{hash:sha(block),data:block})
      console.error(new Date().toISOString(),mode,'block',b)
    }
  }finally{rt.close()}
}
async function main(){
  const [mode,folder,source='FullExam1',...extra]=process.argv.slice(2)
  check(!extra.length&&name(folder)&&name(source)&&['controls','pilot','run','verify'].includes(mode),
    'controls|pilot|run|verify NAME [FullExam1]')
  const path=join(root,'.local/wpk2',folder),base=join(path,'controls')
  const dir=mode==='controls'?base:path
  const release=lock(dir)
  try{
    const snapshot=read(join(root,'.local/wpk2',source,'seed.json'))
    const reference=prepare(snapshot),plan=mode==='controls'?reference:prepare(snapshot,mode==='pilot',true)
    const planFile=join(dir,'plan.json')
    if(mode==='run'||mode==='verify')check(sha(reference)===sha(read(join(base,'plan.json'))),'control settings changed')
    if(mode!=='verify')freeze(planFile,plan)
    check(sha(plan)===sha(read(planFile)),'experiment changed')
    if(mode!=='verify'){
      await Promise.all(Array.from({length:plan.config.jobs},(_,lane)=>new Promise((ok,fail)=>{
        const w=new Worker(import.meta.filename,{workerData:{dir,base,lane,plan,reference,snapshot,mode}})
        w.once('error',fail)
        w.once('exit',s=>s?fail(Error('worker exit '+s)):ok())
      })))
    }
    if(mode==='controls')return
    const verified=await verifyLedger(dir,plan)
    check(sha(plan)===sha(prepare(snapshot,mode==='pilot',true)),'inputs changed')
    if(mode==='pilot'){console.log('PASS pilot '+verified);return}
    const {summarize}=await import('./stats.mjs')
    const summary=summarize(dir,plan,verified,(block,p)=>{
      auditRoutes(block,p)
      const ref=loadBlock(base,reference,block.index)
      for(const [k,panel] of block.panels.entries())for(const id of controls)
        check(sha(panel.results[id])===sha(ref.panels[k].results[id]),'different paired controls')
    })
    const file=join(dir,'result.json')
    if(mode==='run')freeze(file,summary)
    check(sha(summary)===sha(read(file)),'replay differs')
    console.log('PASS context',verified,sha(summary))
  }finally{release()}
}
if(isMainThread)await main()
else await runLane(workerData)
