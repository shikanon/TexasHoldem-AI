#!/usr/bin/env node
// Node 24. Paths for inputs/outputs are relative to the working directory.
// Engine/model paths inside a configuration resolve against the project root.
import {join,resolve,basename} from 'node:path'
import {existsSync,readFileSync} from 'node:fs'
import {read,root,rooms,check,freeze,sha,hashFile,provenance} from './wpk9/config.mjs'
import {run} from './wpk9/run.mjs'
import {verifyLedger} from './wpk9/ledger.mjs'
import {chart,tables} from './wpk9/opponents.mjs'
import {cycle,latest} from './wpk9/cycle.mjs'
import {saveReport,review,summary,dashboard,csv} from './wpk9/report.mjs'

const usage=`WPK9  九人桌离线对战与持续训练  ·  Node 24
  node tools/wpk9.mjs catalog
  node tools/wpk9.mjs chart [输出.json]
  node tools/wpk9.mjs run 实验目录 配置.json [Trainer目录]
  node tools/wpk9.mjs ark deepseek|kimi|both 实验目录 [方舟配置.json]
  node tools/wpk9.mjs report 实验目录 [标题]
  node tools/wpk9.mjs verify 实验目录 [--ledger] [--inputs]
  node tools/wpk9.mjs compare 新文件.html [--league 联赛目录] 实验目录 ...
  node tools/wpk9.mjs cycle 联赛目录 赛程.json 目标代数 [Trainer目录]
  node tools/wpk9.mjs status 联赛目录
  node tools/wpk9.mjs season 联赛目录 新看板.html
  node tools/wpk9.mjs export 联赛目录 输出.json [指定代数]
预设在 versions/wpk9-v1/config/。重用原目录续跑，新计划需要新目录。
Trainer 默认取 TRAINER_DIR 或相邻目录 TexasHoldem-Trainer。`
const [op,dir,...rest]=process.argv.slice(2)
const trainer=p=>resolve(p??process.env.TRAINER_DIR??join(root,'../TexasHoldem-Trainer'))
const progress=({dir,block,total})=>console.error(new Date().toISOString(),dir,block+'/'+total)
function season(g) {
  return Object.values(g.rooms).map(x=>({generation:g.iteration,room:x.room,
    deals:g.training.cfg.deals,delta:x.primary?.mean?.toFixed(2),
    decision:x.decision.result,retained:sha(x.champion).slice(0,12)}))
}
async function main(){
  const [arg,extra]=rest
  if(!op||['-h','--help','help'].includes(op)){console.log(usage);return}
  if(op==='catalog'){console.table(rooms);console.table(tables);return}
  if(op==='chart'){
    if(dir)freeze(dir,chart());else console.log(JSON.stringify(chart(),null,2))
    return
  }
  check(dir,usage)
  if(op==='ark'){
    check(arg&&rest.length<=2,usage)
    const {batch}=await import('./wpk9_ark/index.mjs')
    await batch(dir,resolve(arg),read(extra??join(root,'versions/wpk9-v1/config/ark.json')),trainer(),progress)
  }else if(op==='run'||op==='report'){
    check(op==='run'?arg&&rest.length<=2:rest.length<=1,usage)
    const plan=op==='run'?await run(read(arg),resolve(dir),trainer(extra),progress):undefined
    const result=saveReport(dir,op==='report'&&arg?arg:basename(dir),plan)
    console.table(summary(result))
    console.log(result.replayed+' 手 · '+resolve(dir,'index.html'))
  }else if(op==='verify'){
    check(rest.every(x=>['--ledger','--inputs'].includes(x)),usage)
    const result=review(dir,undefined,false)
    const plan=read(join(dir,'plan.json'))
    const path=join(dir,'results.csv')
    if(existsSync(path))check(readFileSync(path,'utf8')===csv(result),'changed CSV')
    if(rest.includes('--inputs')){
      if(plan.config.llm?.keyEnv==='WPK9_ARK_SESSION'){
        const {sourceFiles}=await import('./wpk9_ark/index.mjs')
        const source=read(join(dir,'ark.json')).source
        const changed=Object.entries(sourceFiles()).filter(([name,digest])=>source[name]!==digest)
        check(!changed.length,'different Ark adapter files: '+changed.map(([name])=>name).join(', '))
      }
      check(sha(provenance(plan.config,trainer()))===sha(plan.inputs),'different runtime')
      if(plan.external)for(const x of [plan.external.cfr_wide,plan.external.cfr_narrow,...Object.values(plan.external.gtopen)]){
        check(hashFile(x.path)===x.sha256&&(!x.binary||hashFile(x.binary)===x.binary_sha256),'changed opponent')
      }
    }
    if(rest.includes('--ledger'))check(await verifyLedger(dir,plan)===result.replayed,'incomplete ledger')
    console.log('OK',result.replayed,rest.includes('--ledger')?'手已复算结算':'手已复算指标',result.records)
  }else if(op==='compare'){
    let league
    if(rest[0]==='--league'){rest.shift();league=rest.shift()}
    check(rest.length,usage)
    dashboard(rest.map(path=>({dir:path,title:basename(path)})),dir,league)
    console.log(resolve(dir))
  }else if(op==='cycle'){
    check(extra&&rest.length<=3,usage)
    const g=await cycle(read(arg),dir,trainer(rest[2]),Number(extra),progress)
    console.table(season(g))
  }else if(op==='season'){
    check(arg&&rest.length===1,usage)
    dashboard(null,arg,resolve(dir))
    console.log(resolve(arg))
  }else if(op==='status'||op==='export'){
    const {manifest,history}=latest(resolve(dir))
    check(history.length,'no completed generation')
    if(op==='status')console.table(history.flatMap(season))
    else{
      check(arg&&rest.length<=2,usage)
      const g=extra?history.find(g=>g.iteration===Number(extra)):history.at(-1)
      check(g,'unknown generation')
      freeze(arg,{iteration:g.iteration,head:sha(g),engine:manifest.config.engine,
        engineHash:manifest.engine,rooms:Object.fromEntries(Object.values(g.rooms).map(r=>[r.room,r.champion]))})
      console.log(resolve(arg))
    }
  }else throw Error(usage)
}
main().catch(e=>{console.error(e.message);process.exitCode=1})
