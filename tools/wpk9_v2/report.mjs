// Offline dashboard. The template has no CDN, cookies, network or Web fonts.
import {existsSync,readFileSync,writeFileSync} from 'node:fs'
import {join,resolve} from 'node:path'
import {pathToFileURL} from 'node:url'
import {check,root,sum,read} from '../wpk9/config.mjs'
import {evidence,verify,verifyRunouts,panel} from './checks.mjs'
import {judge} from './evidence.mjs'
import {loadRoom} from './engine.mjs'
import {selection} from '../wpk9_play/graduation.mjs'
import {verifyGrid} from '../wpk9_fusion/grid.mjs'

const version=join(root,'versions/wpk9-v2')
const paths={
  UTG:['枪口位先行动','枪口位首次行动，八名玩家还未行动。'],
  CO:['CO 位开池','前面五人全部弃牌，轮到按钮右侧的 CO。'],
  BTN:['按钮位开池','前面六人全部弃牌，轮到按钮位。'],
  SB:['小盲对大盲','前面七人全部弃牌，轮到已付 3 筹码的小盲。'],
  vsEP:['按钮位对枪口位','枪口位开到 18，中间五人全部弃牌，按钮位行动。'],
  BBvsEP:['大盲对枪口位','枪口位开到 18，其他七人弃牌，大盲需再付 12。'],
  BBvsBTN:['大盲对按钮位','前面六人弃牌，按钮位开到 18，小盲弃牌。'],
  'BBvsUTG+2':['大盲对开池和两家跟注','枪口位开到 18，UTG+1 与 HJ 各跟注 18，其余弃牌，大盲行动。'],
  vs3bet:['枪口位面对 3-bet','枪口位开到 18，按钮位再加到 60，其他人弃牌，枪口位行动。'],
  vs4bet:['按钮位面对 4-bet','枪口位开到 18，按钮位加到 60，枪口位再加到 150。'],
  vsJam:['按钮位面对 4-bet 全押','枪口位开到 18，按钮位加到 60，枪口位直接全押。'],
  vsColdJam:['按钮位面对开池全押','枪口位直接全押，中间五人弃牌，按钮位行动。'],
  vsDeepJam:['UTG+1 面对第三家全押','枪口位开到 18，UTG+1 再加到 54，MP 全押，其余弃牌，轮到 UTG+1。'],
  blindWar:['小盲面对大盲再加','前面七人全弃，小盲开到 18，大盲再加到 72。']
}
const roster={
  B:'两席外部 CFR、两席 GTOpen、两席翻前指南风格、一席松凶和一席跟注站。开发阶段已见过该阵容。固定费房没有匹配的 GTOpen 表。',
  Fresh:'两席设陷阱、两席施压、两席根据公开历史调整策略、一席合成牌谱模仿者和一席中途换风格的对手。该组合留到正式评估。',
  Challenge:'四席由两套独立训练的考官网络各取两种设置，另有宽树和窄树外部 CFR 各一席，以及偏紧和偏松的牌力估计策略各一席。'
}

