import {join} from 'node:path'
import {readFileSync,writeFileSync} from 'node:fs'
import {read,root,check} from '../wpk9/config.mjs'
import {validate} from './report.mjs'
const r=read(join(root,'reports/wpk9-guard-match.json'))
validate(r)
const drift=read(join(root,'reports/wpk9-guard-drift.json')).panels
const {result:{scores:s,guard},audit,replay}=r
const path=join(root,'reports/wpk9-guard.md')
const op=process.argv[2]??'check'
check(['write','check'].includes(op),'write|check')
const num=x=>x.toLocaleString('en-US')
const f=(x,n=2)=>Number.isFinite(x)?x.toFixed(n).replace('-','−'):'—'
const d=(x,n=2)=>(x>0?'+':'')+f(x,n)
const pct=x=>f(100*x,3)+'%'
const span=x=>x.lower===null?'无组间变异':'['+d(x.lower)+', '+d(x.upper)+']'
const ci=x=>d(x.mean)+' '+span(x)
const signs=x=>[x.wins,x.losses,x.ties].join(' / ')
const table=(cols,rows)=>{
  check(rows.every(r=>r.length===cols.length),'missing table value')
  return [cols,cols.map((_,i)=>i?'---:':'---'),...rows].map(r=>'| '+r.join(' | ')+' |').join('\n')
}
const names={active:'原渐进组合',v2:'V2',v4:'V4'}
const panels={Abrupt:'突变',Gradual:'渐变',Return:'反转再恢复',Stable:'稳定'}
const fields={all:'全程',multi:'多人贡献',post:'变招后',postMulti:'变招后多人贡献',stable:'稳定桌'}
const windows={early:'201–250',mid:'251–350',late:'351–500'}
const row=(name,m)=>[name,ci(m.delta.v4),signs(m.delta.v4),ci(m.delta.v2)]
const tables={
  main:table(['V4 减原版','差值','两项同时 95% 区间','胜 / 负 / 平组','去掉任一组后的均值范围'],
    ['multi','post'].map(k=>{
      const v=s[k].delta.v4
      return [fields[k],d(v.mean),span(v.simultaneous95),signs(v),d(v.leaveOneOut.min)+' 至 '+d(v.leaveOneOut.max)]
    })),
  level:table(['策略',...Object.values(fields),'多人翻牌手数','最差 5% 场均净额¹'],
    Object.entries(names).map(([k,label])=>[label,...Object.keys(fields).map(t=>d(s[t].arms[k].bb100)),
      num(s.multi.arms[k].included),d(-s.all.arms[k].es5LossBB)])),
  slices:table(['范围','V4 减原版','V4 胜 / 负 / 平组','V2 减原版'],[
    row('全程',s.all),row('稳定桌',s.stable),row('变招后多人贡献',s.postMulti),
    ...Object.entries(panels).filter(([k])=>k!=='Stable').map(([k,label])=>row(label+'桌 201–500',s.panels[k].post)),
    ...Object.entries(windows).map(([k,l])=>row('三桌 '+l,s.windows[k]))]),
  speed:table(['渐变相对突变的优势差','V4','V2'],['post','postMulti','early','mid','late'].map(k=>
    [fields[k]??windows[k],ci(audit.speed[k].v4),ci(audit.speed[k].v2)])),
  pots:table(['多人底池','V4 全程','V4 变招后','V2 变招后'],Object.entries({
      three:'恰好三人',fourPlus:'四人及以上',opportunity:'本席有多人决策',noOpportunity:'本席无多人决策'
    }).map(([k,l])=>[l,ci(audit.contributions.multi[k].delta.v4),ci(audit.contributions.postMulti[k].delta.v4),
      ci(audit.contributions.postMulti[k].delta.v2)])),
  triggers:table(['桌型','多人决策','尝试评估','通过','改动动作','复核异常','出现路径分歧的场数'],
    Object.entries(panels).map(([k,label])=>{
      const a=guard[k],t=a.stages.multi
      return [label,...[t.decisions,t.attempted,t.accepted,t.moved,t.errors].map(num),a.distinct+' / 40']
    })),
  change:table(['变招席平均信号','前 50 手¹','变后 1–20 手','21–50 手','51–120 手','121–150 手','151–170 手','201–300 手'],
    Object.entries(panels).map(([k,l])=>[l,...['pre','first20','next30','ramp','plateau','return20','late'].map(w=>
      pct(drift[k][w][k==='Stable'?'steady':'changing'].signal))])),
  reprice:table(['范围','原始差值','提前摊牌按期望结算后的差值'],
    Object.entries(fields).map(([k,l])=>[l,ci(s[k].delta.v4),ci(replay.conditional[k].delta.v4)])),
  first:table(['计入范围','手数','全程净差贡献','按提前摊牌期望结算'],['first','later'].map((k,i)=>{
    const a=replay.effect[k]
    return [i?'分歧手以后':'各场首次分歧手',num(a.hands),ci(a.observed),ci(a.conditional)]
  })),
  speedMs:table(['策略','决策数','P50','P99','多人 P99','最大值','超过预算','受限 / 超时 / 回退 / ≥3 s'],
    Object.entries(names).map(([id,label])=>{
      const t=s.timing[id]
      return [label,num(t.decisions),f(t.p50Ms),f(t.p99Ms),f(s.multiTiming[id].p99Ms),f(t.maxMs),
        t.overBudget,[t.limited,t.timeouts,t.fallbacks,t.atLeast3000Ms].join(' / ')]
    }))
}
const doc=readFileSync(path,'utf8')
let text=doc
for(const [k,t] of Object.entries(tables)){
  const tag='<!-- guard-'+k+' -->',parts=text.split(tag)
  check(parts.length===3,'expected a pair of markers for '+k)
  text=parts[0]+tag+'\n'+t+'\n'+tag+parts[2]
}
if(op==='write')writeFileSync(path,text)
else check(doc===text,'changed published numbers')
console.log('PASS',Object.keys(tables).length,'guard tables')
