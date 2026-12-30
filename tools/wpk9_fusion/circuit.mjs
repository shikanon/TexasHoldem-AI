// Ten policies, nine occupied seats. Each strategy sits out exactly
// 18 independent blocks. Compare two policies only in the 144 blocks
// where both were physically present. No rating enters selection.
import {join,resolve} from 'node:path'
import {existsSync} from 'node:fs'
import {read,freeze,check,sha,hashFile,sum} from '../wpk9/config.mjs'
import {lock} from '../wpk9/run.mjs'
import {Worker} from '../wepoker9_worker.mjs'
import {critical,blockMean} from '../wepoker9_rating.mjs'
import {audit} from '../wpk9_round/score.mjs'
import {lane,spec,ids,sources,local,play,names,seats} from '../wpk9_round/table.mjs'
import {engineFusion,memory,fusedSeat} from './controller.mjs'
import {components,dir,selectedResponse} from './pilot.mjs'

const entries=[...names,'fusion']
const schedule=(i)=>entries[i%entries.length]
const planFile=join(dir,'circuit.plan.json'),save=join(dir,'circuit.json')
const settings=smoke=>({...spec(smoke),format:'wpk2-circuit-1',lineup:entries,
  phase:'ten-policies',seed:smoke?172552981:172552960,
  blocks:smoke?2:180,hands:smoke?15:100,comparisons:45})
const contract=()=>({settings:settings(false),code:hashFile(import.meta.filename),
  legacy:sources(),source:components(false).source,pilot:hashFile(join(dir,'pilot.plan.json'))})
const name=(omit,k)=>omit===k?'fusion':k
function runtime(){
  const stable=lane(),solver=engineFusion(),reader=memory()
  return {
    async deal(c,i,rot,mode){
      const omit=schedule(i),order=seats(c,i,rot)
      // A slot is used only to compute the seating. Save actual names
      // together with each physical rotation for independent reconstruction.
      const pool={...stable.pool}
      if(omit!=='fusion'){
        const idx=order.indexOf(omit)
        check(idx>=0,'missing designated slot')
        pool[omit]={fixed:true,...fusedSeat(idx,solver,reader,mode)}
      }
      const row=await play({pool,dealer:stable.dealer},c,i,rot)
      row.actual=order.map(k=>name(omit,k))
      row.omit=omit
      return row
    },
    close(){stable.close();solver.close();reader.close()}
  }
}
async function proof(c,i,rows,judge){
  const omit=schedule(i)
  for(const [rot,r] of rows.entries()){
    check(omit===r.omit&&sha(r.actual)===sha(seats(c,i,rot).map(k=>name(omit,k)))&&
      !r.actual.includes(omit)&&new Set(r.actual).size===9,'different opponents')
  }
  for(const k of entries)if(k!==omit)
    check(new Set(rows.map(r=>r.actual.indexOf(k))).size===9,'incomplete rotation')
  const b=await audit(c,i,rows,judge,true)
  const stats=Object.fromEntries(names.map(k=>[name(omit,k),b.stats[k]]))
  return {...b,omit,stats}
}
function pair(a,b,blocks,c){
  const common=blocks.filter(x=>x.omit!==a&&x.omit!==b)
  const t=common.length>1?critical(common.length-1,.025):null
  const s=common.length>1?critical(common.length-1,.025/c.comparisons):null
  const unit=100/(6*c.hands*9)
  const observed=common.map(x=>(sum(x.stats[a].net)-sum(x.stats[b].net))*unit)
  const adjusted=common.map((x,i)=>observed[i]+(x.stats[a].delta-x.stats[b].delta)*unit)
  return {opponent:b,blocks:common.length,raw:blockMean(observed,t),
    joint:blockMean(observed,s),adjusted:blockMean(adjusted,t)}
}
function summarize(c,blocks){
  const N=c.hands*9
  let actions=0,failures=0
  const players=Object.fromEntries(entries.map(k=>{
    const x=blocks.filter(b=>b.omit!==k).map(b=>b.stats[k])
    const aggregate=key=>sum(x.map(y=>y[key]))
    const n=x.length,values=x.map(y=>sum(y.net)*100/(6*N))
    const conditional=values.map((v,i)=>v+x[i].delta*100/(6*N))
    const t=critical(n-1,.025),count=aggregate('actions'),ms={}
    actions+=count
    failures+=aggregate('limited')+aggregate('failed')
    for(const y of x)for(const [key,v] of Object.entries(y.ms))ms[key]=(ms[key]??0)+v
    let left=.95*count,p95
    for(const r of Object.keys(ms).map(Number).sort((a,b)=>a-b)){
      left-=ms[r]
      if(left<=0){p95=r;break}
    }
    const net=x.flatMap(y=>y.net).sort((a,b)=>a-b),m=net.length*.05
    const es5=-sum(net.map((a,i)=>a*Math.min(1,Math.max(0,m-i))))/(6*m)
    const against=entries.filter(id=>id!==k).map(id=>pair(k,id,blocks,c))
    return [k,{n,hands:n*N,absolute:blockMean(values,t),adjusted:blockMean(conditional,t),
      es5,p95,max:Math.max(...x.map(y=>y.maxUs))/1000,count,
      fallback:aggregate('failed'),timeouts:aggregate('timeout'),limited:aggregate('limited'),
      vpip:aggregate('vpip')/(n*N),pfr:aggregate('pfr')/(n*N),against}]
  }))
  const ranking=entries.slice().sort((a,b)=>players[b].absolute.mean-players[a].absolute.mean)
  const fees=sum(blocks.map(b=>b.fees)),deals=N*blocks.length
  return {deals,seats:deals*9,actions,failures,fees,feePerSeat:fees*100/(6*deals*9),
    runs:sum(blocks.map(b=>b.runs)),ranking,players}
}
function verify(r){
  const c=settings(false),d=r.summary
  check(sha(r.protocol.plan)===sha(contract())&&r.protocol.mode===selectedResponse()&&
    r.blocks.length===c.blocks&&sha(d)===sha(summarize(c,r.blocks)),'changed tournament')
  for(const [i,b] of r.blocks.entries()){
    const x=Object.values(b.stats)
    check(b.index===i&&b.omit===schedule(i)&&!Object.hasOwn(b.stats,b.omit)&&x.length===9&&
      x.every(z=>z.net.length===9&&z.net.every(Number.isSafeInteger)&&
        sum(Object.values(z.ms))===z.actions&&sum(Object.values(z.routes))===z.actions)&&
      sum(x.map(y=>sum(y.net)))===-b.fees&&Math.abs(sum(x.map(y=>y.delta)))<1.e-6,
      'unbalanced league')
  }
  check(d.deals===162000&&d.seats===1458000&&entries.every(k=>{
    const a=d.players[k]
    return a.n===162&&a.hands===145800&&a.against.every(p=>p.blocks===144)
  }),'unbalanced matchups')
  console.log('PASS balanced table',d.deals,d.seats,d.actions,d.failures,d.ranking.join(' '))
}

