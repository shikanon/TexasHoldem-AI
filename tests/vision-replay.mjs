// Generate our own tiny calibration images and four-frame step recording.
// No installed Trainer, browser, server, data bundle, font or network needed.
import assert from 'node:assert/strict'
import {createHash} from 'node:crypto'
import {mkdtempSync,readFileSync,writeFileSync,rmSync,statSync} from 'node:fs'
import {tmpdir} from 'node:os'
import {join} from 'node:path'
import {crc32,deflateSync} from 'node:zlib'
import {Journal} from '../vision/journal.mjs'
import {Tracker} from '../vision/tracker.mjs'
import {replay} from '../vision/replay.mjs'
import {glyphs,deck,symbolX,symbolY,cardX,cardY} from '../vision/ui/type.mjs'
import {chairs,calibrate,Reader} from '../vision/perception/reader.mjs'
import {defaultBinary} from '../tools/wepoker9_worker.mjs'

const dir=mkdtempSync(join(tmpdir(),'vision-replay-'))
const sha=b=>createHash('sha256').update(b).digest('hex')
const save=(path,b)=>writeFileSync(join(dir,path),b)
const u32=n=>{const b=Buffer.alloc(4);b.writeUInt32BE(n);return b}
function chunk(tag,data) {
  const body=Buffer.concat([Buffer.from(tag),data])
  return Buffer.concat([u32(data.length),body,u32(crc32(body))])
}
function page(w=1440,h=900) {
  const data=Buffer.alloc(h*(1+3*w))
  const dot=(x,y,rgb)=>data.writeUIntBE(rgb,y*(1+3*w)+1+3*x,3)
  function rect(x,y,width,height,rgb) {
    for(let j=0;j<height;j++)for(let i=0;i<width;i++)dot(x+i,y+j,rgb)
  }
  function glyph(t,x,y) {
    const bits=createHash('sha256').update(t).digest()
    for(let k=0;k<8;k++)for(let j=0;j<9;j++)
      if(!j||bits[k]&(1<<(j-1)))dot(x+k,y+j,0xffffff)
  }
  function card(c,x,y) {
    const i=deck.indexOf(c)
    rect(x,y,46,64,0xfafafa)
    rect(x+7,y+2,2,60,0)
    for(let bit=0;bit<6;bit++)if(i&(1<<bit))rect(x+12+4*bit,y+2,3,60,0)
  }
  const text=(t,x,y)=>[...t].forEach((c,i)=>glyph(c,x+11*i,y))
  const png=()=>Buffer.concat([Buffer.from('89504e470d0a1a0a','hex'),
    chunk('IHDR',Buffer.concat([u32(w),u32(h),Buffer.from([8,2,0,0,0])])),
    chunk('IDAT',deflateSync(data,{level:1})),chunk('IEND',Buffer.alloc(0))])
  return {rect,dot,card,glyph,text,png}
}
function palette() {
  const p=page()
  glyphs.forEach((g,i)=>p.glyph(g,symbolX(i),symbolY(i)))
  deck.forEach((c,i)=>p.card(c,cardX(i),cardY(i)))
  return p.png()
}
function shot(actor,seconds=30,mask) {
  const p=page(),hero=3
  p.text('翻牌后抽主座4',360,17)
  p.text('第1手·前注3',54,112)
  p.dot(920,74,0x152728)
  p.dot(540,59,0x26343c)
  p.text('翻前·底池36',320,357)
  if(actor>hero||actor===0) {
    p.text('翻前·训练席弃牌',680,17)
    if(mask!=='legacy')p.text(mask==='ordinal'?'2':'1',608,17)
  }
  for(const [slot,[x,y]] of chairs.entries()) {
    const i=(slot+hero)%9
    if(i===actor)p.dot(x+45,y-29,0x68f9bd)
    if(i===8)p.dot(x-80,y-34,0xffca72)
    else p.text(['SB','BB','UTG','UTG+1','MP','LJ','HJ','CO'][i],x-82,y-34)
    p.text(i===0?'594':i===1?'591':'597',x-70,y-5)
    p.text(i===0?'小盲3':i===1?'大盲6':i<actor||actor===0?'弃牌':'',x-80,y+30)
  }
  p.card('7s',491,520)
  p.card('2h',543,520)
  if(actor===hero) {
    p.text('轮到你·'+seconds+'秒',340,714)
    p.text('跟注6',431,766)
    p.text('弃牌',200,766)
    p.text('加注',690,766)
    p.dot(200,779,0x2b3d4c)
    p.dot(440,779,0x096451)
    p.dot(680,779,0x805316)
  }
  if(mask==='hole')p.rect(490,520,100,65,0)
  if(mask==='price')p.rect(431,766,218,11,0)
  if(mask==='drop')p.rect(680,17,400,26,0)
  if(mask==='shift')p.rect(1370,850,24,24,0xffffff)
  return p.png()
}
function settled(leak=0) {
  const p=page()
  p.text('翻牌后抽主座4',360,17)
  p.text('第1手·前注3',54,112)
  p.dot(920,74,0x152728)
  p.dot(540,59,0x26343c)
  p.text('本手结束·底池33',320,357)
  p.text('翻前·训练席弃牌',680,17)
  p.text('1',608,17)
  for(const [slot,[x,y]] of chairs.entries()) {
    const i=(slot+3)%9
    p.text(String(i===0?594+leak:i===1?627-leak:597),x-70,y-5)
  }
  return p.png()
}

