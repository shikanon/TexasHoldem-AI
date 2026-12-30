import {join,resolve} from 'node:path'
import {existsSync} from 'node:fs'
import {freeze,read,check,sha} from '../wpk9/config.mjs'
import {lock} from '../wpk9/run.mjs'
import {Worker} from '../wepoker9_worker.mjs'
import {audit,summarize,verify} from './score.mjs'
import {lane,spec,ids,ver,sources,local,play,names} from './table.mjs'

const store=join(ver,'round')
const plan=()=>({settings:spec(false),sources:sources(),host:local()})
const save=join(store,'table.json')
function compact(b){
  return b.ledger.map(h=>[h.request,h.net,h.fee,h.turns.map(x=>x.slice(0,2))])
}
async function smoke(){
  const conf=spec(true)
  const reference=lane(true),mixed=lane(),judge=new Worker()
  try{
    const control=[],real=[]
    for(const rot of ids)control.push(await play(reference,conf,0,rot))
    check(control.every(w=>sha(compact(w))===sha(compact(control[0]))),'different control history')
    const a=await audit(conf,0,control,judge,false)
    const v=summarize(conf,[a])
    const p=v.players.plain.absolute.mean
    check(names.every(k=>v.players[k].absolute.mean===p&&!v.players[k].failed&&!v.players[k].limited),
      'control rotation imbalance')
    for(const rot of ids)real.push(await play(mixed,conf,0,rot))
    check(sha(compact(real[0]))===sha(compact(await play(mixed,conf,0,0))),'seat state not reset')
    const b=await audit(conf,0,real,judge,true)
    const z=summarize(conf,[b])
    check(names.every(k=>!z.players[k].failed&&!z.players[k].limited)&&z.runs>0,'incomplete mixed session')
    const tampered=structuredClone(real)
    tampered[0].ledger[0].net[0]++
    let rejected=false
    try{await audit(conf,0,tampered,judge,false)}catch{rejected=true}
    check(rejected,'accepted a bad ledger')
    console.log('PASS nine-seat control and heterogeneous session, seat reset, accounting, altered ledger rejected',
      z.deals,z.rankedPlayerHands,z.runs,z.actions,'decisions')
  }finally{reference.close();mixed.close();judge.close()}
}

async function run(path,repeat){
  const lockout=lock(path),lanes=[],p=plan(),c=p.settings
  const judge=new Worker({timeoutMs:8000})
  const held=read(join(store,'plan.json'))
  check(sha(held.settings)===sha(c)&&sha(held.sources)===sha(p.sources),'changed model or experiment')
  try{
    if(!repeat)freeze(join(path,'protocol.json'),p)
    const locked=read(join(path,'protocol.json'))
    check(sha(locked.settings)===sha(c)&&sha(locked.sources)===sha(p.sources),'wrong schedule')
    if(!repeat)for(let t=0;t<2;++t)lanes.push(lane())
    const blocks=[]
    for(let i=0;i<c.blocks;++i){
      const file=join(path,'block-'+i+'.json'),proof=join(path,'proof-'+i+'.json')
      if(!repeat&&!existsSync(file)){
        const schedule=ids.slice(),rows=Array(9)
        await Promise.all(lanes.map(async engine=>{
          while(schedule.length){
            const rot=schedule.shift()
            rows[rot]=await play(engine,c,i,rot)
          }
        }))
        freeze(file,{protocol:sha(locked),digest:sha(rows),rows})
      }
      const data=read(file)
      check(data.protocol===sha(locked)&&data.digest===sha(data.rows),'invalid ledger')
      if(repeat||!existsSync(proof))freeze(proof,await audit(c,i,data.rows,judge,true))
      const b=read(proof)
      check(b.ledger===data.digest,'scores do not match')
      blocks.push(b)
      console.log(new Date().toISOString(),'round',i+1+'/'+c.blocks)
    }
    const report={format:'mixed-table-comparison-1',plan:locked,blocks,summary:summarize(c,blocks)}
    check(sha(p)===sha(plan()),'changed running version')
    verify(report)
    freeze(join(path,'result.json'),report)
    if(!repeat&&!existsSync(save))freeze(save,report)
  }finally{
    for(const eng of lanes)eng.close()
    judge.close()
    lockout()
  }
}
const [op,path]=process.argv.slice(2)
if(op==='plan'){
  const value=plan()
  freeze(join(store,'plan.json'),value)
  console.log('sealed',sha(value))
}else if(op==='smoke')await smoke()
else if(op==='verify')verify(read(save))
else if(['run','audit'].includes(op)&&path)await run(resolve(path),op==='audit')
else throw Error('study.mjs smoke|plan|verify|run DIRECTORY|audit DIRECTORY')
