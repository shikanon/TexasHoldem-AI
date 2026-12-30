// The established round host treats its nine names as slots. They are
// remapped before dealing and again when scoring. No seat can see the map.
import {join,resolve} from 'node:path'
import {existsSync} from 'node:fs'
import {pathToFileURL} from 'node:url'
import {root,check,hashFile,read,sha,freeze,sum} from '../wpk9/config.mjs'
import {lock} from '../wpk9/run.mjs'
import {Worker} from '../wepoker9_worker.mjs'
import {spec,names,ids,sources,local,seats,play,ver} from '../wpk9_round/table.mjs'
import {audit,summarize} from '../wpk9_round/score.mjs'
import {settings} from '../wpk9_pool/controller.mjs'
import {evidence} from '../wpk9_balance/trial.mjs'
import {host,lineup} from './seat.mjs'

const file=k=>join(ver,'generations',k+'.json')
const hash=xs=>Object.fromEntries(xs.map(k=>[k,hashFile(join(root,k))]))
const map=Object.fromEntries(names.map((slot,i)=>[slot,lineup[i]]))
const actual=(c,i,j)=>seats(c,i,j).map(k=>map[k])
const configuration=smoke=>({...spec(smoke),format:'wpk9-generations-1',
  blocks:smoke?1:240,seed:smoke?1833951802:1833951899,hands:smoke?18:100,
  phase:'generation-table',lineup,baseline:'memory0',model:Object.fromEntries(lineup.map(k=>{
    const s=settings(k.endsWith('0')?'origin':k)
    return [k,{...s,fixed:k.startsWith('fixed'),river:k.startsWith('river')}]
  })),map,comparisons:36,jobs:3})
function design(smoke=false){
  return {config:configuration(smoke),sources:sources(),evidence:evidence({}).source,more:hash([
    'tools/wpk9_generations/seat.mjs','tools/wpk9_generations/study.mjs','tools/wpk9_pool/controller.mjs',
    'tools/wpk9_retry/overlay.py','versions/wpk9-v2/pool/snapshots.json','versions/wpk9-v2/finalist/design.json',
    ...['first.wph','second.wph','both2.wpk'].map(x=>'versions/wpk9-v2/pool/'+x)])}
}
const assets=()=>({runtime:local(),programs:hash(['build/wpk2_retry_fusion','build/wpk2_memory',
 'build/wpk2_balance','build/wpk2_runouts'])})
function lane(){
  const group=Object.fromEntries(lineup.map(k=>[k,host(k)])),dealer=new Worker()
  return {
    async deal(c,i,rot){
      const order=seats(c,i,rot)
      const pool=Object.fromEntries(order.map((k,seat)=>[k,{fixed:true,...group[map[k]].player(seat)}]))
      try{
        const r=await play({pool,dealer},c,i,rot)
        return {...r,actual:actual(c,i,rot)}
      }finally{for(const p of Object.values(pool))p.close()}
    },
    close(){dealer.close();for(const p of Object.values(group))p.close()}
  }
}

async function proof(c,i,rows,judge){
  for(const [rot,r] of rows.entries())
    check(sha(r.actual)===sha(actual(c,i,rot))&&new Set(r.actual).size===9,'different player schedule')
  for(const k of lineup)check(new Set(rows.map(r=>r.actual.indexOf(k))).size===9,'position bias')
  // The older score decoder recognizes static/heads/multi/table but predates
  // the river solve. Project its label for ledger replay, restoring the
  // original decision counts and original ledger digest before publication.
  const river=Object.fromEntries(names.map(k=>[k,0]))
  const view=rows.map(r=>({...r,ledger:r.ledger.map(h=>({...h,turns:h.turns.map(t=>{
    if(t[3]!=='balance')return t
    const k=r.keys[t[0]]
    check(map[k].startsWith('river'),'unplanned river solve')
    river[k]++
    const v=t.slice();v[3]='static'
    return v
  })}))}))
  const b=await audit(c,i,view,judge,true)
  const stats={}
  for(const k of names){
    const item=b.stats[k]
    if(river[k]){
      check(item.routes.static>=river[k],'missing solve count')
      item.routes.static-=river[k]
      item.routes.balance=river[k]
    }
    stats[map[k]]=item
  }
  return {...b,stats,ledger:sha(rows)}
}

