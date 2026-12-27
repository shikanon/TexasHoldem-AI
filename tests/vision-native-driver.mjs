// The native binary is never run here. Use an in-process pipe double and
// offscreen calibration PNG (no desktop, input or authorization checks).
import assert from 'node:assert/strict'
import childProcess from 'node:child_process'
import {EventEmitter} from 'node:events'
import {PassThrough} from 'node:stream'
import {crc32,deflateSync} from 'node:zlib'
import {readFileSync} from 'node:fs'
import {native,matchExpectedStep,validExpectedStep} from '../vision/driver/native.mjs'
import {deck,cardX,cardY} from '../vision/ui/type.mjs'
import {freshInputFrame,run} from '../vision/run.mjs'

// Only slow, unseen captures may be discarded. A capture exception, halt or
// exhausted time budget always stops. Never ask the driver to retry input.
{
  let clock=0,reads=0
  const report={}
  const capture=async durations=>freshInputFrame({
    shot:async()=>{reads++;clock+=durations.shift();return reads}
  },()=>{},report,()=>clock)
  assert.equal(await capture([181,110]),2)
  assert.equal(report.discardedCaptures,1)
  await assert.rejects(capture([111,180,140,5]),/no fresh/)
  assert.equal(reads,5)
  await assert.rejects(freshInputFrame({shot(){throw Error('lost focus')}},()=>{},report),/lost focus/)
  await assert.rejects(freshInputFrame({shot(){reads++}},()=>{throw Error('halt')},report),/halt/)
  assert.equal(reads,5)
  await assert.rejects(run({windowTest:true}),/invalid window test/)
  await assert.rejects(run({driver:'macos',windowTest:true,picker:true,split:'fixture'}),/invalid window test/)
  await assert.rejects(run({driver:'macos',expectedStep:'x'}),/for a macOS step/)
  await assert.rejects(run({driver:'macos',access:'step',confirm:()=>true}),/for a macOS step/)
}

function paletteSample() {
  const be = n => {const b = Buffer.alloc(4); b.writeUInt32BE(n); return b}
  const chunk = (name,body) => {
    const parts = Buffer.concat([Buffer.from(name),body])
    return Buffer.concat([be(body.length),parts,be(crc32(parts))])
  }
  const pitch = 1440*3+1
  const bytes = Buffer.alloc(pitch*900,255)
  for (let y=0;y<900;y++) bytes[pitch*y] = 0
  deck.forEach((_,i)=>{
    const offset = pitch*(cardY(i)+4)+3*(cardX(i)+7)+2
    bytes[offset+3*(i%13)] = 0
    bytes[offset+30*pitch+3*Math.floor(i/13)] = 0
  })
  return Buffer.concat([
    Buffer.from('89504e470d0a1a0a','hex'),
    chunk('IHDR',Buffer.concat([be(1440),be(900),Buffer.from([8,2,0,0,0])])),
    chunk('IDAT',deflateSync(bytes)),chunk('IEND',Buffer.alloc(0))
  ])
}
const png = process.argv[2] ? readFileSync(process.argv[2]) : paletteSample()
const card = png.toString('base64')
const room = 'http://127.0.0.1:4183/training/0123456789abcdef0123456789abcdef/#/friends'
const hosts = []
let fault = ''
function fake(path,args,opts) {
  assert.match(path,/\/build\/vision\/holdem-mac(-window-test)?$/)
  assert.equal(args[0],path.endsWith('-window-test')?'local-window-regression':'host')
  assert.ok(!args.join().includes('01234567'))
  assert.deepEqual(opts.stdio,['pipe','pipe','ignore'])
  assert.ok(hosts.every(h=>h.closed))
  const proc = new EventEmitter()
  proc.stdin = new PassThrough()
  proc.stdout = new PassThrough()
  const host = {args,messages:[],closed:false}
  hosts.push(host)
  proc.kill = () => {
    if (!host.closed) {
      host.closed = true
      queueMicrotask(()=>proc.emit('close'))
    }
  }
  const respond = r => {
    const line = JSON.stringify(r)+'\n'
    proc.stdout.write(line.slice(0,6))
    proc.stdout.write(line.slice(6))
  }
  let frame = 0
  proc.stdin.setEncoding('utf8')
  proc.stdin.on('data',data=>{
    const line=data.trim()
    if (!host.url) {host.url=line;return}
    const req=JSON.parse(line), id=req.id
    host.messages.push(req)
    assert.equal(id,host.messages.length)
    if (fault === 'permission') return respond({ok:false,error:'capture_permission'})
    if (req.op === 'stop') {respond({id,ok:true});proc.kill();return}
    if (id===1) return respond({id,ok:false,error:'not_ready'})
    if (req.op === 'frame') {
      if (fault==='id') return respond({id:99,ok:true})
      if (fault==='bad') return proc.stdout.write('broken\n')
      if (fault==='pending' && host.url===room && frame) return
      return respond({id,ok:true,png:card,width:1440,height:900,frame:++frame})
    }
    if (fault==='disconnect') return proc.kill()
    if (fault==='expired') return respond({id,ok:false,error:'stale_frame'})
    respond({id,ok:true})
  })
  return proc
}

