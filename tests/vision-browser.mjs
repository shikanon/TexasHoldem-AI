// End-to-end tests use a fresh headless browser for each isolated session.
// Never drive an existing desktop, regular browser context or external URL.
import assert from 'node:assert/strict'
import {mkdtempSync,rmSync,readFileSync,writeFileSync} from 'node:fs'
import {join} from 'node:path'
import {tmpdir} from 'node:os'
import {run,demo} from '../vision/run.mjs'
import {replay} from '../vision/replay.mjs'
import {testReserve} from './vision-reserve.mjs'
import {browser} from '../vision/driver/browser.mjs'
import {host,trainerDefault} from '../vision/server.mjs'
import {Reader,calibrate} from '../vision/perception/reader.mjs'
import {setTimeout as sleep} from 'node:timers/promises'

const out=mkdtempSync(join(tmpdir(),'holdem-lab-'))
const base={out,profile:'research',fixtures:demo,split:'fixture',mode:'flop_only'}
const fixture=(extra={})=>run({...base,...extra})
const verify=r=>{
  assert.equal(r.error,undefined,r.error)
  assert.equal(r.unknown,false)
  assert.equal(r.oracleStopped,false)
  assert.equal(r.summary.mismatches,0)
  assert.equal(r.summary.duplicates,0)
}
function paired(r){
  verify(r)
  assert.equal(r.complete,true)
  assert.equal(r.summary.coverage,1)
  assert.equal(r.summary.verified,r.confirmed)
  assert.equal(r.comparison?.frozenVerified,true,r.referenceError||r.comparison?.reason)
  assert.equal(r.comparison.firstDivergence,null)
  assert.equal(r.comparison.heroNetDelta,0)
  assert.equal(r.comparison.feeDelta,0)
}
async function checkDriver(){
  await assert.rejects(browser('https://example.invalid/',{}),/invalid training window/)
  const server=await host({mode:'every_hand',hero:2,ante:6})
  let surface
  try{
    surface=await browser(server.url,{trainerDir:trainerDefault,allowInput:true})
    await server.start()
    await server.waitForPaint()
    const reader=new Reader(calibrate(surface.palette),{mode:'every_hand',hero:2,ante:6})
    const frame=reader.read(await surface.shot()).frame
    assert.equal(frame.actor,2)
    assert.equal(frame.pot,63)
    const command={role:'call',op:'click',x:540,y:779,hand:1,turn:1,amount:6}
    await assert.rejects(surface.perform({...command,x:1230}),/invalid target/)
    await assert.rejects(surface.perform(command),/fresh input/)
    await surface.shot()
    await sleep(161)
    await assert.rejects(surface.perform(command),/fresh input/)
    await surface.shot()
    await surface.perform(command)
    await assert.rejects(surface.perform(command),/fresh input/)
    await server.waitForPaint(2)
    assert.deepEqual(server.truth().actions,[[2,'c']])
    assert.equal((await fetch(server.url.split('/training/')[0]+'/')).status,403)
  }finally{server.close();await surface?.close()}
}
try{
  const {dir,report:r,hands:[h]}=await fixture({access:'auto',record:true,paired:true})
  paired(r)
  assert.ok(r.engine_sha256&&r.frameHashes.length===r.frames)
  assert.equal(h.intents[0].action,'r87')
  assert.equal(h.events[7].pot,54)
  assert.equal(h.events[7].call,15)
  assert.equal(h.events[8].pot,138)
  assert.equal(h.events[8].call,81)
  assert.ok(r.steps.confirmRaise&&r.steps.check)
  await testReserve(dir)
  const replayed=await replay(dir,{overlay:join(dir,'verified.svg')})
  assert.ok(replayed.ok,JSON.stringify(replayed.failure))
  assert.ok(replayed.timingVerified&&replayed.numberedReceipts)
  const file=join(dir,'report.json'),body=JSON.parse(readFileSync(file,'utf8'))
  const input=body.frameTimes.find(t=>t.sendMs!==undefined)
  input.sendMs=input.readyMs+151
  input.doneMs=input.sendMs
  writeFileSync(file,JSON.stringify(body))
  assert.equal((await replay(dir)).ok,false)

  const {report:preview}=await fixture({theme:'four',scale:2})
  verify(preview)
  assert.equal(preview.lastProposal.action,'r87')
  assert.equal(preview.stopped,'preview')
  assert.equal(preview.attempts,0)
  assert.equal(preview.summary.opportunities,1)
  const {report:step}=await fixture({access:'step',confirm:p=>p.confirm.amount===87&&p.confirm.call===15})
  verify(step)
  assert.equal(step.stopped,'step')
  assert.equal(step.attempts,1)
  assert.equal(step.confirmed,1)
  const {report:skip}=await fixture({access:'step',confirm:()=>false})
  assert.equal(skip.stopped,'declined')
  assert.equal(skip.attempts,0)
  const {report:blocked}=await fixture({access:'auto',maxChips:86})
  assert.match(blocked.error,/limit/)
  assert.equal(blocked.summary.coverage,0)
  assert.equal(blocked.attempts,0)
  await checkDriver()
  console.log('vision browser: r87, paired, replay, late input, four suits, 2x, read-only, step, risk limit and one-use grants passed')
}finally{rmSync(out,{recursive:true,force:true})}
