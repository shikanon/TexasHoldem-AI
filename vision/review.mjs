// Export a verified single synthetic Trainer hand as a private offline viewer.
// Never embed a report, journal, file path, raw policy result or hidden cards.
import {readFileSync,writeFileSync,lstatSync,readdirSync,openSync,closeSync,linkSync,unlinkSync} from 'node:fs'
import {dirname,join,resolve} from 'node:path'
import {createHash,randomUUID} from 'node:crypto'
import {crc32,deflateSync} from 'node:zlib'
import {replay} from './replay.mjs'
import {decode} from './perception/png.mjs'

const hash=(b,fmt='hex')=>createHash('sha256').update(b).digest(fmt)
const mb=1024*1024
class Invalid extends Error {}
const check=(yes,msg)=>{if(!yes)throw new Invalid(msg)}
function privateEntry(path,isDir=false,max=16*mb) {
  const st=lstatSync(path)
  check(st.uid===process.getuid()&&!(st.mode&0o077)&&
    (isDir?st.isDirectory():st.isFile()&&st.nlink===1&&st.size>0&&st.size<=max),
    '仅接受当前用户的私有本地录制目录和常规文件')
  return st.size
}
function validate(dir,r) {
  const {summary:s,comparison:c}=r
  check(r.version===1&&r.requested===1&&r.diagnostics===true&&r.complete===true&&
    r.incompleteHands===0&&r.unknown===false&&!r.error&&!r.referenceError&&!r.oracleStopped&&
    !r.stopped&&typeof r.id==='string'&&/^[a-f0-9-]{36}$/.test(r.id)&&
    ['browser','macos'].includes(r.driver)&&['step','auto'].includes(r.access)&&
    Number.isInteger(r.frames)&&r.frames>=2&&r.frames<=600,'要求已完成且无异常的单手合成录制')
  check(s?.arm==='vision'&&s.hero===r.hero&&s.hands===1&&s.ledgerComplete===true&&
    s.pending===0&&!s.firstDivergence&&s.accuracy===1&&s.verified===r.confirmed&&
    s.decisions===r.confirmed&&s.submitted===r.confirmed&&r.attempts===r.confirmed&&
    (r.receipts===undefined||r.receipts===1)&&
    ['mismatches','invalidReceipts','unverifiedFrames','wrongAmount','wrongAction','wrongTurn',
      'timeouts','missingIntents','duplicates','handsWithErrors'].every(k=>s[k]===0)&&
    (!c||c.paired===true&&c.frozenVerified===true&&!c.firstDivergence&&!c.firstReferenceError&&
      !c.firstCandidateError&&c.heroNetDelta===0&&c.feeDelta===0),'评分或回执存在异常')
  check(Array.isArray(r.frameHashes)&&r.frameHashes.length===r.frames&&
    r.frameHashes.every(v=>typeof v==='string'&&/^[0-9a-f]{64}$/.test(v))&&
    typeof r.engine_sha256==='string'&&/^[0-9a-f]{64}$/.test(r.engine_sha256),
    '录制缺少帧或引擎的完整摘要')
  check(r.libraryHashes===undefined||Array.isArray(r.libraryHashes)&&!r.libraryHashes.length,
    '单文件回放暂不接受依赖外部策略库的录制')
  const files=new Set(readdirSync(dir))
  check(!['fault.png','next.json','journal.sqlite-wal','journal.sqlite-journal'].some(k=>files.has(k)),
    '录制包含故障帧或未完成的写入')
  if(files.has('progress.json')){
    privateEntry(join(dir,'progress.json'),false,16384)
    const p=JSON.parse(readFileSync(join(dir,'progress.json')))
    check(p.id===r.id&&p.state==='complete'&&p.hands===1&&p.frames===r.frames&&
      p.windowUnknown===false&&p.confirmed===r.confirmed,'录制进度未完成')
  }
  privateEntry(join(dir,'journal.sqlite'),false,8*mb)
  privateEntry(join(dir,'palette.png'))
  let total=0
  for(let i=1;i<=r.frames;i++)total+=privateEntry(join(dir,frameName(i)))
  check(total<=128*mb,'截图总量超过单文件回放上限')
}
const frameName=n=>String(n).padStart(6,'0')+'.png'
function u32(n){const b=Buffer.alloc(4);b.writeUInt32BE(n);return b}
function chunk(name,data){
  const body=Buffer.concat([Buffer.from(name),data])
  return Buffer.concat([u32(data.length),body,u32(crc32(body))])
}
// Re-encode the verified raster. This removes arbitrary PNG metadata, text,
// EXIF, profiles, animation frames and any unconsumed compressed bytes.
function raster(bytes){
  const {w,h,pitch,n,data}=decode(bytes)
  for(let i=0;i<h;i++){
    const base=i*pitch
    data[base]=1
    for(let p=base+pitch-1;p>base+n;p--)data[p]-=data[p-n]
  }
  return Buffer.concat([Buffer.from('89504e470d0a1a0a','hex'),
    chunk('IHDR',Buffer.concat([u32(w),u32(h),Buffer.from([8,n===4?6:2,0,0,0])])),
    chunk('IDAT',deflateSync(data,{level:3})),chunk('IEND',Buffer.alloc(0))])
}

