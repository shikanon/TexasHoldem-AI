// Recompute the published Markdown tables from the checked aggregate.
import {readFileSync,writeFileSync} from 'node:fs'
import {join} from 'node:path'
import {check,root,read} from '../wpk9/config.mjs'
import {validate} from './report.mjs'

const path=join(root,'reports/wpk9-context.md')
const op=process.argv[2]??'check'
check(['write','check'].includes(op),'write|check')
const report=read(join(root,'reports/wpk9-context-match.json'))
validate(report)
const s=report.main.scores,branch=report.matched.scores
const versions={active:'原渐进组合',full:'全量历史',v1:'V1',v2:'V2',v3:'V3'}
const all=Object.keys(versions),candidates=all.slice(2)
const count=x=>x.toLocaleString('en-US')
const f=(x,n=2)=>Number.isFinite(x)?x.toFixed(n).replace('-','−'):'—'
const d=(x,n=2)=>(x>0?'+':'')+f(x,n)
const rate=x=>d((x.personal/x.shared-1)*100)+'%'
const range=x=>'['+d(x.lower)+', '+d(x.upper)+']'
const diff=x=>d(x.mean)+' '+range(x)
const table=(cols,rows)=>{
  check(rows.every(r=>r.length===cols.length),'invalid table')
  return [cols,cols.map((_,i)=>i?'---:':'---'),...rows].map(r=>'| '+r.join(' | ')+' |').join('\n')
}
const blocks=x=>[x.wins,x.losses,x.ties].join(' / ')
const deltaRow=(l,m)=>[l,...candidates.map(k=>diff(m.delta[k]))]
const windows=['early','mid','late'],windowLabels=['201–250','251–350','351–500']
const keys={all:'全局',multi:'多人贡献',post:'变招后',postMulti:'变招后多人贡献',stable:'稳定桌',
  matched:'同起点变招后',matchedMulti:'同起点变招后多人贡献'}
const metricTitles=['范围','V1 − 原版','V2 − 原版','V3 − 原版']
const x=report.audit.main.contributions
const tables={
  primary:table(['版本','指标','差值','六项同时 95% 区间','胜 / 负 / 平组','每次去掉一组的均值范围'],
    candidates.flatMap(k=>['multi','post'].map(m=>{
      const r=s[m].delta[k],a=r.leaveOneOut
      return [versions[k],keys[m],d(r.mean),range(r.simultaneous95),blocks(r),d(a.min)+' 至 '+d(a.max)]
    }))),
  level:table(['策略','全局','多人贡献','进入多人翻牌的手数','变招后','变招后多人贡献','稳定桌','最差 5% 场均净额¹'],
    all.map(k=>[versions[k],d(s.all.arms[k].bb100),d(s.multi.arms[k].bb100),count(s.multi.arms[k].included),
      d(s.post.arms[k].bb100),d(s.postMulti.arms[k].bb100),d(s.stable.arms[k].bb100),d(-s.all.arms[k].es5LossBB)])),
  components:table(['指标','V2 − V1','V3 − V2'],Object.entries(keys).map(([k,l])=>{
    const r=report.increments[k]
    return [l,diff(r.v2MinusV1),diff(r.v3MinusV2)]
  })),
  panels:table(metricTitles,[deltaRow('全局',s.all),deltaRow('稳定桌',s.stable),
    deltaRow('四人同时变招后',s.panels.Abrupt.post),deltaRow('四人错峰变招后',s.panels.Stagger.post),
    deltaRow('反转与恢复期合计',s.panels.Return.post),
    ...windows.map((k,i)=>deltaRow('三桌 '+windowLabels[i],s.windows[k])),
    deltaRow('变招后多人贡献',s.postMulti)]),
  matched:table(metricTitles,[deltaRow('201–500',branch.post),deltaRow('其中多人贡献',branch.postMulti),
    ...windows.map((k,i)=>deltaRow(windowLabels[i],branch.windows[k]))]),
  pots:table(metricTitles,['multi','postMulti'].flatMap(m=>Object.entries({
    three:'三人',fourPlus:'四人及以上',opportunity:'有多人决策',noOpportunity:'无多人决策'
  }).map(([k,l])=>deltaRow((m==='multi'?'全程':'变招后')+' · '+l,x[m][k])))),
  overlap:table(['版本','双方都进入','仅候选进入','仅原版进入','合计'],candidates.map(k=>{
    const r=s.multi.delta[k]
    return [versions[k],...['both','candidateOnly','baselineOnly'].map(a=>d(r.overlap[a].bb100)+' ('+
      count(r.overlap[a].count)+')'),d(r.mean)]
  })),
  locked:table(metricTitles,['all','multi','post','postMulti','stable'].map(k=>deltaRow(keys[k],report.runouts.scores[k]))),
  prediction:table(['同一人相对变招时点','翻前首动作数','翻前损失变化','多人动作数','V1 多人损失','V2 多人损失','多人损失变化'],
    Object.entries({all:'全体',stable:'始终稳定的席位',before:'变招前 50 手',first20:'变招后 1–20 手',
      next30:'21–50 手',next100:'51–150 手',long:'151 手起仍在变招期',return50:'恢复原风格后 50 手'}).map(([k,l])=>{
      const {first,multi}=report.forecast.scores[k]
      return [l,count(first.n),rate(first),count(multi.n),f(multi.shared,5),f(multi.personal,5),rate(multi)]
    })),
  speed:table(['策略','决策数','P50','P99','多人 P99','最大值','超过 2,400 ms','受限 / 超时 / 回退 / ≥3 s'],
    all.map(k=>{
      const t=s.timing[k]
      return [versions[k],count(t.decisions),f(t.p50Ms),f(t.p99Ms),f(s.multiTiming[k].p99Ms),f(t.maxMs),
        t.overBudget,[t.limited,t.timeouts,t.fallbacks,t.atLeast3000Ms].join(' / ')]
    }))
}

const doc=readFileSync(path,'utf8')
let rendered=doc
for(const [id,body] of Object.entries(tables)){
  const tag='<!-- context-'+id+' -->',pieces=rendered.split(tag)
  check(pieces.length===3,'expected a pair of markers for '+id)
  rendered=pieces[0]+tag+'\n'+body+'\n'+tag+pieces[2]
}
if(op==='write')writeFileSync(path,rendered)
else check(rendered===doc,'outdated Markdown summary')
console.log('PASS',Object.keys(tables).length,'tables from the independent experiment')
