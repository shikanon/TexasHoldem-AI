// Render only from the locked aggregates, so a clean checkout can audit the Markdown.
import {readFileSync,writeFileSync} from 'node:fs'
import {join} from 'node:path'
import {root,read,sum,check} from '../wpk9/config.mjs'
import {validate} from './report.mjs'
import {validate as checkShadow} from './shadow.mjs'
const op=process.argv[2]
const file=join(root,'reports/wpk9-focus.md')
const load=k=>read(join(root,'reports/wpk9-focus-'+k+'.json'))
const trial=load('match'),shadow=load('shadow'),runouts=load('runouts')
validate(trial);checkShadow(shadow,trial)
check(['write','check'].includes(op)&&runouts.parent===trial.evidenceHash,'write|check, same evidence')
const {result:{scores:s,focus,response},audit}=trial
const names={Abrupt:'突变',Gradual:'渐变',Return:'反复切换',Stable:'稳定'}
const labels=Object.keys(names)
const fields={multi:'多人贡献',post:'变招观察窗',postMulti:'观察窗多人贡献',all:'全程',stable:'稳定桌'}
const n=x=>x.toLocaleString('en-US')
const f=x=>x.toFixed(2).replace('-','−')
const d=x=>(x>0?'+':'')+f(x)
const pct=(a,b)=>b?f(a*100/b)+'%':'—'
const span=x=>x.lower===null?'无组间变异':'['+d(x.lower)+', '+d(x.upper)+']'
const ci=x=>d(x.mean)+' '+span(x)
const signs=x=>[x.wins,x.losses,x.ties].join(' / ')
const table=(head,rows)=>{
  check(rows.every(row=>row.length===head.length&&row.every(x=>x!==undefined)),'incomplete data')
  return [head,head.map((_,i)=>i?'---:':'---'),...rows].map(row=>'| '+row.join(' | ')+' |').join('\n')
}
const total=(p,k)=>Object.fromEntries(Object.keys(p.Stable.stages[k]).map(field=>
  [field,sum(labels.map(l=>p[l].stages[k][field]))]))
const trigger=(label,t,priced=true)=>[label,n(t.decisions),n(t.attempted),priced?n(t.priced):'—',
  n(t.accepted),n(t.moved),pct(t.moved,t.decisions),n(t.errors)]
const tables={
  main:table(['范围','原渐进组合','V5','V6','V6 减原版','区间','胜 / 负 / 平组','去掉一组后的均值范围'],
    Object.entries(fields).map(([k,l])=>{
      const {arms,delta:{v6:x}}=s[k]
      return [l,...['active','v5','v6'].map(id=>d(arms[id].bb100)),d(x.mean),span(x.simultaneous95??x),
        signs(x),d(x.leaveOneOut.min)+' 至 '+d(x.leaveOneOut.max)]
    })),
  actions:table(['决策','次数','尝试','完成估值','最终混合','实际改动','改动率','异常'],[
    trigger('V5 翻前',total(response,'pre'),false),trigger('V6 翻前',total(focus,'pre')),
    trigger('V5 多人翻后',total(response,'multi'),false),trigger('V6 多人翻后',total(focus,'multi')),
    trigger('V6 全部',s.timing.v6.trace)]),
  coverage:table(['桌型','V5 翻前改动','V6 翻前改动','V5 对原版分歧场数','V6 对原版分歧场数','V6 对 V5 分歧场数'],
    labels.map(k=>[names[k],response[k].stages.pre.moved,focus[k].stages.pre.moved,
      ...[response[k],focus[k],audit.firstVsV5[k]].map(x=>x.distinct+' / 24')])),
  shadow:table(['评估范围','原版翻前决策','V5 证据非零','V6 信号超标','有变招者在局','选中变招者','仅用信号最高者','实际改变目标次数'],
    labels.map(k=>{
      const t=k==='Stable'?shadow.panels[k].all:shadow.panels[k].later
      return [names[k],n(t.n),pct(t.v5,t.n),pct(t.alert,t.n),n(t.liveChange),
        n(t.correct)+' / '+n(t.alert)+' ('+pct(t.correct,t.alert)+')',pct(t.rawCorrect,t.alert),n(t.different)]
    })),
  post:table(['第 201–500 手','V6 减原版','V5 减原版','V6 多人贡献差','V5 多人贡献差'],
    labels.slice(0,3).map(k=>{
      const x=s.panels[k]
      return [names[k],ci(x.post.delta.v6),ci(x.post.delta.v5),ci(x.postMulti.delta.v6),ci(x.postMulti.delta.v5)]
    })),
  relative:table(['以最先切换的对手为起点','V6 减原版','V5 减原版'],
    Object.entries({first50:'第 1–50 手',next200:'第 51–250 手',first50Multi:'第 1–50 手多人贡献',
      next200Multi:'第 51–250 手多人贡献'}).map(([k,l])=>[l,ci(audit.relative[k].v6),ci(audit.relative[k].v5)])),
  multi:table(['多人翻牌拆分','V6 全程差值','V6 观察窗差值','V5 全程差值'],
    Object.entries({three:'恰好三人',fourPlus:'至少四人',opportunity:'本席有多人决策',noOpportunity:'本席无多人决策'})
      .map(([k,l])=>[l,ci(audit.contributions.multi[k].delta.v6),ci(audit.contributions.postMulti[k].delta.v6),
        ci(audit.contributions.multi[k].delta.v5)])),
  variance:table(['范围','V6 减原版','重算后 V6 减原版','V6 减 V5','重算后 V6 减 V5'],
    Object.entries(fields).map(([k,l])=>[l,ci(s[k].delta.v6),ci(runouts.scores[k].active),
      ci(audit.v6MinusV5[k]),ci(runouts.scores[k].v5)])),
  timing:table(['策略','决策数','P50','P99','多人 P99','最慢','超预算','受限 / 超时 / 回退 / ≥3 s'],
    Object.entries({active:'原渐进组合',v5:'V5',v6:'V6'}).map(([k,l])=>{
      const t=s.timing[k]
      return [l,n(t.decisions),f(t.p50Ms),f(t.p99Ms),f(s.multiTiming[k].p99Ms),f(t.maxMs),t.overBudget,
        [t.limited,t.timeouts,t.fallbacks,t.atLeast3000Ms].join(' / ')]
    }))
}
const raw=readFileSync(file,'utf8')
let text=raw
for(const [k,t] of Object.entries(tables)){
  const tag='<!-- focus-'+k+' -->',parts=text.split(tag)
  check(parts.length===3,'missing tag '+k)
  text=parts[0]+tag+'\n'+t+'\n'+tag+parts[2]
}
if(op==='write')writeFileSync(file,text)
else check(text===raw,'incorrect table values')
console.log('PASS',Object.keys(tables).length,'V6 tables')
