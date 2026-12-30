// Recompute the published checkpoint tables from sealed per-block results.
// This descriptive report never changes the promotion decisions.
import {readFileSync,writeFileSync} from 'node:fs'
import {join} from 'node:path'
import {root,check,read,sum} from '../wpk9/config.mjs'
import {critical,blockMean} from '../wepoker9_rating.mjs'

const report=join(root,'reports/wpk9-experiments.md')
const csv=readFileSync(join(root,'reports/wpk9-v2.csv'),'utf8').trim().split(/\r?\n/).slice(1)
const files=new Set(csv.map(row=>row.split(',').at(-1)))
const archive=new Map()
for(const file of files){
  const data=read(join(root,'versions/wpk9-v2',file))
  archive.set(file.replace(/\.json$/,''),data)
}
const formal=[...archive].filter(([,data])=>data.decision)
const experiments=[
  ['evidence/precision','单挑全押跟弃估值','integrated'],
  ['evidence/river','河牌稳健调整','robust'],
  ['evidence/density','增加老版本席位','responsePair'],
  ['evidence/qwen','含本地语言模型的对照','mentor'],
  ['history/compare','个人历史开发','personal'],
  ['history/sessions','个人历史复测','personal'],
  ['table/sweep','翻前全桌信息','context'],
  ['table/transfer','翻前新阵容','context'],
  ['table/transfer','翻前新阵容','context','blind'],
  ['field/trial','多人底池','both'],
  ['field/trial','多人底池','both','heads'],
  ['session/controls','观察对照','actual'],
  ['session/controls','错配身份','actual','permuted'],
  ['session/controls','合并身份','actual','pooled'],
  ['fusion/pilot','渐进组合开发','active'],
  ['fusion/endurance','400 手长桌','fusion'],
  ['fusion/endurance','400 手长桌','fusion','combined'],
  ['balance/trial','加入河牌防守','balance'],
  ['pool/screen','第一代筛选','memory1'],
  ['pool/screen','第二代筛选','memory2'],
  ['pool/exam','第一代六桌复测','memory1']
]
const covered=new Set([...formal.map(([key])=>key),...experiments.map(([key])=>key)])
check(covered.size===32&&archive.size===32&&[...covered].every(k=>archive.has(k)),'checkpoint inventory')
check(csv.length===350&&sum([...archive.values()].map(t=>t.replayed))===38105640,'checkpoint total')
check(formal.length===17&&sum(formal.map(([,t])=>t.replayed))===29592000,'formal total')
const link=(k,title)=>`[${title}](../versions/wpk9-v2/${k}.json)`
const count=x=>x.toLocaleString('en-US')
const signed=(x,n=2)=>(x>0?'+':'')+x.toFixed(n)
const interval=x=>`[${signed(x.lower)}, ${signed(x.upper)}]`
const row=cells=>'| '+cells.join(' | ')+' |'

// Compare within each matching deal block first, then give each panel equal weight.
function contrast(t,a,b,panels=t.panels){
  const n=t.config.blocks
  const series=panels.map(p=>{
    const left=p.arms[a].pairedBlocks,right=p.arms[b].pairedBlocks
    check(left.length===n&&right.length===n,'incomplete blocks')
    const diff=left.map((x,i)=>x-right[i])
    check(Math.abs(sum(diff)/n-(p.arms[a].bb100-p.arms[b].bb100))<1e-7,'pairing '+a+'/'+b)
    return diff
  })
  const samples=Array.from({length:n},(_,i)=>sum(series.map(xs=>xs[i]))/series.length)
  return blockMean(samples,critical(n-1,.025))
}

const names={evidence:'静态',session:'单挑观察',combined:'全桌观察',fusion:'渐进组合',finalist:'第一代组合'}
const bases={normal:'旧搜索',current:'旧轻量',plain:'静态',heads:'单挑观察',combined:'全桌观察',fusion:'渐进组合'}
const verdicts={pass:'通过',insufficient:'证据不足',reject:'未通过'}
const acceptance=[
  '| 房规 | 候选与对照 · 记录 | 回放手数 | 标准混合 | 新阵容 | 压力桌 | 判定 |',
  '|---|---|---:|---:|---:|---:|---|'
]
for(const [k,t] of formal){
  const name=names[k.split('/')[0]],base=bases[t.config.baseline],status=verdicts[t.decision.result]
  check(name&&base&&status&&t.panels.map(p=>p.label).join()==='B,Fresh,Challenge','unexpected trial '+k)
  acceptance.push(row([t.panels[0].room,link(k,name+' 对 '+base),count(t.replayed),
    ...t.panels.map(p=>signed(p.arms.champion.delta95.mean,1)),status]))
}
const studies=[
  '| 问题 · 记录 | 策略差值 | 全组回放手数 | 等权差值 | 普通 95% 区间 |',
  '|---|---|---:|---:|---:|'
]
const seen=new Set()
for(const [k,title,a,base] of experiments){
  const t=archive.get(k), b=base??t.config.baseline
  const x=contrast(t,a,b)
  studies.push(row([link(k,title),'`'+a+' − '+b+'`',seen.has(k)?'同组':count(t.replayed),signed(x.mean),interval(x)]))
  seen.add(k)
}
const exam=archive.get('pool/exam')
const panels={B:'标准混合',Fresh:'新阵容',Challenge:'压力桌',Generations:'多代自博弈',Changing:'途中变招',Transfer:'跨类型'}
const omit=[
  '| 排除的阵容 | 该阵容的差值 | 其余五组等权差值 | 普通 95% 区间 |',
  '|---|---:|---:|---:|'
]
for(const p of exam.panels){
  check(panels[p.label]&&exam.panels.length===6,'exam lineup')
  const x=contrast(exam,'memory1','origin',exam.panels.filter(q=>q!==p))
  omit.push(row([panels[p.label],signed(p.arms.memory1.delta95.mean),signed(x.mean),interval(x)]))
}
const src=readFileSync(report,'utf8')
let md=src
for(const [tag,lines] of Object.entries({acceptance,studies,omit})){
  const start='<!-- '+tag+' -->',end='<!-- /'+tag+' -->'
  check(md.split(start).length===2&&md.split(end).length===2&&md.indexOf(start)<md.indexOf(end),'markers '+tag)
  md=md.slice(0,md.indexOf(start))+[start,...lines,end].join('\n')+md.slice(md.indexOf(end)+end.length)
}
if(process.argv[2]==='--write')writeFileSync(report,md)
else check(process.argv[2]==='--check'&&md===src,'run node tools/wpk9_v2/experiment_tables.mjs --write')
console.log('PASS',formal.length,'formal comparisons,',seen.size,'other studies,',exam.panels.length,'sensitivity checks')