async function run(out,smoke,auditOnly=false){
  const free=lock(out),sessions=[],judge=new Worker({timeoutMs:8000})
  try{
    const c=settings(smoke)
    const candidate={plan:contract(),mode:smoke?'active':selectedResponse(),
      binaries:components().binary,host:local()}
    if(!smoke)check(sha(read(planFile))===sha(candidate.plan),'different design')
    const path=join(out,'protocol.json')
    if(!auditOnly)freeze(path,candidate)
    const p=read(path)
    check(sha(p.plan)===sha(candidate.plan)&&p.mode===candidate.mode,'changed model or code')
    if(!auditOnly)for(let i=0;i<(smoke?1:2);i++)sessions.push(runtime())
    const blocks=[]
    for(let i=0;i<c.blocks;i++){
      const file=join(out,'block-'+i+'.json'),receipt=join(out,'audit-'+i+'.json')
      if(!existsSync(file)&&!auditOnly){
        const rows=[],queue=ids.slice()
        await Promise.all(sessions.map(async s=>{
          while(queue.length){
            const rot=queue.shift()
            rows[rot]=await s.deal(c,i,rot,p.mode)
          }
        }))
        freeze(file,{rows,digest:sha(rows),protocol:sha(p)})
      }
      const data=read(file)
      check(data.digest===sha(data.rows)&&data.protocol===sha(p),'changed rows')
      if(!existsSync(receipt)||auditOnly)freeze(receipt,await proof(c,i,data.rows,judge))
      const b=read(receipt)
      check(b.ledger===data.digest&&b.omit===schedule(i),'changed blocks')
      blocks.push(b)
      console.log(new Date().toISOString(),'circuit',(i+1)+'/'+c.blocks)
    }
    if(smoke){
      check(blocks.every(b=>b.stats.fusion&&Object.values(b.stats).every(q=>!q.failed&&!q.limited)),
        'incomplete smoke test')
      console.log('PASS replaced two different seats and rotated',c.blocks*9*c.hands,'deals')
    }else{
      check(sha(contract())===sha(p.plan),'changed sources')
      const report={protocol:p,blocks,summary:summarize(c,blocks)}
      verify(report)
      freeze(join(out,'circuit.json'),report)
      if(!auditOnly)freeze(save,report)
    }
  }finally{for(const s of sessions)s.close();judge.close();free()}
}
const [op,path]=process.argv.slice(2)
if(op==='plan')freeze(planFile,contract())
else if(op==='verify')verify(read(save))
else if(['smoke','run','audit'].includes(op)&&path)await run(resolve(path),op==='smoke',op==='audit')
else throw Error('circuit.mjs plan | smoke DIR | run DIR | audit DIR | verify')
