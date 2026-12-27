import {DatabaseSync} from 'node:sqlite'
import {fork} from 'node:child_process'
import {randomUUID,createHash} from 'node:crypto'
import {mkdirSync,writeFileSync,renameSync,existsSync} from 'node:fs'
import {join,resolve} from 'node:path'
import {isDeepStrictEqual as same} from 'node:util'
import {setTimeout as sleep} from 'node:timers/promises'
import {defaultBinary} from '../tools/wepoker9_worker.mjs'
import {memory} from './eval/memory.mjs'
import {host,trainerDefault,fileHash,trainerHash} from './server.mjs'
import {browser} from './driver/browser.mjs'
import {permit} from './driver/permit.mjs'
import {native} from './driver/native.mjs'
import {Scorer,compareRuns,direct} from './room/score.mjs'
import {options} from './options.mjs'

const now=()=>performance.timeOrigin+performance.now()
const check=(ok,msg)=>{if(!ok)throw Error('Lab: '+msg)}
const save=(file,body)=>writeFileSync(file,body,{mode:0o600,flag:'wx'})
export const demo=[{holes:{0:'AsAh'},script:[[2,'r18'],...[3,4,5,6,7,8].map(i=>[i,'f'])]}]

function worker(){
  const proc=fork(new URL('./agent.mjs',import.meta.url),[],{execArgv:[],
    serialization:'advanced',stdio:['ignore','ignore','inherit','ipc'],
    env:{HOME:process.env.HOME,PATH:process.env.PATH,LANG:process.env.LANG}})
  let pending,ended=false
  const finish=(error,value)=>{
    if(!pending)return
    const {resolve,reject,timer}=pending
    pending=null
    clearTimeout(timer)
    if(error)reject(error)
    else resolve(value)
  }
  const done=new Promise(resolve=>proc.on('exit',()=>{
    ended=true;finish(Error('agent exited'));resolve()
  }))
  proc.on('error',finish)
  proc.on('message',m=>finish(m.type==='error'?Error(m.message):null,m))
  const ask=m=>new Promise((resolve,reject)=>{
    check(!ended&&!pending&&proc.connected,'agent unavailable')
    pending={resolve,reject,timer:setTimeout(()=>{finish(Error('agent watchdog'));proc.kill('SIGKILL')},5000)}
    proc.send(m,e=>{if(e)finish(e)})
  })
  async function close(){
    if(!ended&&proc.connected)proc.send({type:'stop'},()=>{})
    const killer=setTimeout(()=>proc.kill('SIGKILL'),1200)
    await done
    clearTimeout(killer)
  }
  return {ask,close}
}
export async function freshInputFrame(surface,live,report,clock=now){
  for(let i=0;i<3;i++){
    live()
    const start=clock()
    const frame=await surface.shot()
    live()
    const elapsed=clock()-start
    if(elapsed>=0&&elapsed<=110)return frame
    report.discardedCaptures=(report.discardedCaptures??0)+1
  }
  throw Error('Lab: no fresh native input frame')
}
export const distribution=values=>{
  const xs=values.toSorted((a,b)=>a-b)
  const get=p=>xs[Math.ceil(xs.length*p)-1]??null
  return {n:xs.length,p50:get(.5),p95:get(.95),max:get(1)}
}
export async function run({
  trainerDir=trainerDefault,mode='flop_only',hero=0,ante=3,seed=17,lineup='mix',depthBB=100,
  hands=1,fixtures=[],initialStacks=null,driver='browser',scale=1,visible=false,picker=false,
  access='preview',allowAllIn=false,maxChips=2147483647,ponder=true,book,paired=false,
  out='build/vision/runs',record=false,split='development',profile='blueprint',iterations=169,
  policySeed=29,budget=1900,onProgress,confirm,signal,theme='classic',windowTest=false,expectedStep
}={}){
  check(['preview','step','auto'].includes(access)&&['browser','macos'].includes(driver)&&
    ['research','prior','blueprint'].includes(profile)&&Number.isSafeInteger(hands)&&hands>=1&&
    hands<=10000&&Number.isSafeInteger(maxChips)&&maxChips>0&&maxChips<=2147483647&&
    Number.isSafeInteger(policySeed)&&policySeed>0&&policySeed<=2147483646&&
    ['development','pilot','validation','holdout','fixture'].includes(split),'bad parameters')
  check(access!=='step'||typeof confirm==='function','step requires human confirmation')
  check([paired,ponder,picker,visible,allowAllIn,record].every(v=>typeof v==='boolean')&&
    Number.isSafeInteger(iterations)&&iterations>0&&iterations<=1000000&&
    Number.isSafeInteger(budget)&&budget>0&&budget<=2400&&(!record||hands<=10),'invalid permissions or budget')
  check(driver!=='macos'||(!allowAllIn&&hands<=100&&scale===1&&theme==='classic'),'macOS input limits')
  if(driver==='macos')maxChips=Math.min(maxChips,600)
  check(typeof windowTest==='boolean'&&(!windowTest||(driver==='macos'&&!picker&&split==='fixture')),'invalid window test')
  check(driver==='macos'&&access==='step'?typeof expectedStep==='string':expectedStep===undefined,
    'expected action required exclusively for a macOS step')
  check(['classic','four'].includes(theme),'unknown theme')
  const meter=await memory()
  check(!visible,'browser tests require a dedicated headless window')
  const allowInput=access!=='preview',id=randomUUID()
  const dir=resolve(out,id)
  mkdirSync(dir,{recursive:true,mode:0o700})
  trainerDir=resolve(trainerDir)
  const cfg={trainerDir,mode,hero,ante,seed,lineup,depthBB,fixtures,initialStacks,theme}
  const policy={seed:policySeed,iterations,budget_ms:budget,continuation:profile}
  const scorer=new Scorer({hero})
  const metadata=()=>({policy,trainer:trainerHash(trainerDir),engine_sha256:fileHash(defaultBinary),
    libraryHashes:book?[book].flat().map(fileHash):[]})
  const report={version:1,windowTest:windowTest||undefined,expectedStep,badge:true,ackSeq:true,id,mode,ante,hero,lineup,seed,depthBB,split,driver,scale,theme,policy,profile,
    access,allowAllIn,maxChips,ponder,requested:hands,complete:false,frames:0,attempts:0,confirmed:0,
    frameHashes:record?[]:undefined,frameTimes:record?[]:undefined,steps:{},comparison:null,diagnostics:record,
    oracleStopped:false,receipts:0,started:new Date().toISOString(),
    observedTypes:{allInRaise:0,allInCall:0,refundHands:0,sidePotHands:0},perStreet:[0,0,0,0]}
  let candidate,armed=false
  const checkpoint=state=>{
    const body={state,id,split,seed,hands:n,requested:hands,frames:report.frames,
      attempts:report.attempts,confirmed:report.confirmed,receipts:report.receipts,
      windowUnknown:awaiting||armed}
    save(join(dir,'next.json'),JSON.stringify(body))
    renameSync(join(dir,'next.json'),join(dir,'progress.json'))
  }
  const timing={capture:[],agent:[],preVisible:[],ack:[],engine:[],turnToAck:[]}
  let server,surface,agent,last,submittedAt=null,awaiting=false,start=now(),changedAt,turnAt
  let n=0,replies=0,held=null,latestPaint=0
  const live=()=>check(!signal?.aborted&&!server.stopped,'session halted')
  function archive(name,b){if(record)save(join(dir,name+'.png'),b)}
  async function update(action){
    await action()
    changedAt=now()
    await server.waitForPaint()
  }
  try {
    checkpoint('preparing')
    candidate=metadata()
    Object.assign(report,candidate)
    server=await host({...cfg,driver})
    check(server.hash===candidate.trainer,'Trainer changed')
    report.trainer=server.hash
    surface=await (driver==='browser'?browser:native)(server.url,{trainerDir,allowInput,visible,picker,scale,windowTest,expectedStep})
    const contract={run:id,badge:true,room:'trainer-'+id,hero,ante,mode,depthBB,policy,allowInput,step:access==='step',allowAllIn,
      maxChips,ponder,book,database:join(dir,'journal.sqlite'),startStack:initialStacks??undefined}
    await meter.start()
    agent=worker()
    archive('palette',surface.palette)
    const ready=await agent.ask({type:'init',cfg:contract,palette:surface.palette})
    report.palette=ready.version
    report.startupMs=now()-start
    await update(server.start)
    for(;;){
      live()
      check(++report.frames<=hands*600,'frame limit')
      scorer.mark(server.truth())
      const at=now()
      // A delayed system capture may already have spent the time needed to
      // validate and deliver a click. Discard only before the agent sees it.
      // Never retry an input, a receipt, or an unrecognized frame.
      const png=last=driver==='macos'&&held&&!awaiting
        ? await freshInputFrame(surface,live,report)
        : await surface.shot()
      const captured=now()
      timing.capture.push(captured-at)
      const stamp={startMs:at-start,readyMs:captured-start}
      if(record)report.frameTimes.push(stamp)
      if(record)report.frameHashes.push(createHash('sha256').update(png).digest('hex'))
      archive(String(report.frames).padStart(6,'0'),png)
      live()
      const m=await agent.ask({type:'frame',png,at,captured,submittedAt})
      timing.agent.push(now()-captured)
      live()
      if(m.observation){
        // The one-way score channel runs only after the agent has frozen a
        // proposal. It can revoke the experiment on a mismatch, never fix it.
        scorer.observe(server.truth(),m.observation)
        if(scorer.mismatches){report.oracleStopped=true;throw Error('scoring discrepancy')}
      }
      let receipt
      if(m.type==='end'){
        receipt=server.receipt()
        if(held||!receipt||receipt.hand!==m.hand||receipt.pot!==m.pot||receipt.fee!==m.fee||
            !same(receipt.next_stack,m.stacks)){
          report.oracleStopped=true
          throw Error('receipt mismatch')
        }
        report.receipts++
      }
      if(submittedAt!==null){
        timing.ack.push(now()-submittedAt)
        timing.turnToAck.push(now()-turnAt)
        report.confirmed++
        awaiting=false
        armed=false
        submittedAt=null
        if(access==='step'&&m.type!=='end'){report.stopped='step';break}
      }
      if(m.type==='advance'){
        await update(server.bot)
      }else if(m.type==='preview'||m.type==='verify'){
        const {action,source,method,decision_ms,hand,turn}=m.proposal
        report.lastProposal={action,source,method,decision_ms,hand,turn}
        report.perStreet[m.proposal.street]++
        if(m.proposal.allIn)report.observedTypes[action==='c'?'allInCall':'allInRaise']++
        timing.engine.push(decision_ms)
        timing.preVisible.push(at-changedAt)
        turnAt=changedAt
        if(m.type==='preview'){report.stopped='preview';break}
        if(access==='step'){
          const remaining=Math.floor(at+8400-now())
          const controller=new AbortController()
          const timer=setTimeout(()=>controller.abort(),Math.max(0,remaining))
          try {
            if(remaining<=0||await Promise.race([confirm(m.proposal,controller.signal,remaining),
              new Promise(r=>controller.signal.addEventListener('abort',()=>r(false),{once:true}))])!==true){
              report.stopped='declined';break
            }
          }finally{clearTimeout(timer);controller.abort()}
        }
        check(!held,'unexpected second proposal')
        latestPaint=server.paint
        held=permit(m.proposal,m.observation,{allowAllIn,maxChips,hero})
        live()
        const approval=await agent.ask({type:'reserve',hash:m.proposal.hash})
        check(approval.type==='reserved','missing prewrite')
        armed=true
      }else if(m.type==='input'){
        const c=m.command
        check(allowInput&&held&&
          latestPaint===server.paint&&now()<=m.expires&&!awaiting,'revoked input')
        held(c)
        if(c.final){awaiting=true;report.attempts++}
        report.steps[c.op==='fill'?'fill':c.role]=(report.steps[c.op==='fill'?'fill':c.role]??0)+1
        live()
        stamp.sendMs=now()-start
        check(stamp.sendMs-stamp.readyMs<=150,'expired before dispatch')
        await surface.perform(c)
        stamp.doneMs=now()-start
        if(c.final){
          submittedAt=now()
          held=null
          check(submittedAt-m.first<10000,'input time limit')
          await server.waitForPaint(latestPaint+1)
          changedAt=submittedAt
        }else if(driver==='macos')await sleep(40)
      }else if(m.type==='end') {
        scorer.record(receipt,m.intents)
        check(!scorer.failed,'unverified receipt')
        report.engine=m.engine
        n++
        checkpoint('playing')
        replies+=m.intents.length
        onProgress?.({id,n,frames:report.frames,replies,elapsedMs:now()-start})
        if(n===hands){report.complete=true;break}
        if(access==='step'){report.stopped='step';break}
        await update(server.start)
      }else throw Error('bad protocol')
    }
  } catch(e){
    report.error=e.message.replace(/http[^ ]+/g,'[redacted]').slice(0,250)
    if(last&&record)archive('fault',last)
    // Keep a settled but visually unverified final hand outside the scored
    // sample. Never settle by guessing, retry an input or substitute zero.
    const lastReceipt=server?.receipt()
    if(lastReceipt&&lastReceipt.hand>scorer.summary().hands) {
      const {hand,hero_net,hero_total,fee,pot}=lastReceipt
      report.unverifiedReceipt={hand,hero_net,hero_total,fee,pot}
    }
  } finally {
    report.memory=await meter.stop()
    server?.close()
    await Promise.allSettled([agent?.close(),surface?.close()])
  }
  const result=scorer.results()
  report.summary=result.summary
  report.submissionMs=result.hands.flatMap(h=>h.intents.map(i=>Math.ceil(i.latencyMs)))
  for(const h of result.hands) {
    if(h.returned?.some(n=>n>0))report.observedTypes.refundHands++
    if(h.pots?.length>1)report.observedTypes.sidePotHands++
  }
  const dbfile=join(dir,'journal.sqlite')
  if(existsSync(dbfile)){
    let db
    try {
      db=new DatabaseSync(dbfile,{readOnly:true})
      const counts=db.prepare('SELECT status,count(*) AS n FROM intents GROUP BY status').all()
      report.journal=Object.fromEntries(counts.map(x=>[x.status,x.n]))
      if((report.journal.confirmed??0)!==report.confirmed||report.journal.reserved||report.journal.unknown){
        armed=true
        report.error??='journal reconciliation failed'
      }
    }catch{armed=true;report.error??='journal unreadable'}finally{db?.close()}
  }
  report.unknown=awaiting||armed
  if(report.unknown)report.complete=false
  report.incompleteHands=hands-n
  report.timing=Object.fromEntries(Object.entries(timing).map(([k,arr])=>[k,distribution(arr)]))
  report.elapsedMs=now()-start
  save(join(dir,'vision.json'),JSON.stringify(report)+'\n')
  if(report.complete&&paired){
    checkpoint('reference')
    try {
      const reference=metadata()
      check(same(candidate,reference),'different reference environment')
      const ref=await direct(cfg,{hands,options:({hand,actions})=>options(policy,hand,actions.length),engineOptions:{book}})
      check(same(reference,metadata()),'reference sources changed')
      report.comparison=compareRuns(ref,result,{reference,candidate})
      report.direct=ref.summary
    }catch(e){report.referenceError=e.message}
  }
  save(join(dir,'report.json'),JSON.stringify(report,null,2)+'\n')
  checkpoint(report.error||report.referenceError?'failed':report.complete?'complete':report.stopped)
  return {dir,report,hands:result.hands}
}
