// Frozen cross-domain replay. No parameter updates from the external sample.
import {readFileSync} from 'node:fs'
import {join} from 'node:path'
import {root,read,hashFile,check,sha,freeze,sum,name} from '../wpk9/config.mjs'
import {OnlineFilter} from '../wpk9_recalibrated/mixture.mjs'
import {categorical} from '../wpk9_recalibrated/filter.mjs'
import {example} from '../wpk9_offline/train.mjs'
import {by,ids} from '../wpk9_capacity/protocol.mjs'
import {totals,average,observe} from '../wpk9_capacity/scoring.mjs'

const here=import.meta.dirname,report=join(root,'reports/wpk9-public-transfer.json')
const capacity=read(join(root,'reports/wpk9-capacity.json'))
const ranges=read(join(here,'ranges.json'))
const paths=['sample.py','score.mjs','replay.cpp','ranges.json'].map(f=>'tools/wpk9_public_study/'+f)
  .concat(['tools/wpk9_phh/extract.py','tools/wpk9_capacity/heads.mjs','tools/wpk9_capacity/scoring.mjs',
    'tools/wpk9_capacity/protocol.mjs','tools/wpk9_full/model.mjs','tools/wpk9_recalibrated/mixture.mjs',
    'tools/wpk9_recalibrated/filter.mjs','tools/wpk9_recalibrated/fit.json','tools/wpk9_offline/train.mjs',
    'src/multi_betting.cpp','include/multi/betting.hpp','versions/wpk9-v2/phh/catalog.json',
    'versions/wpk9-v2/recall/segments.json','versions/wpk9-v2/recall/next.json'])
const sources=by(paths,k=>hashFile(join(root,k)))
const plan={doi:ranges.doi,license:ranges.license,creator:ranges.creator,source:ranges.source,
  modelHash:capacity.training.runs.at(-1).hash,
  primary:'Preflop three-class NLL per eligible first action. Frozen depth 5 × 80 minus depth 2 × 20 on previous 10+ consecutive observations. Also compare the uncorrected online baseline. Descriptive external transfer, no promotion.',
  history:'Same source, stakes, date, table, physical seat, alias, advance small blind by one, 0 < gap <= 180 seconds, increasing hand number. Rejected replay resets all seats.',
  age:'Number of preceding eligible hands for that seat, including only unbroken continuations. Counts of table-days do not guarantee independent players.',
  sources}