function summary(c,blocks){
  const asSlots=fn=>Object.fromEntries(names.map(k=>[k,fn(k)]))
  const clean=fn=>Object.fromEntries(names.map(k=>[map[k],fn(k)]))
  const x=summarize(c,blocks.map(b=>({...b,stats:asSlots(k=>b.stats[map[k]])})))
  return {...x,ranking:x.ranking.map(k=>map[k]),leads:x.leads.map(k=>map[k]),
    players:clean(k=>({...x.players[k],pairs:clean(j=>x.players[k].pairs[j])}))}
}
export function verify(r,smoke=false){
  const d=design(smoke),c=d.config,n=c.hands*c.rotations
  check(r.format==='wpk9-generations-result-1'&&sha(d)===sha(r.plan)&&
    r.blocks.length===c.blocks&&r.total.deals===n*c.blocks&&r.total.rankedPlayerHands===9*n*c.blocks&&
    sha(summary(c,r.blocks))===sha(r.total),'different generation results')
  for(const [i,b] of r.blocks.entries()){
    check(b.index===i&&/^[0-9a-f]{64}$/.test(b.ledger)&&b.fees>=0&&b.runs>=0&&
      sum(lineup.map(k=>sum(b.stats[k].net)))===-b.fees&&Math.abs(sum(lineup.map(k=>b.stats[k].delta)))<1e-6,
      'unbalanced table')
    for(const k of lineup){
      const s=b.stats[k]
      check(s.net.length===9&&s.net.every(Number.isSafeInteger)&&s.actions===sum(Object.values(s.routes))&&
        sum(Object.values(s.ms))===s.actions&&s.vpip>=s.pfr&&s.vpip<=n&&s.showdown<=n&&
        s.limited>=0&&s.failed>=s.timeout&&s.timeout>=0&&s.early<=s.showdown,'bad counts')
      if(k.startsWith('fixed'))check(!s.routes.heads&&!s.routes.multi&&!s.routes.table,'static seat used history')
      if(!k.startsWith('river'))check(!s.routes.balance,'unexpected solver')
    }
  }
  check(sha(Object.keys(r.total.players))===sha(lineup),'mismatched players')
  for(const k of lineup){
    const p=r.total.players[k]
    if(smoke)check(!p.failed&&!p.timeout&&!p.limited&&p.maxMs<3000,'incomplete smoke seat '+k)
    else{
      if(!k.startsWith('fixed'))check(p.routes.heads>0&&p.routes.multi>0&&p.routes.table>0,'missing memory')
      if(k.startsWith('river'))check(p.routes.balance>0,'missing local defense')
    }
  }
  console.log('PASS simultaneous three-generation study',r.total.deals,r.total.actions)
}
async function run(path,smoke,repeat=false){
  const free=lock(path),d=design(smoke),c=d.config,active=[],judge=new Worker({timeoutMs:8000})
  try{
    if(!smoke)check(sha(d)===sha(read(file('plan'))),'changed league')
    const code=assets(),held={protocol:sha(d),code}
    const id=join(path,'plan.json')
    if(!repeat)freeze(id,held)
    const meta=read(id)
    check(meta.protocol===sha(d),'wrong experiment')
    if(!repeat)for(let i=0;i<c.jobs;i++)active.push(lane())
    const blocks=[]
    for(let i=0;i<c.blocks;i++){
      const save=join(path,'block-'+i+'.json'),out=join(path,'proof-'+i+'.json')
      if(!repeat&&!existsSync(save)){
        const queue=ids.slice(),rows=Array(9)
        await Promise.all(active.map(async a=>{
          while(queue.length){
            const rot=queue.shift()
            rows[rot]=await a.deal(c,i,rot)
          }
        }))
        freeze(save,{protocol:sha(meta),digest:sha(rows),rows})
      }
      const data=read(save)
      check(data.protocol===sha(meta)&&data.digest===sha(data.rows),'altered record')
      if(repeat||!existsSync(out))freeze(out,await proof(c,i,data.rows,judge))
      const b=read(out)
      check(b.ledger===data.digest,'altered score')
      blocks.push(b)
      console.log(new Date().toISOString(),'generations',(i+1)+'/'+c.blocks)
    }
    const report={format:'wpk9-generations-result-1',plan:d,host:meta.code,blocks,total:summary(c,blocks)}
    check(sha(code)===sha(assets()),'different runtime at completion')
    verify(report,smoke)
    freeze(join(path,'result.json'),report)
    if(!smoke)freeze(file('table'),report)
  }finally{
    for(const a of active)a.close()
    judge.close();free()
  }
}
if(process.argv[1]&&pathToFileURL(resolve(process.argv[1])).href===import.meta.url){
  const [op,path]=process.argv.slice(2)
  if(op==='plan')freeze(file('plan'),design())
  else if(op==='verify')verify(read(file('table')))
  else if(path&&['smoke','run','audit'].includes(op))await run(resolve(path),op==='smoke',op==='audit')
  else throw Error('study.mjs plan | smoke DIR | run DIR | audit DIR | verify')
}
