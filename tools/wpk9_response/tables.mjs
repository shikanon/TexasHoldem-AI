import {readFileSync,writeFileSync} from 'node:fs'
import {join} from 'node:path'
import {read,root,check,sum} from '../wpk9/config.mjs'
import {validate} from './report.mjs'
import {blockMean,critical} from '../wepoker9_rating.mjs'

const r=read(join(root,'reports/wpk9-response-match.json'))
validate(r)
const path=read(join(root,'reports/wpk9-response-path.json'))
const branch=read(join(root,'reports/wpk9-response-branch.json'))
check(branch.parent===r.evidenceHash&&branch.verified===72000,'wrong matched replay')
const doc=join(root,'reports/wpk9-response.md')
const op=process.argv[2]
check(['write','check'].includes(op)&&r.evidenceHash===path.evidence,'write|check for matching records')
const {result:{scores:s,response},audit}=r
const n=x=>x.toLocaleString('en-US')
const f=x=>x.toFixed(2).replace('-','−')
const d=x=>(x>0?'+':'')+f(x)
const span=x=>x.lower===null?'无组间变异':'['+d(x.lower)+', '+d(x.upper)+']'
const ci=x=>d(x.mean)+' '+span(x)
const signs=x=>[x.wins,x.losses,x.ties].join(' / ')
const table=(head,rows)=>{
  check(rows.every(r=>r.length===head.length&&r.every(x=>x!==undefined)),'incomplete values')
  return [head,head.map((_,i)=>i?'---:':'---'),...rows].map(r=>'| '+r.join(' | ')+' |').join('\n')
}
const panels={Abrupt:'突变',Gradual:'渐变',Return:'反转再恢复',Stable:'稳定'}
const fields={multi:'多人贡献',post:'变招后',postMulti:'变招后多人贡献',all:'全程',stable:'稳定桌'}
const lines=Object.entries(panels)
const totals=k=>Object.fromEntries(Object.keys(response.Stable.stages.pre).map(i=>
  [i,sum(lines.map(([l])=>response[l].stages[k][i]))]))
const decision=(label,t)=>[label,...[t.decisions,t.attempted,t.accepted,t.moved,t.errors].map(n),
  t.accepted?f(t.mix/t.accepted*100)+'%':'—']
function compare(label,screen,matched){
  const a=screen.delta.v5,b=matched.delta.v5
  const diff=blockMean(b.diffs.map((v,i)=>v-a.diffs[i]),critical(23,.025))
  return [label,ci(a),ci(b),signs(b),ci(diff)]
}
const m=branch.scores
const tables={
  branch:table(['变招后','全程使用 V5','从原版第 201 手接手','接手胜 / 负 / 平组','接手减全程使用'],[
    compare('三桌合计',s.post,m.post),compare('三桌多人贡献',s.postMulti,m.postMulti),
    ...lines.slice(0,3).map(([k,l])=>compare(l,s.panels[k].post,m.panels[k].post)),
    ...['early','mid','late'].map((k,i)=>compare(['第 201–250 手','第 251–350 手','第 351–500 手'][i],
      s.windows[k],m.windows[k]))]),
  main:table(['范围','原渐进组合','V5','净差','区间','胜 / 负 / 平组','去掉任一组后的差值范围'],
    Object.entries(fields).map(([k,l])=>{
      const {arms,delta:{v5:x}}=s[k]
      return [l,d(arms.active.bb100),d(arms.v5.bb100),d(x.mean),span(x.simultaneous95??x),signs(x),
        d(x.leaveOneOut.min)+' 至 '+d(x.leaveOneOut.max)]
    })),
  decisions:table(['决策范围','决策数','尝试','混合','改变动作','异常','混合时 V2 平均权重'],[
    decision('翻前',totals('pre')),decision('翻后',totals('post')),decision('其中多人翻后',totals('multi')),
    decision('合计',s.timing.v5.trace)]),
  shifts:table(['桌型','首次路径分歧场次','翻前改动','翻后改动','201–500 手差值','同期多人贡献差值'],
    lines.map(([k,l])=>{
      const p=response[k],x=s.panels[k]
      return [l,p.distinct+' / 24',p.stages.pre.moved,p.stages.post.moved,k==='Stable'?'—':ci(x.post.delta.v5),
        k==='Stable'?'—':ci(x.postMulti.delta.v5)]
    })),
  windows:table(['变招桌区间','三桌合并','突变','渐变','反转再恢复','渐变减突变'],
    Object.entries({early:'201–250',mid:'251–350',late:'351–500'}).map(([k,l])=>[l,ci(s.windows[k].delta.v5),
      ...lines.slice(0,3).map(([p])=>ci(s.panels[p].windows[k].delta.v5)),ci(audit.speed[k].v5)])),
  multi:table(['按翻牌人数或后续机会拆分','全程净差','变招后净差'],
    Object.entries({three:'恰好三人',fourPlus:'至少四人',opportunity:'本席有多人决策',noOpportunity:'本席无多人决策'})
      .map(([k,l])=>[l,...['multi','postMulti'].map(t=>ci(audit.contributions[t][k].delta.v5))])),
  path:table(['范围','计入手数¹','原始净差','提前摊牌按期望结算'],
    Object.entries({first:'首次动作分歧手',later:'分歧手以后',all:'全程',multi:'多人贡献',beforeSplit:'变招前已分歧的场次，取变招后',
      afterSplit:'前 200 手相同的场次，取变招后',post:'变招后',postMulti:'变招后多人贡献',stable:'稳定桌'})
      .map(([k,l])=>{const x=path.scores[k];return [l,n(x.hands),ci(x.raw),ci(x.adjusted)]})),
  timing:table(['策略','决策数','P50','P99','多人 P99','最慢','超预算','受限 / 超时 / 回退 / ≥3 s'],
    Object.entries({active:'原渐进组合',v5:'V5'}).map(([k,l])=>{
      const t=s.timing[k]
      return [l,n(t.decisions),f(t.p50Ms),f(t.p99Ms),f(s.multiTiming[k].p99Ms),f(t.maxMs),t.overBudget,
        [t.limited,t.timeouts,t.fallbacks,t.atLeast3000Ms].join(' / ')]
    }))
}
const original=readFileSync(doc,'utf8')
let markdown=original
for(const [k,t] of Object.entries(tables)){
  const tag='<!-- response-'+k+' -->',pieces=markdown.split(tag)
  check(pieces.length===3,'invalid markers '+k)
  markdown=pieces[0]+tag+'\n'+t+'\n'+tag+pieces[2]
}
if(op==='write')writeFileSync(doc,markdown)
else check(original===markdown,'incorrect numbers')
console.log('PASS',Object.keys(tables).length,'V5 tables')