function pool(){
  return {hands:0,rejected:0,street:[0,0,0],multi:[0,0,0],all:totals(),past10:totals(),past25:totals(),
    classes:[0,0,0],tables:new Map(),days:new Map()}
}
function get(map,k,make=totals){
  if(!map.has(k))map.set(k,make())
  return map.get(k)
}
const gap=a=>a.deep.log-a.current.log
function summary({hands,rejected,street,multi,classes,all,past10,past25,tables,days}){
  const values=[...tables.values()].map(average)
  const daily=[...days].sort(([a],[b])=>a-b).map(([day,t])=>({day,scores:average(t)}))
  return {hands,rejected,street,multi,classes,all:all.online.n?average(all):null,
    past10:past10.online.n?average(past10):null,past25:past25.online.n?average(past25):null,
    matchedTableDays:values.length,meanTableDayGap:values.length?sum(values.map(gap))/values.length:null,
    days:daily}
}
function replay(input,models){
  check(sha(models)===plan.modelHash,'changed candidate weights')
  const [raw,...lines]=input.trim().split('\n'),sample=JSON.parse(raw)
  const total=pool(),sites=new Map(),stakes=new Map()
  let group=-1,past=[],reset=true
  for(const line of lines){
    const [site,blind,date,...data]=line.split(' ')
    check(ranges.sources[site]&&Number(blind)>0&&Number(date)>0,'invalid source group')
    const pools=[total,get(sites,site,pool),get(stakes,site+'_'+blind,pool)]
    if(data[0]==='BAD'){
      reset=true
      for(const p of pools)p.rejected++
      continue
    }
    const [g,mask,sb,flop,turn,river,...events]=data.map(Number)
    check(events.length===9&&events.every(v=>Number.isInteger(v)&&v>=-1&&v<=12)&&
      mask>=0&&mask<512&&sb>=0&&sb<9&&g>=group,'bad replay')
    if(g!==group){check(!mask||reset,'memory crossed a table');group=g;reset=true}
    for(const p of pools){
      p.hands++
      for(const [i,n] of [flop,turn,river].entries()){
        p.street[i]+=Number(n>=2);p.multi[i]+=Number(n>=3)
      }
    }
    const next=events.map((v,i)=>!reset&&(mask&(1<<i))?past[i]:{n:0,f:new OnlineFilter()})
    const priors=next.map(z=>z.f.forecast(z.n+1))
    for(const [i,v] of events.entries())if(v>=0){
      const age=next[i].n,y=categorical(v),row=example(priors[i],(i+10-sb)%9,y)
      const active=[]
      for(const p of pools){
        p.classes[y]++
        active.push(p.all)
        if(age>=10)active.push(p.past10,get(p.tables,g),get(p.days,+date))
        if(age>=25)active.push(p.past25)
      }
      observe(models,row,active)
    }
    for(const [i,v] of events.entries()){
      if(v>=0)next[i].f.update(++next[i].n,v)
      else next[i]={n:0,f:new OnlineFilter()}
    }
    past=next;reset=false
  }
  const summarize=map=>Object.fromEntries([...map].map(([k,v])=>[k,summary(v)]))
  return {plan,sample,total:summary(total),sites:summarize(sites),stakes:summarize(stakes)}
}
function validate(r){
  check(sha(r.plan)===sha(plan)&&r.sample.overlap===0&&r.sample.priorDistinct===2382777,'bad source')
  const counts=Object.entries(r.sample.ranges)
  check(counts.length===Object.keys(ranges.sources).length,'missing source')
  for(const [k,c] of counts){
    const a=r.sites[k]
    check(c.files===ranges.sources[k].members.length&&c.raw>0&&(c.submitted??0)===((a?.hands??0)+(a?.rejected??0)),
      'different extraction total')
  }
  for(const p of [r.total,...Object.values(r.sites),...Object.values(r.stakes)]){
    check(p.multi.every((v,i)=>v<=p.street[i]&&p.street[i]<=p.hands)&&
      (p.all?.online.n??0)===sum(p.classes)&&sum(p.classes)<=9*p.hands,'bad hand counts')
    for(const key of ['all','past10','past25'])if(p[key])for(const id of ids){
      const x=p[key][id]
      check(x.n===p[key].online.n&&x.n<=p.all.online.n&&x.log>0&&x.brier>=x.raise+x.paid,'bad loss')
    }
    if(p.past10)for(const id of ids){
      const target=p.past10[id],n=sum(p.days.map(x=>x.scores[id].n))
      check(target.n===n&&Math.abs(sum(p.days.map(x=>x.scores[id].log*x.scores[id].n))/n-target.log)<1e-9,'bad day total')
    }
  }
  for(const entries of [r.sites,r.stakes]){
    const a=Object.values(entries)
    check(sum(a.map(x=>x.hands))===r.total.hands,'incomplete sample')
    for(const window of ['all','past10','past25'])for(const id of ids){
      const target=r.total[window][id],n=sum(a.map(x=>x[window]?.[id].n??0))
      check(n===target.n&&Math.abs(sum(a.map(x=>x[window]?x[window][id].log*x[window][id].n:0))/n-target.log)<1e-9,
        'bad group total')
    }
  }
}
const [action,folder]=process.argv.slice(2)
check(['write','check','verify'].includes(action)&&(action==='check'||name(folder)),'write|verify CapacityFit1 or check')
const result=action==='check'?read(report):replay(readFileSync(0,'utf8'),
  read(join(root,'.local/wpk2',folder,'heads-11800.json')))
validate(result)
if(action==='write')freeze(report,result)
else if(action==='verify')check(sha(result)===sha(read(report)),'score mismatch')
console.log('PASS external hand histories',result.total.hands,result.total.past10.online.n,sha(result))
