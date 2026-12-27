// Serial, pre-registered simulated sessions. Never auto-repeat a failed block.
import {fileURLToPath} from 'node:url'
import {join,resolve} from 'node:path'
import {mkdirSync,writeFileSync,readFileSync,readdirSync,existsSync} from 'node:fs'
import {createHash,randomUUID} from 'node:crypto'
import {isDeepStrictEqual as same} from 'node:util'
import {fork} from 'node:child_process'
import {distribution} from '../run.mjs'
import {trainerHash,trainerDefault,fileHash} from '../server.mjs'
import {defaultBinary} from '../../tools/wepoker9_worker.mjs'
import {aggregate} from './aggregate.mjs'

const modes=['fixed100','every_hand','flop_only']
const check=(ok,reason)=>{if(!ok)throw Error(reason)}
const read=file=>JSON.parse(readFileSync(file,'utf8'))
const write=(file,v)=>writeFileSync(file,JSON.stringify(v,null,2)+'\n',{mode:0o600,flag:'wx'})
const root=fileURLToPath(new URL('../../',import.meta.url))
const version=()=>{
  const sources=[...readdirSync(join(root,'vision'),{recursive:true})
    .filter(k=>/\.(mjs|css|tsx|html)$/.test(k)).map(k=>'vision/'+k),
    ...['insurance','book','population','rating','worker'].map(k=>'tools/wepoker9_'+k+'.mjs')]
  const h=createHash('sha256')
  for(const f of sources.sort())h.update(f).update(fileHash(join(root,f)))
  return {runtime:process.version,trainer:trainerHash(resolve(trainerDefault)),engine:fileHash(defaultBinary),
    replay:fileHash(join(root,'build/wepoker9_replay')),source:h.digest('hex')}
}
export function plan(split) {
  check(['pilot','validation','holdout'].includes(split),'unknown suite')
  const base={driver:'browser',theme:'classic',scale:1,access:'auto',allowAllIn:true,ponder:true,
    paired:true,policySeed:29,profile:'blueprint',lineup:'mix',depthBB:100,split}
  if(split==='pilot')return [{...base,hands:100,mode:'flop_only',hero:0,ante:3,seed:71}]
  if(split==='validation')return Array.from({length:6},(_,i)=>({...base,
    mode:modes[i%3],ante:i<3?6:3,hands:i<4?170:160,hero:[5,3,1,6,7,8][i],seed:36209+103*i}))
  // Sample by session. Each 100-hand table has an independent deal seed. A
  // balanced full rotation of starting seats is run for every six-rule panel.
  return Array.from({length:6*18},(_,i)=>({...base,mode:modes[i%3],ante:i%6<3?6:3,
    hands:100,hero:(Math.floor(i/6)+i%6)%9,seed:1009001+101*i}))
}
export function qualified(b) {
  const s=b?.summary,c=b?.comparison
  return !!(b?.complete&&!b.error&&!b.unknown&&b.attempts===b.confirmed&&b.confirmed===s?.decisions&&
    b.requested===s.hands&&s.verified===s.decisions&&!s.mismatches&&!s.firstDivergence&&s.ledgerComplete&&
    c?.paired&&c.frozenVerified&&!c.firstDivergence&&c.heroTotalDelta===0&&c.feeDelta===0&&
    s.latencyMs.n===s.decisions&&s.latencyMs.max<10000&&s.latencyMs.p95<3000)
}
export function assess(schedule,reports) {
  const blocks=schedule.map((a,j)=>{
    const b=reports[j]
    if(b)check(['driver','theme','scale','access','allowAllIn','ponder','profile','lineup','depthBB',
      'split','mode','ante','hero','seed'].every(k=>a[k]===b[k])&&a.hands===b.requested&&
      a.policySeed===b.policy?.seed,'unexpected report')
    return b??{...a,requested:a.hands,policy:{seed:a.policySeed,iterations:169,budget_ms:1900,continuation:a.profile},
      maxChips:2147483647,complete:false}
  })
  const result=aggregate(blocks)
  const {overall:s}=result
  const profile=schedule[0].split
  const samples=blocks.flatMap(b=>b.submissionMs??[])
  const timing=samples.length===s.submitted?distribution(samples):null
  const independent=profile==='holdout'&&s.verified>=10000&&result.panels.every(p=>p.verified>0)
  const passed=!result.issues.length&&blocks.every(qualified)&&s.coverage>=.99&&
    timing?.p95<3000&&(profile!=='holdout'||independent)
  return {profile,passed,independent,submissionMs:timing,...result}
}
async function single(cfg,signal,i) {
  return new Promise((resolve,reject)=>{
    const child=fork(new URL('./block.mjs',import.meta.url),[],{execArgv:[],stdio:['ignore','ignore','inherit','ipc']})
    let record
    const cancel=()=>child.kill('SIGTERM')
    signal?.addEventListener('abort',cancel,{once:true})
    const timer=setTimeout(cancel,Math.max(300000,cfg.hands*15000))
    child.once('error',reject)
    child.on('message',m=>{
      if(m.report)record=m.report
      else console.log(cfg.split,i,m.n,m.frames,m.replies)
    })
    child.once('exit',code=>{
      clearTimeout(timer)
      signal?.removeEventListener('abort',cancel)
      if(code===0&&record)resolve(record)
      else reject(Error('block exited before reporting'))
    })
    child.send(cfg)
  })
}

export async function suite(split,{directory,signal}={}) {
  const blocks=plan(split)
  const dir=resolve(directory??join('build/vision',split+'-'+randomUUID()))
  const frozen=version()
  const manifest=join(dir,'manifest.json')
  if(existsSync(manifest)){
    check(same(read(manifest),{frozen,blocks}),'changed sources or manifest')
  }else{
    mkdirSync(dir,{recursive:true,mode:0o700})
    check(!readdirSync(dir).length,'expected empty output directory')
    write(manifest,{frozen,blocks})
  }
  console.log(dir)
  const reports=[]
  for(const [i,cfg] of blocks.entries()){
    const file=join(dir,String(i).padStart(3,'0')+'.json')
    let b
    if(existsSync(file)){
      b=read(file)
    }else{
      if(signal?.aborted)break
      check(same(frozen,version()),'changed sources')
      // A crash after this marker always requires a separate investigation.
      write(file+'.started',{i})
      b=await single({...cfg,out:join(dir,'sessions')},signal,i)
      if(!same(frozen,version())){b.complete=false;b.error='changed sources'}
      write(file,b)
    }
    reports.push(b)
    console.log(i,b.id,b.summary.hands,b.summary.verified,b.summary.latencyMs.p95,b.error??'')
    if(!qualified(b))break
  }
  const result=assess(blocks,reports)
  const target=join(dir,'summary.json')
  if(!existsSync(target)&&!signal?.aborted)write(target,result)
  console.log(JSON.stringify({passed:result.passed,...result.overall,submissionMs:result.submissionMs}))
  return result
}
if(process.argv[1]&&resolve(process.argv[1])===fileURLToPath(import.meta.url)){
  const [split,grant,directory,...extra]=process.argv.slice(2)
  check(grant==='--auto-local-only'&&!extra.length,'expected pilot|validation|holdout --auto-local-only [output directory]')
  const c=new AbortController()
  for(const sig of ['SIGINT','SIGTERM'])process.once(sig,()=>c.abort())
  if(!(await suite(split,{directory,signal:c.signal})).passed)process.exitCode=1
}