const original = childProcess.spawn
childProcess.spawn = fake
try {
  for (const url of [room+'?',room+'\n',room.replace('4183','1023'),room.replace('4183','65536'),
                      room.replace('127.0.0.1','example.org'),room.replace('#/friends','#calibration')]) {
    await assert.rejects(native(url),/untrusted_url/)
  }
  await assert.rejects(native(room,{allowInput:'false'}),/invalid_options/)
  for(const token of ['','r','c','r00','f1','r-2','c01','c601','r999','x\n',2,null]){
    assert.equal(validExpectedStep(token),false)
    await assert.rejects(native(room,{allowInput:true,expectedStep:token}),/invalid_step/)
  }
  assert.equal(validExpectedStep('r87',86),false)
  await assert.rejects(native(room,{expectedStep:'x'}),/invalid_step/)
  await assert.rejects(native(room,{allowInput:true,windowTest:true,picker:true}),/invalid_options/)
  for(const [token,action,role,amount] of [['f','f','fold',0],['x','x','check',0],['c15','c','call',15],['r87','r87','openRaise',87]]){
    const p={hand:1,action,allIn:false,confirm:{role,amount,call:amount}}
    assert.ok(matchExpectedStep(token,p))
    for(const edit of [{hand:2},{action:'r10'},{allIn:true},{confirm:{...p.confirm,amount:3}}]){
      assert.ok(!matchExpectedStep(token,{...p,...edit}))
    }
  }
  assert.equal(hosts.length,0)
  const read = await native(room)
  assert.deepEqual(read.palette,png)
  assert.deepEqual(await read.shot(),png)
  assert.equal(hosts[0].url,room.replace('#/friends','#calibration'))
  assert.equal(hosts[1].url,room)
  assert.deepEqual(hosts[0].args,['host','-'])
  assert.deepEqual(hosts[1].args,['host','-'])
  await assert.rejects(read.perform({op:'click'}),/read_only/)
  await Promise.all([read.close(),read.close()])
  await assert.rejects(read.shot(),/host_closed/)
  const active = await native(room,{picker:true,allowInput:true})
  assert.deepEqual(hosts[2].args,['host','-','--picker'])
  assert.deepEqual(hosts[3].args,['host','-','--picker','--allow-training-input'])
  const click = {op:'click',role:'openRaise',x:784,y:779,hand:1,turn:2,amount:87}
  await assert.rejects(active.perform(click),/fresh_frame_required/)
  for (const extra of [{op:'key'},{role:'history'},{amount:601},{amount:1.2},{hand:101},{allIn:true},
                       {x:785},{op:'fill'},{role:'focusAmount',x:1230,y:573}]) {
    await active.shot()
    await assert.rejects(active.perform({...click,...extra}),/invalid_control/)
  }
  for (const extra of [{},{role:'focusAmount',x:1230,y:573,amount:0},
                        {op:'fill',role:'focusAmount',x:1230,y:573},{role:'confirmRaise',x:723}]) {
    await active.shot()
    await active.perform({...click,...extra})
    await assert.rejects(active.perform(click),/fresh_frame_required/)
  }
  const sent = hosts[3].messages.filter(m=>m.op!=='frame')
  assert.deepEqual(sent.map(m=>[m.op,m.role,m.amount,m.frame]),[
    ['click','openRaise',87,11], ['click','focusAmount',0,12], ['fill',undefined,87,13], ['click','confirmRaise',87,14]
  ])
  await active.close()
  const step=await native(room,{allowInput:true,expectedStep:'r87'})
  assert.deepEqual(hosts.at(-2).args,['host','-'])
  assert.deepEqual(hosts.at(-1).args,['host','-','--allow-training-input','--single-step=r87'])
  await step.close()
  const test=await native(room,{windowTest:true,allowInput:true,expectedStep:'r87'})
  assert.deepEqual(hosts.at(-1).args,['local-window-regression','-','--allow-training-input','--single-step=r87'])
  await test.close()
  for (const [mode,error] of [['id',/invalid_reply/],['bad',/bad_json/],['permission',/capture_permission/]]) {
    fault = mode
    await assert.rejects(native(room),error)
  }
  for (const [mode,error] of [['disconnect',/host_closed/],['expired',/stale_frame/]]) {
    fault = mode
    const driver = await native(room,{allowInput:true})
    await driver.shot()
    await assert.rejects(driver.perform(click),error)
    assert.equal(hosts.at(-1).messages.filter(m=>m.op==='click').length,1)
    await driver.close()
  }
  fault = 'pending'
  const overlap = await native(room)
  await Promise.all([assert.rejects(overlap.shot(),/overlapping_command/),assert.rejects(overlap.shot(),/overlapping_command/)])
  await overlap.close()
  assert.ok(hosts.every(h=>h.closed))
  console.log('Native adapter pipe double OK: read-only calibration, grants, frame binding, no retries, fail closed')
} finally { childProcess.spawn = original }
