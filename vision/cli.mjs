#!/usr/bin/env node
import {parseArgs} from 'node:util'
import {createInterface} from 'node:readline/promises'
import {readFileSync} from 'node:fs'
import {resolve} from 'node:path'
import {run,demo} from './run.mjs'
import {validExpectedStep,matchExpectedStep} from './driver/native.mjs'
import {aggregate} from './eval/aggregate.mjs'

const help=`本地 Trainer 九人模拟房 · 默认只读
  node vision/cli.mjs demo [--step | --auto] [--record] [--paired]
  node vision/cli.mjs run [--mode flop_only|every_hand|fixed100|native] [--ante 3|6] [--hero 0-8]
    [--hands 1] [--depth 100] [--seed 17] [--lineup mix|nit|station|maniac|fit_or_fold|reg|native]
    [--policy blueprint|research|prior] [--iterations 169] [--budget 1900] [--no-ponder] [--book FILE]
    [--allow-all-in] [--limit 600] [--theme classic|four] [--scale 1|2] [--out DIR] [--trainer DIR]
    [--driver browser|macos] [--picker] [--expect r87|c15|x|f]
  node vision/cli.mjs summarize DIR/report.json ...
  node vision/replay.mjs DIR [--overlay NEW.svg] [--frame N]

浏览器 --step 在终端确认。原生 --step 需指定 --expect，在训练窗启动时确认一次。
先只读再重跑相同局面。r87 加注至 87，c15 跟注 15，x 过牌，f 弃牌。不符即停止。
--auto 仅允许本次本机模拟窗。
--record 仅留存合成桌 PNG，限 10 手。原生驱动需要本地授权。`
const flag={type:'boolean'},str={type:'string'}
const {values:v,positionals:[name='demo',...files]}=parseArgs({
  allowPositionals:true,options:{step:flag,auto:flag,'allow-all-in':flag,'no-ponder':flag,record:flag,
    paired:flag,help:flag,mode:str,ante:str,hero:str,depth:str,hands:str,seed:str,policy:str,
    lineup:str,iterations:str,budget:str,limit:str,trainer:str,out:str,theme:str,scale:str,
    driver:str,picker:flag,expect:str,book:{...str,multiple:true}}
})
const integer=(k,fallback)=>{
  if(v[k]===undefined)return fallback
  if(!/^(0|[1-9]\d*)$/.test(v[k])||!Number.isSafeInteger(+v[k]))throw Error('invalid --'+k)
  return +v[k]
}
async function confirm(proposal,signal,remaining) {
  if(v.driver==='macos')return matchExpectedStep(v.expect,proposal)
  const {action,hand,turn,confirm:c}=proposal
  if(!process.stdin.isTTY)throw Error('single step requires an interactive terminal')
  const prompt=createInterface({input:process.stdin,output:process.stdout})
  try{
    const street=['翻前','翻牌','转牌','河牌'][c.street]
    console.log(`第 ${hand} 手，行动 ${turn+1}，${street}，底牌 ${c.hole}，公共牌 ${c.board||'无'}，底池 ${c.pot}，跟注 ${c.call}`)
    console.log(`建议 ${action}，目标 ${c.role}，区域 [${c.rect}]，金额 ${c.amount}，牌桌倒计时 ${c.seconds} 秒`)
    const answer=await prompt.question(`确认请在 ${Math.floor(remaining/1000)} 秒内输入 yes，其他输入取消 > `,{signal})
    return answer.trim()==='yes'
  }catch{return false}finally{prompt.close()}
}
if(v.help)console.log(help)
else if(name==='summarize'){
  if(!files.length)throw Error('provide reports')
  const reports=files.map(f=>JSON.parse(readFileSync(resolve(f),'utf8')))
  console.log(JSON.stringify(aggregate(reports),null,2))
}else{
  if(files.length||!['demo','run'].includes(name)||v.step&&v.auto||
     name==='demo'&&['mode','hero','ante','depth','hands','seed','policy','iterations','lineup'].some(k=>v[k]!==undefined))
    throw Error(help)
  const access=v.step?'step':v.auto?'auto':'preview'
  if(v.driver==='macos'&&v.step){
    if(!validExpectedStep(v.expect,integer('limit',600)))throw Error('原生单步请指定 --expect r87、c15、x 或 f，金额须在授权范围内')
  }else if(v.expect!==undefined)throw Error('--expect 仅适用于 --driver macos --step')
  const controller=new AbortController()
  const cancel=()=>controller.abort()
  process.once('SIGINT',cancel)
  process.once('SIGTERM',cancel)
  const {dir,report:r}=await run({
    mode:v.mode,hero:integer('hero',0),ante:integer('ante',3),depthBB:integer('depth',100),
    seed:integer('seed',17),lineup:v.lineup,hands:integer('hands',1),profile:name==='demo'?'research':v.policy,
    split:name==='demo'?'fixture':'development',fixtures:name==='demo'?demo:[],
    driver:v.driver,picker:v.picker,expectedStep:v.expect,theme:v.theme,scale:integer('scale',1),trainerDir:v.trainer,
    signal:controller.signal,confirm,out:v.out,access,record:v.record,allowAllIn:v['allow-all-in'],
    maxChips:integer('limit',undefined),ponder:!v['no-ponder'],paired:v.paired,
    book:v.book,iterations:integer('iterations',169),budget:integer('budget',1900),
    onProgress:({n,frames,replies})=>{if(n%25===0)console.error(`${n} 手 / ${frames} 帧 / ${replies} 次决策`)}
  })
  console.log(JSON.stringify({dir,complete:r.complete,stopped:r.stopped,error:r.error,
    unknown:r.unknown,frames:r.frames,attempts:r.attempts,confirmed:r.confirmed,proposal:r.lastProposal,expectedStep:v.expect,
    hands:r.summary.hands,latencyMs:r.summary.latencyMs,mismatches:r.summary.mismatches,
    comparison:r.comparison,referenceError:r.referenceError},null,2))
  if(r.error||r.referenceError||r.unknown||access==='auto'&&!r.complete||
    (v.expect!==undefined&&(r.confirmed!==1||r.attempts!==1))||
    r.comparison&&(!r.comparison.paired||r.comparison.firstDivergence))process.exitCode=1
}
