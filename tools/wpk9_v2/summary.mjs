// Publish one row per actual arm on each lineup. Never pool windows into
// independent observations or subtract results from different experiments.
import {writeFileSync,readFileSync,existsSync} from 'node:fs'
import {resolve,join} from 'node:path'
import {root,check,read,sum} from '../wpk9/config.mjs'

const version=join(root,'versions/wpk9-v2')
const experiments=[
  ...['main','room0','room1','room2','room3','room4','room5'].map(k=>['静态验收','evidence',k]),
  ['连续桌验收','session','session'],
  ['全桌版验收','combined','plain'],['全桌版验收','combined','heads'],
  ...['normal','current','plain','heads','combined'].map(k=>['渐进组合验收','fusion',k]),
  ...['normal','current','plain','fusion'].map(k=>['自博弈验收','finalist',k]),
  ...['prior','resume'].map(k=>['跨场对照','transfer',k]),
  ['组合开发','fusion','pilot'],
  ['四百手长桌','fusion','endurance'],
  ['河牌防守对照','balance','trial'],
  ['分街记忆长桌','recall','duel'],
  ['稳健防守对照','envelope','match'],
  ['按桌调整对照','selector','match'],
  ['自博弈筛选','pool','screen'],['自博弈复测','pool','exam'],
  ['观察对照','session','controls'],['历史开发','history','compare'],['历史复测','history','sessions'],
  ['翻前开发','table','sweep'],['翻前复测','table','transfer'],
  ['多人观察','field','trial'],['联合训练','joint','trial'],
  ['打法突变','drift','trial'],
  ...['stress','density','compute','peers','phh','qwen','precision','river','adapt','future'].map(k=>['补充对照','evidence',k])
]
const positions=['UTG','UTG+1','MP','LJ','HJ','CO','BTN','SB','BB']
const fees=['flop_only','every_hand','fixed100']
const columns=['阶段','试验','房规','每人前注','费用','阵容','受测策略','同组基线','独立牌序块','每块座次','每场手数','本行手数',
  '净筹码','净BB/100','净值95%下界','净值95%上界','相对基线BB/100','增益95%下界','增益95%上界',
  '正式增益校正下界','全押补牌校正净值','全押补牌校正增益','直接费用影响BB/100',
  '单手净赢%','百手盈利%','最差5%百手平均损失BB','尾部差校正上界','摊牌次数','摊牌独赢%','平分%',
  '主动入池%','翻前加注%','开池加注%','3bet%','4bet%','见翻牌后摊牌%',
  '决策数','搜索尝试数','搜索受限','回退','超时','p50毫秒','p95毫秒','p99毫秒','最长毫秒',
  ...positions.map(k=>k+'净值贡献BB/100'),'单挑历史搜索次数','多人历史搜索次数','翻前估值调整次数','档案']
const field=v=>{
  if(v==null)return ''
  if(typeof v==='number'){
    check(Number.isFinite(v),'nonfinite metric')
    return Number(v.toFixed(6)).toString()
  }
  check(!/^[=+\-@\t\r]/.test(v)&&!/[,\n\r"]/.test(v),'invalid text')
  return v
}
const pct=x=>x==null?null:100*x
const joinCSV=row=>{
  check(row.length===columns.length,'incorrect number of columns '+row.length)
  return row.map(field).join(',')
}
export function summarize(selected=experiments){
  const rows=[joinCSV(columns)]
  let replays=0
  for(const [type,folder,k] of selected){
    const dir=join(version,folder),file=folder==='transfer'?'result.json':k+'.json'
    const data=read(join(dir,file)),result=folder==='transfer'?data[k]:data
    const c=result.config
    const formal=type.endsWith('验收')
    const audit=formal||folder==='selector'||folder==='pool'&&k==='exam'?read(join(dir,k+'.runouts.json')):null
    if(audit)check(result.records===audit.records,'different conditional evidence')
    let count=0
    for(const [i,p] of result.panels.entries())for(const [id,a] of Object.entries(p.arms)){
      const base=c.baseline
      const other=p.arms[base]
      const d=id===base?null:a.delta95
      const u=a.absolute95
      const runout=audit?.panels[i]?.arms[id]
      check(a.complete&&a.hands===c.hands*c.blocks*c.rotations&&
        a.hands===sum(positions.map(x=>a.segments[x]?.n||0))&&
        a.chips===sum(positions.map(x=>a.segments[x]?.chips||0))&&
        Math.abs(a.chips*100/(6*a.hands)-a.bb100)<1e-7&&
        (!d||Math.abs(a.bb100-other.bb100-d.mean)<1e-7),'unmatched values '+k+'/'+id)
      const f=a.profiles.hero
      const metric=name=>f?.[name+'_n']?100*(f[name]||0)/f[name+'_n']:null
      const corrected=formal&&id==='champion'
      const row=[type,k,p.room,p.room<3?3:6,fees[p.room%3],p.label,id,base,c.blocks,c.rotations,c.hands,a.hands,
        a.chips,a.bb100,u?.lower,u?.upper,d?.mean,d?.lower,d?.upper,
        corrected?a.delta.lower:null,runout?.absolute95.mean,runout&&id!==base?runout.delta95.mean:null,a.feeImpact,
        pct(a.handWin),pct(a.profit100),a.es5,corrected?Math.max(a.bootstrap.upper,a.tailChange.upper):null,
        a.showdowns,pct(a.showdownWin),pct(a.showdownSplit),
        ...['vpip','pfr','rfi','three_bet','four_bet','wtsd'].map(metric),
        a.search.decisions,a.profiles.tags?.searched,a.search.limited,a.search.fallbacks,a.search.timeouts,
        ...['p50','p95','p99','max'].map(x=>a.latencyMs?.[x]),
        ...positions.map(x=>a.segments[x]?.contribution??0),
        a.profiles.observation?.signals.heads??a.profiles.history?.adjusted,
        a.profiles.observation?.signals.multi,a.profiles.observation?.signals.table,folder+'/'+file]
      rows.push(joinCSV(row))
      count+=a.hands
    }
    check(count===result.replayed,'incomplete study '+k)
    replays+=count
  }
  return {data:'\ufeff'+rows.join('\r\n')+'\r\n',replays,n:rows.length-1}
}
if(process.argv[2]&&process.argv[1]&&resolve(process.argv[1])===import.meta.filename){
  const selected=process.argv.includes('--available')?experiments.filter(([,folder,k])=>
    existsSync(join(version,folder,folder==='transfer'?'result.json':k+'.json'))):experiments
  const {data,replays,n}=summarize(selected)
  const path=resolve(process.argv[2])
  if(process.argv.includes('--check'))check(readFileSync(path,'utf8')===data,'changed CSV')
  else writeFileSync(path,data,{flag:'wx'})
  console.log('PASS',selected.length,'of',experiments.length,'studies',n,'rows',replays,'replays')
}