export async function review(dir,output){
  dir=resolve(dir);output=resolve(output)
  check(output.endsWith('.html'),'输出必须为新 HTML 文件')
  privateEntry(dir,true)
  const path=join(dir,'report.json')
  privateEntry(path,false,2*mb)
  const raw=readFileSync(path),r=JSON.parse(raw)
  validate(dir,r)
  const frames=[]
  const result=await replay(dir,{trace:row=>frames.push(row)})
  check(result.ok&&result.hands===1&&result.frameHashesPresent&&result.binaryHashPresent&&
    result.engine_sha256===r.engine_sha256&&result.decoded===r.frames&&frames.length===r.frames&&
    result.decisions===r.confirmed&&result.policyMatches===r.confirmed&&
    (!r.confirmed||result.numberedReceipts===true)&&frames.at(-1)?.phase==='settlement'&&
    frames.at(-1).fee===r.summary.fee&&raw.equals(readFileSync(path)),
    '离线重放未通过，无法生成回放')
  const model={frames,hero:r.hero,ante:r.ante,mode:r.mode,driver:r.driver,decisions:result.decisions,
    timingVerified:result.timingVerified,policy:r.policy.continuation}
  const html=readFileSync(new URL('./review.html',import.meta.url),'utf8')
  const script=html.match(/<script>([\s\S]*?)<\/script>/)[1]
  const css=html.match(/<style>([\s\S]*?)<\/style>/)[1]
  const [head,tail]=html.replace('SCRIPT_SHA',hash(script,'base64')).replace('CSS_SHA',hash(css,'base64'))
    .replace('__MODEL__',()=>JSON.stringify(model).replaceAll('<','\\u003c')).split('<!--SHOTS-->')
  const tmp=join(dirname(output),'.'+randomUUID()+'.tmp')
  let file
  try {
    file=openSync(tmp,'wx',0o600)
    writeFileSync(file,head)
    for(const {n} of frames){
      const source=join(dir,frameName(n))
      privateEntry(source)
      const bytes=readFileSync(source)
      check(hash(bytes)===r.frameHashes[n-1],'录制帧已改变')
      writeFileSync(file,'<template id="shot-'+n+'">'+raster(bytes).toString('base64')+'</template>\n')
    }
    writeFileSync(file,tail)
    closeSync(file);file=undefined
    // Link on the same filesystem to publish atomically, without overwrite.
    linkSync(tmp,output)
  } finally {
    if(file!==undefined)closeSync(file)
    try {unlinkSync(tmp)}catch{}
  }
  return {frames:frames.length,decisions:result.decisions,timingVerified:result.timingVerified,
    bytes:lstatSync(output).size}
}

if(import.meta.main){
  try {
    check(process.argv.length===4,'用法为 node vision/review.mjs <录制目录> <新文件.html>')
    console.log(JSON.stringify(await review(process.argv[2],process.argv[3])))
  } catch(e) {
    console.error(e instanceof Invalid?e.message:e.code==='EEXIST'?'输出已存在，保留原文件':'无法读取录制或写入新文件')
    process.exitCode=1
  }
}