const cal=palette(),pictures=[shot(2),shot(3),shot(3,29),shot(4)]
const report={version:1,id:'offline-test',hero:3,ante:3,mode:'flop_only',depthBB:100,
  policy:{seed:29,iterations:169,budget_ms:1900,continuation:'blueprint'},profile:'blueprint',
  access:'step',allowAllIn:false,maxChips:600,requested:1,complete:false,frames:4,attempts:1,
  confirmed:1,steps:{fold:1},palette:sha(cal),diagnostics:true,incompleteHands:1,unknown:false,
  frameHashes:pictures.map(sha),engine_sha256:sha(readFileSync(defaultBinary)),stopped:'step',ackSeq:true,
  lastProposal:{action:'f',hand:1,turn:1,method:'wpk9_blueprint_v4',source:'engine'}}
const writeReport=(changes={})=>save('report.json',JSON.stringify({...report,...changes}))
const writePics=(frames=pictures)=>frames.forEach((b,i)=>save(String(i+1).padStart(6,'0')+'.png',b))
async function refused(expected,frame) {
  const r=await replay(dir)
  assert.equal(r.ok,false)
  assert.equal(r.failure.code,expected,JSON.stringify(r.failure))
  assert.equal(r.failure.frame,frame)
}
try {
  save('palette.png',cal)
  writePics()
  writeReport()
  const room='trainer-'+report.id
  const reader=new Reader(calibrate(cal),report)
  const t=new Tracker({...report,session_id:report.id,room})
  const j=new Journal(join(dir,'journal.sqlite'),{room,run:report.id})
  try {
    await t.observe(reader.read(pictures[0]).frame)
    const s=await t.observe(reader.read(pictures[1]).frame)
    j.note({hand:1,kind:'decision',detail:{turn:1,source:'engine'}})
    const id=j.reserve({hand:1,turn:1,seat:3,hash:s.hash,action:'f',amount:0})
    j.confirm(id,{evidence:'visible_action',ms:89})
  } finally {j.close();t.close()}
  const journalHash=sha(readFileSync(join(dir,'journal.sqlite')))
  const overlay=join(dir,'check.svg')
  const result=await replay(dir,{overlay,frame:3})
  assert.ok(result.ok,JSON.stringify(result.failure))
  assert.equal(result.policyMatches,1)
  assert.equal(result.confirmed,1)
  assert.equal(result.numberedReceipts,true)
  assert.equal(result.observedActions,2)
  assert.equal(result.overlayFrame,3)
  assert.equal(statSync(overlay).mode&0o777,0o600)
  assert.match(readFileSync(overlay,'utf8'),/<title>passive<\/title>/)
  await assert.rejects(replay(dir,{overlay}),e=>e.code==='EEXIST')

  const broken=Buffer.from(pictures[0])
  broken[broken.length-9]^=0x40
  writePics([broken])
  await refused('recognition',1)
  writePics([page(720,450).png()])
  await refused('recognition',1)
  writePics([shot(2,30,'hole')])
  const wrong=await replay(dir,{overlay:join(dir,'error.svg')})
  assert.deepEqual(wrong.failure,{frame:1,field:'hole',code:'recognition'})
  assert.match(readFileSync(wrong.overlay,'utf8'),/recognition \/ hole/)
  writePics([pictures[0],shot(3,30,'price')])
  await refused('recognition',2)
  writePics([shot(2,30,'shift')])
  await refused('frame_hash',1)
  writePics([pictures[1],pictures[0]])
  await refused('frame_hash',1)
  writeReport({frameHashes:undefined})
  await refused('history',1)
  writePics([pictures[0],pictures[0]])
  await refused('missing_or_repeated_turn',2)
  writePics([pictures[0],pictures[1],pictures[2],shot(4,30,'drop')])
  await refused('ack',4)
  writePics([pictures[0],pictures[1],pictures[2],shot(4,30,'ordinal')])
  await refused('wrong_action_number',4)
  writePics([pictures[0],pictures[1],pictures[2],shot(4,30,'legacy')])
  await refused('missing_action_number',4)
  writeReport({frameHashes:undefined,engine_sha256:undefined,ackSeq:undefined})
  const legacy=await replay(dir)
  assert.equal(legacy.ok,true)
  assert.equal(legacy.numberedReceipts,false)
  writePics()
  writeReport({engine_sha256:'0'.repeat(64)})
  await refused('binary_hash',0)
  writeReport({lastProposal:{...report.lastProposal,action:'r87'}})
  await refused('proposal_mismatch',4)
  writeReport({steps:{fold:2}})
  await refused('wrong_step_totals',4)
  // First all other seats fold to the blinds. The final SB fold causes
  // both a 3-chip refund and a 33-chip award to the big blind.
  const full=[...pictures,...[5,6,7,8,0].map(n=>shot(n)),settled()]
  writePics(full)
  const final={frames:full.length,complete:true,incompleteHands:0,access:'auto',stopped:undefined}
  writeReport({...final,frameHashes:full.map(sha)})
  const closed=await replay(dir)
  assert.ok(closed.ok,JSON.stringify(closed.failure))
  assert.equal(closed.hands,1)
  assert.equal(closed.inferredOpponentClosers,1)
  full[full.length-1]=settled(1)
  writePics(full)
  writeReport({...final,frameHashes:full.map(sha)})
  await refused('settlement_mismatch',full.length)
  assert.equal(sha(readFileSync(join(dir,'journal.sqlite'))),journalHash)
  console.log('vision replay: synthetic PNGs, journal, policy, overlay, corruption, scale, occlusion and order passed')
  if(process.argv[2]){
    const recorded=await replay(process.argv[2],{overlay:join(dir,'real.svg')})
    assert.ok(recorded.ok,JSON.stringify(recorded.failure))
    console.log('recorded replay:',recorded.decoded,'frames,',recorded.policyMatches,'matched decisions')
  }
} finally {rmSync(dir,{recursive:true,force:true})}
