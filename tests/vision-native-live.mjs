// Opt-in, single private Trainer window at a time. Never part of CI, the
// default build, or vision-mac-offline. Decks are directed regression cases.
import assert from 'node:assert/strict'
import {readFileSync} from 'node:fs'
import {join} from 'node:path'
import {DatabaseSync} from 'node:sqlite'
import {run,demo,distribution} from '../vision/run.mjs'
import {replay} from '../vision/replay.mjs'
import {fileHash} from '../vision/server.mjs'
import {calibrate,Reader} from '../vision/perception/reader.mjs'

const example={profile:'research',fixtures:demo,hands:1,seed:17}
const plans={
  read:{...example,access:'preview'},
  step:{...example,access:'step',expectedStep:'r87'},
  demo:{...example},
  mix:{hands:5,seed:32},
  fixed:{hands:22,seed:59,hero:5,ante:6,mode:'fixed100'},
  nit:{hands:100,seed:84,hero:2,ante:6,mode:'every_hand',lineup:'nit'}
}
const verifyStep=p=>p.hand===1&&p.action==='r87'&&p.confirm.role==='openRaise'&&
  p.confirm.amount===87&&p.confirm.hole==='AsAh'&&p.confirm.call===15&&p.confirm.pot===54&&!p.allIn

async function audit(stage,dir){
  const {access='auto',hands,seed,profile='blueprint',lineup='mix',ante=3,hero=0,mode='flop_only'}=plans[stage]
  const read=k=>readFileSync(join(dir,k))
  const r=JSON.parse(read('report.json')),s=r.summary
  const progress=JSON.parse(read('progress.json'))
  for(const [key,value] of Object.entries({access,requested:hands,seed,profile,lineup,ante,hero,mode,
    driver:'macos',allowAllIn:false,maxChips:600,scale:1,theme:'classic',unknown:false,split:'fixture'}))
    assert.equal(r[key],value,key)
  assert(!r.error&&!r.referenceError&&!r.oracleStopped&&!progress.windowUnknown)
  assert.equal(r.confirmed,r.attempts)
  assert.equal(progress.confirmed,r.confirmed)
  assert.equal(progress.hands,s.hands)
  assert.equal(progress.id,r.id)
  assert.equal(r.receipts,s.hands)
  assert.equal(s.accuracy,1)
  assert(Object.keys(s.fieldAccuracy).length===15&&Object.values(s.fieldAccuracy).every(x=>x===1))
  for(const field of ['timeouts','duplicates','wrongAmount','wrongAction','wrongTurn','mismatches',
    'invalidReceipts','missingIntents','unverifiedFrames','handsWithErrors'])assert.equal(s[field],0,field)
  const db=new DatabaseSync(join(dir,'journal.sqlite'),{readOnly:true})
  let events
  try{
    assert.equal(db.prepare('PRAGMA quick_check').get().quick_check,'ok')
    events=db.prepare('SELECT hand,turn,seat,action,amount,status,evidence,ms FROM intents ORDER BY hand,turn').all()
  }finally{db.close()}
  assert.equal(events.length,r.confirmed)
  const keys=new Set(),actions={}
  for(const e of events){
    const k=e.hand+'/'+e.turn
    assert(!keys.has(k)&&e.seat===hero&&e.hand>=1&&e.hand<=hands&&e.turn>=0)
    keys.add(k)
    assert(e.status==='confirmed'&&e.evidence==='visible_action'&&e.ms>=0&&e.ms<10000)
    assert(e.amount>=0&&e.amount<=600)
    assert(e.action==='r'+e.amount?e.amount>0:e.action==='c'?e.amount>0:
      (e.action==='x'||e.action==='f')&&e.amount===0)
    actions[e.action[0]]=(actions[e.action[0]]??0)+1
  }
  for(const [k,v] of Object.entries({fold:'f',call:'c',check:'x',openRaise:'r',focusAmount:'r',fill:'r',confirmRaise:'r'}))
    assert.equal(r.steps[k]??0,actions[v]??0)
  let recording
  if(r.diagnostics){
    recording=await replay(dir)
    assert(recording.ok&&recording.frameHashesPresent&&recording.binaryHashPresent)
    assert.equal(recording.confirmed,r.confirmed)
    assert.equal(recording.decoded,r.frames)
  }
  if(access!=='auto'){
    assert(recording&&r.stopped===access&&s.hands===0&&!r.complete)
    assert.equal(r.lastProposal.action,'r87')
    assert.equal(r.confirmed,Number(access==='step'))
    const reader=new Reader(calibrate(read('palette.png')),r)
    const frame=n=>reader.read(read(String(n).padStart(6,'0')+'.png'))
    const first=frame(8).frame
    assert.equal(first.hole,'AsAh')
    assert.equal(first.pot,54)
    assert.equal(first.call,15)
    if(access==='step'){
      const end=frame(13)
      assert.equal(events[0].action,'r87')
      assert.equal(frame(12).controls.amount,87)
      assert.equal(end.ackSeq,1)
      assert.equal(end.frame.pot,138)
      assert.equal(first.stacks[0]-end.frame.stacks[0],84)
    }
  }else{
    assert(r.complete&&r.confirmed>0&&s.ledgerComplete&&s.coverage===1&&s.handAccuracy===1)
    assert.equal(r.confirmed,s.verified)
    assert.equal(r.confirmed,s.opportunities)
    assert.equal(s.hands,hands)
    assert.deepEqual(actions,s.byAction)
    assert.equal(r.submissionMs.length,r.confirmed)
    assert(s.latencyMs.p95<3000&&s.latencyMs.max<10000)
    const c=r.comparison
    assert(c.paired&&c.frozenVerified&&!c.firstDivergence)
    assert.equal(c.comparedDecisions,r.confirmed)
    assert.equal(c.matchedActions,s.frames)
    assert.equal(c.heroNetDelta,0)
    assert.equal(c.feeDelta,0)
    assert.equal(r.direct.fee,s.fee)
    assert.equal(r.direct.heroNet,s.heroNet)
    assert.equal(r.observedTypes.allInRaise+r.observedTypes.allInCall,0)
  }
  return {stage,access,seed,profile,lineup,ante,hero,mode,windowTest:!!r.windowTest,requested:hands,
    hands:s.hands,frames:r.frames,discardedCaptures:r.discardedCaptures??0,checkedStates:s.frames,
    actions,confirmed:events.length,perStreet:r.perStreet,special:r.observedTypes,steps:r.steps,
    maxAmount:events.length?Math.max(...events.map(e=>e.amount)):null,fields:s.fieldAccuracy,
    bySource:s.bySource,dispatchMs:distribution(r.submissionMs),receiptMs:distribution(events.map(e=>e.ms)),
    captureMs:r.timing.capture,memory:r.memory,comparison:r.comparison,engine:r.engine_sha256,trainer:r.trainer,
    elapsedMs:Math.ceil(r.elapsedMs),replay:recording,reportSha256:fileHash(join(dir,'report.json')),
    journalSha256:fileHash(join(dir,'journal.sqlite'))}
}

const [mode,stage,path,...extra]=process.argv.slice(2)
assert(Object.hasOwn(plans,stage)&&!extra.length,'expected read, step, demo, mix, fixed or nit')
if(mode==='--audit'&&path){
  console.log(JSON.stringify(await audit(stage,path),null,2))
}else{
  assert(mode==='--live-local-trainer'&&!path&&process.platform==='darwin','explicit local test required')
  const cfg=plans[stage],access=cfg.access??'auto'
  const controller=new AbortController()
  for(const signal of ['SIGINT','SIGTERM'])process.once(signal,()=>controller.abort())
  const {dir,report:r}=await run({...cfg,access,driver:'macos',windowTest:access!=='preview',split:'fixture',
    maxChips:600,record:cfg.hands<=10,paired:access==='auto',confirm:verifyStep,signal:controller.signal,
    out:'build/vision/native-live/'+stage,
    onProgress:({n,frames,replies})=>{if(n%5===0)console.error({n,frames,replies})}})
  console.error({dir,error:r.error,unknown:r.unknown,confirmed:r.confirmed})
  console.log(JSON.stringify(await audit(stage,dir),null,2))
}
