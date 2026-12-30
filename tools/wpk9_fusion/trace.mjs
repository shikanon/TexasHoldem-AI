// A fixed river query is replayed after each public update. Probes do
// not enter the history. Seats are anonymous. No private cards or payoffs
// from the long sessions are needed to update or display the tracker.
import {join,resolve} from 'node:path'
import {Worker} from '../wepoker9_worker.mjs'
import {check,read,freeze,hashFile,sha,root,sum} from '../wpk9/config.mjs'
import {blocks} from '../wpk9/run.mjs'
import {rules,snapshot} from '../wpk9_v2/engine.mjs'
import {countEvents} from '../wpk9_session/controller.mjs'
import {memory,engineFusion,policies} from './controller.mjs'
import {dir,selectedResponse} from './pilot.mjs'

const file=join(dir,'trace.json')
const hands=['KsJc','KdTd','9h9d','AhAd']
const board='Kh8d3s2cQd'
const design={source:hashFile(import.meta.filename),block:0,rotation:0,label:'Moves',probe:4,
  seed:91827557,board,hands}
function question(a,hole){
  const actions=[[3,'f'],[a,'r18'],[5,'f'],[6,'f'],[7,'f'],[8,'f'],[0,'f'],[1,'f'],[2,'c'],
    [2,'x'],[a,'r24'],[2,'c'],[2,'x'],[a,'r64'],[2,'c'],[2,'x'],[a,'r192']]
  const q=snapshot({...rules[0],seat:2,actions,button:0,hole,board,seed:design.seed,stack:Array(9).fill(600)})
  delete q.continuation
  return q
}
const zero=()=>Array(9).fill(0)
function empty(){
  return {completed:0,alarms:0,strength:zero(),counts:zero().map(()=>Array(24).fill(0)),
    details:zero().map(()=>({resets:0,age:0,gain:0,weights:[1/3,1/3,1/3]}))}
}
function summarize(groups){
  return Object.fromEntries(['changed','steady'].map(k=>{
    const all=groups.flatMap(t=>t[k])
    const early=all.filter(x=>x.before).length
    const hit=all.filter(x=>x.during).length
    const delays=all.flatMap(x=>x.during?[x.during]:[]).sort((a,b)=>a-b)
    return [k,{cases:all.length,early,hit,in20:delays.filter(v=>v<=20).length,
      median:delays.length?delays[Math.floor((delays.length-1)/2)]:null}]
  }))
}
async function capture(path,smoke){
  const c=read(join(path,'plan.json')),policy=c.extension.map.fusion,checks=[],groups=[]
  const ledger=read(join(path,'result.json'))
  check(ledger.config.switch_at===200&&ledger.config.hands===400&&ledger.verified===ledger.replayed&&
    (smoke||sha(ledger)===sha(read(join(dir,'endurance.json')))),'unconfirmed history')
  const judge=new Worker({binary:join(root,'build/wpk2_public'),timeoutMs:1500})
  const mem=memory(),solver=engineFusion()
  const trace=[]
  try{
    for(const b of blocks(path,c)){
      checks.push(sha(b))
      const p=b.panels.find(t=>t.label===design.label),v=p.results.fusion.find(x=>x.rot===0)
      const tracked=Object.entries(p.roster.byId).map(([seat,style])=>({id:+seat,changed:style==='switch',
        before:0,during:0}))
      check(tracked.length===8&&tracked.filter(x=>x.changed).length===4&&v.ledger.length===400,'different switch design')
      if(!b.index)check(p.roster.byId[design.probe]==='switch','different fixed probe')
      let status=empty(),calls=0,seen=0
      for(let n=0;n<=400;n++){
        check(n===status.completed,'stale tracker')
        if(!b.index){
          const seat=design.probe,a=status.details[seat],rows={}
          for(const hole of hands){
            const q=question(seat,hole)
            const r=await solver.request({...q,op:'fusion',completed:n,policy:policies.indexOf(policy),
              counts:status.counts,trust:status.strength})
            check(!r.limited&&r.actor===2&&r.fusion.tv<=r.fusion.tvBudget+1.e-6&&
              r.fusion.cost<=r.fusion.costBudget+1.e-5,'uncertain probe')
            const {reference,response,confidence,weight,protected:limited,tv}=r.fusion
            rows[hole]={prob:r.prob,reference,response,confidence,weight,capped:limited,tv,actions:r.actions}
          }
          trace.push({n,age:a.age,resets:a.resets,trust:status.strength[seat],weights:a.weights,
            gain:a.gain,seen,calls,rows})
        }
        if(n===400)break
        const {button,stack,actions}=v.ledger[n].request
        const publicData=await judge.request({op:'complete',button,stack,actions})
        const obs=countEvents(publicData)
        obs[2]=null
        seen+=obs[design.probe][0];calls+=obs[design.probe][1]
        const after=await mem.request({op:'update',first:n,seat:2,events:[obs]})
        for(const x of tracked)if(after.details[x.id].resets>status.details[x.id].resets){
          if(n>=160&&n<200&&!x.before)x.before=n-159
          if(n>=200&&n<240&&!x.during)x.during=n-199
        }
        status=after
      }
      groups.push({changed:tracked.filter(x=>x.changed),steady:tracked.filter(x=>!x.changed)})
    }
  }finally{mem.close();solver.close();judge.close()}
  check(sha(checks)===ledger.records,'different games')
  return {format:'wpk2-prequential-trace-1',design,records:ledger.records,policy,groups,
    summary:summarize(groups),trace}
}
function verify(r,smoke=false){
  check(sha(r.design)===sha(design)&&r.format==='wpk2-prequential-trace-1'&&r.trace.length===401&&
    sha(r.summary)===sha(summarize(r.groups))&&(smoke||r.policy===selectedResponse()&&
      r.records===read(join(dir,'endurance.json')).records&&r.groups.length===32),'wrong trace')
  for(const [i,t] of r.trace.entries()){
    const prev=r.trace[i-1]
    check(t.n===i&&t.seen<=i&&t.calls<=t.seen&&t.trust>=0&&t.trust<=1&&Math.abs(sum(t.weights)-1)<1e-6&&
      (i===0||t.age===(t.resets>prev.resets?0:prev.age+1))&&(t.age>=10||!t.trust),'stale counts')
    for(const k of hands){
      const a=t.rows[k]
      check(sha(a.reference)===sha(r.trace[0].rows[k].reference)&&sha(a.actions)===sha(r.trace[0].rows[k].actions)&&
        Math.abs(a.confidence-t.trust)<1e-12&&a.weight<=t.trust+1e-7&&a.weight>=0&&
        Math.abs(sum(a.prob)-1)<1e-6&&a.prob.every((v,j)=>v>=0&&
          Math.abs(v-a.reference[j]*(1-a.weight)-a.response[j]*a.weight)<1e-6),
        'probability mismatch at step '+i)
    }
  }
  console.log('PASS',r.trace.length*hands.length,'fixed river probes',r.summary)
}

const [op,path]=process.argv.slice(2)
if(op==='verify')verify(read(file))
else if(path&&['capture','smoke'].includes(op)){
  const data=await capture(resolve(path),op==='smoke')
  verify(data,op==='smoke')
  freeze(op==='smoke'?join(resolve(path),'trace.json'):file,data)
}else throw Error('trace.mjs capture DIR | smoke DIR | verify')