function observations(dir){
  const cal=read(join(dir,'references.json'))
  return [['session','session','duel'],['combined','plain','table'],['combined','heads','plus']].map(
    ([folder,name,id])=>{
      const path=join(version,folder)
      const trial=read(join(path,name+'.json'))
      const c=trial.config,protocol=read(join(path,'protocol.json'))
      const policy=protocol.policy
      const expected=folder==='session'?18:36
      check(trial.key===name&&trial.comparisons===expected&&trial.replayed===1728000&&
        trial.exam===cal.exams[0]&&JSON.stringify(trial.decision)===
        JSON.stringify(judge(trial,0,cal,trial.profile)),'incorrect adaptive trial')
      for(const p of trial.panels)panel(p,trial.chips[p.label],c,expected,false)
      return {trial,path,id,policy}
    })
}
export function assemble(dir,studies,artifact,device,additional=[]){
  const models=read(join(dir,'ranges-late.json')).models
  const ranges=['balanced','late'].map(k=>models[k].find(x=>x.temperature_power===1).streets)
  const {resolve:bundles}=read(join(version,'config/training.json'))
  const grids=artifact.map(({id,sha256,data},i)=>{
    check(i===id&&sha256===loadRoom(i).spec.sha256,'mismatched preflop grid')
    check(Object.keys(paths).every(k=>Object.keys(data[k].hands).length===169),'missing preflop classes')
    return data
  })
  check(grids.length===6&&ranges.every(streets=>streets.length===4),'missing room or street')
  const inputs=studies.map(trial=>({trial,path:dir,id:trial.config.baseline})).concat(additional)
  const tests=inputs.map(({trial:r,path,id,policy})=>{
    const {config:c,records,replayed,decision,panels,comparisons}=r
    const room=c.room_ids[0],{file,sha256}=loadRoom(room).spec
    check(c.arms.champion.weights.endsWith('/'+file),'different model in dashboard')
    const actor=bundles[file.slice(0,-4)].actor
    check(['actor2','actor3'].includes(actor),'missing range diagnostics')
    const terminals=verifyRunouts(path,r).map(({label,arms})=>({label,
      arms:Object.fromEntries(Object.entries(arms).map(([k,{blocks,...v}])=>[k,v]))}))
    return {room,base:id,ref:c.baseline,history:policy?.history,table:policy?.table,
      blocks:c.blocks,file,sha:sha256,peak:r.profile.peakKiB/1024,
      records,replayed,decision,panels,comparisons,terminals,actor}
  })
  return {tests,total:sum(tests.map(t=>t.replayed)),device,roster,ranges,grids,
    names:Object.fromEntries(Object.entries(paths).map(([k,[name]])=>[k,name])),
    spots:Object.fromEntries(Object.entries(paths).map(([k,[,text]])=>[k,text]))}
}
export function render(data){
  let html=readFileSync(join(root,'tools/wpk9_v2/dashboard.html'),'utf8')
  if(data.checkpoint)html=html.replace(/<a class="replay" href="wpk9-v2-(?:finalist|recall|selector|envelope)\.html">.*?<\/a>/g,'').replace(/^ +$/gm,'')
  const json=JSON.stringify(data).replaceAll('<','\\u003c').replaceAll('>','\\u003e').replaceAll('&','\\u0026')
  return html.replace('__REPORT_JSON__',()=>json)
}
if(process.argv[1]&&pathToFileURL(resolve(process.argv[1])).href===import.meta.url){
  const [out,dir=evidence]=process.argv.slice(2)
  check(out,'report.mjs NEW_FILE.html [EVIDENCE_DIR]')
  const studies=verify(dir,{full:false,runouts:false})
  const data=assemble(dir,studies,read(join(dir,'grids.json')),read(join(dir,'system.json')).device,
    observations(dir))
  const warmed=read(join(version,'combined/ranges.json'))
  check(warmed.prior===14&&warmed.source.mode===read(join(version,'combined/policy.json')).mode&&
    warmed.source.model.model===loadRoom(0).spec.sha256,'unmatched observation grid')
  data.warmed=warmed.grids
  data.warmed.fusion=verifyGrid()
  data.practice=selection()
  if(process.argv.includes('--checkpoint')){
    check(!data.practice.third,'third round is complete')
    const names={normal:'旧版搜索',current:'旧版轻量',plain:'静态版',fusion:'渐进组合'}
    data.checkpoint=Object.entries(names).map(([k,name])=>{
      const file=join(version,'finalist',k+'.json')
      if(!existsSync(file))return {name}
      const r=read(file)
      check(r.key===k&&r.replayed===1728000&&r.receipt.endsWith(r.records),'invalid third round')
      verifyRunouts(join(version,'finalist'),r)
      return {name,result:r.decision.result,panels:r.panels.map(p=>{
        const a=p.arms.champion
        return {delta:a.delta95,max:a.latencyMs.max,limited:a.search.limited}
      })}
    })
  }
  check(data.practice.verdicts&&['main','room0','session','plain','heads'].every((key,j)=>
    data.practice.verdicts[key]===data.tests[[0,1,7,8,9][j]].decision.result),
    'practice default and five reported results disagree')
  writeFileSync(out,render(data),{flag:'wx'})
  console.log(data.tests.length,data.total,out)
}
