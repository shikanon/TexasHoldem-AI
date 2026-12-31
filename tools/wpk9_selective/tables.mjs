// Render only from the locked aggregates, so a clean checkout can audit the Markdown.
import {readFileSync,writeFileSync} from 'node:fs'
import {join} from 'node:path'
import {root,read,sum,check} from '../wpk9/config.mjs'
import {validate} from './report.mjs'
import {validate as checkRecovery} from './recovery.mjs'
const op=process.argv[2]
const file=join(root,'reports/wpk9-selective.md')
const load=k=>read(join(root,'reports/wpk9-selective-'+k+'.json'))
const trial=load('match'),recovery=load('recovery'),runouts=load('runouts')
const dev=load('ablation'),branch=load('branch'),loss=load('loss')
validate(trial);checkRecovery(recovery,trial)
check(['write','check'].includes(op)&&runouts.parent===trial.evidenceHash,'write|check, same evidence')
const {result:{scores:s,selective,response},audit}=trial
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
const namesDev={v5:'V5 叠加证据',screen:'稳定桌筛选',roles:'再加角色权重',v6:'再加独立估值（V6）'}
const countPost=(p,field)=>sum(labels.slice(0,3).flatMap(l=>['early','mid','late'].map(t=>p[l].stages[t][field])))
const tables={
  development:table(['开发策略','稳定桌改动','观察窗改动','全程差','多人贡献差','观察窗差','观察窗多人贡献差'],
    Object.entries(namesDev).map(([id,l])=>[l,dev.scoreBoard[id].stable,dev.scoreBoard[id].post,
      ...['all','multi','post','postMulti'].map(k=>d(dev.scores[k].delta[id].mean))])),
  increments:table(['每次替换','多人贡献变化','观察窗变化','观察窗多人贡献变化'],
    Object.entries({screen:'V5 → 稳定桌筛选',roles:'加入角色权重',v6:'加入翻前模拟估值'}).map(([id,l])=>
      [l,...['multi','post','postMulti'].map(k=>ci(dev.increments[k][id]))])),
  direct:table(['范围','V7 减 V5','胜 / 负 / 平组','去掉一组后的均值范围'],Object.entries(fields).map(([k,l])=>{
    const x=audit.v7MinusV5[k]
    return [l,ci(x),signs(x),d(x.leaveOneOut.min)+' 至 '+d(x.leaveOneOut.max)]
  })),
  matched:table(['相同历史接手','V5 减原版','V7 减原版','V7 减 V5'],
    Object.entries({post:'第 201–500 手',postMulti:'同期多人贡献',early:'第 201–250 手',mid:'第 251–350 手',late:'第 351–500 手'})
      .map(([k,l])=>{
        const x=branch.scores[k]??branch.scores.windows[k]
        return [l,ci(x.delta.v5),ci(x.delta.v7),ci(branch.v7MinusV5[k])]
      })),
  pace:table(['策略','稳定桌决策数','稳定桌改动','改动率','变招窗决策数','变招窗改动','改动率'],
    [['V5',response],['V7',selective]].map(([l,p])=>{
      const t=p.Stable.stages,a=t.pre.decisions+t.post.decisions,b=t.pre.moved+t.post.moved
      const c=countPost(p,'decisions'),e=countPost(p,'moved')
      return [l,n(a),n(b),pct(b,a),n(c),n(e),pct(e,c)]
    })),
  main:table(['范围','原渐进组合','V5','V7','V7 减原版','区间','胜 / 负 / 平组','去掉一组后的均值范围'],
    Object.entries(fields).map(([k,l])=>{
      const {arms,delta:{v7:x}}=s[k]
      return [l,...['active','v5','v7'].map(id=>d(arms[id].bb100)),d(x.mean),span(x.simultaneous95??x),
        signs(x),d(x.leaveOneOut.min)+' 至 '+d(x.leaveOneOut.max)]
    })),
  actions:table(['决策','次数','尝试','完成估值','最终混合','实际改动','改动率','异常'],[
    trigger('V5 翻前',total(response,'pre'),false),trigger('V7 翻前',total(selective,'pre')),
    trigger('V5 多人翻后',total(response,'multi'),false),trigger('V7 多人翻后',total(selective,'multi')),
    trigger('V7 全部',s.timing.v7.trace)]),
  coverage:table(['桌型','V5 翻前改动','V7 翻前改动','V5 对原版分歧场数','V7 对原版分歧场数','V7 对 V5 分歧场数'],
    labels.map(k=>[names[k],response[k].stages.pre.moved,selective[k].stages.pre.moved,
      ...[response[k],selective[k],audit.firstVsV5[k]].map(x=>x.distinct+' / 24')])),
  targets:table(['变招观察窗','翻前决策数','有变招者可选','选中变招者 / 报警','命中率','机会覆盖率','即时信号命中率','即时信号覆盖率'],
    labels.slice(0,3).map(k=>{
      const t=recovery.panels[k].later
      return [names[k],n(t.turns),n(t.opportunities),n(t.hits)+' / '+n(t.alerts),pct(t.hits,t.alerts),
        pct(t.hits,t.opportunities),pct(t.instantHits,t.instant),pct(t.instantHits,t.opportunities)]
    })),
  recovery:table(['反复切换桌','可选席次','选中次数','选中率','仅用当下信号的选中率','仅保留历史时选中','仅当下信号选中'],
    Object.entries({new:'首次变招中',repeat:'再次变招中',reset20:'恢复后 1–20 手',reset50:'恢复后 21–50 手',resetLate:'恢复后第 51 手起',
      steady:'同期始终未变的玩家'}).map(([k,l])=>{
      const t=recovery.panels.Return.later.byPhase[k]
      return [l,n(t.live),n(t.chosen),pct(t.chosen,t.live),pct(t.instant,t.live),n(t.heldOnly),n(t.instantOnly)]
    })),
  post:table(['第 201–500 手','V7 减原版','V5 减原版','V7 多人贡献差','V5 多人贡献差'],
    labels.slice(0,3).map(k=>{
      const x=s.panels[k]
      return [names[k],ci(x.post.delta.v7),ci(x.post.delta.v5),ci(x.postMulti.delta.v7),ci(x.postMulti.delta.v5)]
    })),
  relative:table(['以最先切换的对手为起点','V7 减原版','V5 减原版'],
    Object.entries({first50:'第 1–50 手',next200:'第 51–250 手',first50Multi:'第 1–50 手多人贡献',
      next200Multi:'第 51–250 手多人贡献'}).map(([k,l])=>[l,ci(audit.relative[k].v7),ci(audit.relative[k].v5)])),
  multi:table(['多人翻牌拆分','V7 全程差值','V7 观察窗差值','V5 全程差值'],
    Object.entries({three:'恰好三人',fourPlus:'至少四人',opportunity:'本席有多人决策',noOpportunity:'本席无多人决策'})
      .map(([k,l])=>[l,ci(audit.contributions.multi[k].delta.v7),ci(audit.contributions.postMulti[k].delta.v7),
        ci(audit.contributions.multi[k].delta.v5)])),
  variance:table(['范围','V7 减原版','重算后 V7 减原版','V7 减 V5','重算后 V7 减 V5'],
    Object.entries(fields).map(([k,l])=>[l,ci(s[k].delta.v7),ci(runouts.scores[k].active),
      ci(audit.v7MinusV5[k]),ci(runouts.scores[k].v5)])),
  stress:table(['变招窗比较','原始差值','每手限 ±100 BB','每手限 ±50 BB','≥200 BB 对数','这些大底池贡献','其余贡献'],[
    ['开发集对 V5', ...['raw','cap100','cap50'].map(k=>ci(loss.pooled.effects[k])),
      n(loss.pooled.effects.raw.pairs-loss.pooled.effects.pot0.pairs),
      d(loss.pooled.effects.raw.mean-loss.pooled.effects.pot0.mean),d(loss.pooled.effects.pot0.mean)],
    ...['active','v5'].map(id=>{
      const x=runouts.stress[id]
      return [id==='active'?'新牌序对原版':'新牌序对 V5',ci(id==='active'?s.post.delta.v7:audit.v7MinusV5.post),
        ci(x.cap100),ci(x.cap50),n(x.largeCount),d(x.large.mean),d(x.small.mean)]
    })]),
  timing:table(['策略','决策数','P50','P99','多人 P99','最慢','超预算','受限 / 超时 / 回退 / ≥3 s'],
    Object.entries({active:'原渐进组合',v5:'V5',v7:'V7'}).map(([k,l])=>{
      const t=s.timing[k]
      return [l,n(t.decisions),f(t.p50Ms),f(t.p99Ms),f(s.multiTiming[k].p99Ms),f(t.maxMs),t.overBudget,
        [t.limited,t.timeouts,t.fallbacks,t.atLeast3000Ms].join(' / ')]
    }))
}
const raw=readFileSync(file,'utf8')
let text=raw
for(const [k,t] of Object.entries(tables)){
  const tag='<!-- selective-'+k+' -->',parts=text.split(tag)
  check(parts.length===3,'missing tag '+k)
  text=parts[0]+tag+'\n'+t+'\n'+tag+parts[2]
}
if(op==='write')writeFileSync(file,text)
else check(text===raw,'incorrect table values')
console.log('PASS',Object.keys(tables).length,'V7 tables')
