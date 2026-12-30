// Read only the public actions from the first predeclared control lane.
// Apply both observers to this common path. Never feed it back to a game.
import {join,resolve} from 'node:path'
import {pathToFileURL} from 'node:url'
import {Worker} from '../wepoker9_worker.mjs'
import {root,read,freeze,check,hashFile,sha} from '../wpk9/config.mjs'
import {blocks} from '../wpk9/run.mjs'
import {countEvents} from '../wpk9_session/controller.mjs'
import {memory} from '../wpk9_fusion/controller.mjs'
import {reader} from './controller.mjs'
import {verify as validate} from './trial.mjs'

const dir=join(root,'versions/wpk9-v2/recall'),target=join(dir,'trace.json')
const design={panel:'Moves',block:0,rot:0,hero:2,arm:'original',n:300,change:151,
  source:hashFile(import.meta.filename),counts:hashFile(join(root,'tools/wpk9_session/controller.mjs'))}
const rounded=x=>Number(x.toFixed(7))
const seatIds=[0,1,3,4,5,6,7,8]
async function trace(events){
  const learned=reader(),original=memory(),out=[]
  try{
    for(let n=0;n<events.length;++n){
      const row=events[n]
      check(Array.isArray(row)&&row.length===9&&row[2]===null&&seatIds.every(j=>
        row[j]?.length===24&&row[j].every(Number.isFinite)),'wrong public input')
      const q={op:'update',first:n,seat:2,events:[row]}
      const a=await learned.request(q),b=await original.request(q)
      check(a.completed===n+1&&b.completed===n+1&&sha(a.strength)===sha(b.strength)&&
        a.alarms===b.alarms,'different control signals')
      out.push(seatIds.map(j=>{
        const e=a.details[j],ref=b.details[j]
        check(e.resets===ref.resets&&e.age===ref.age&&
          (e.age>=10||a.strength[j]===0),'invalid change point')
        return [e.age,e.resets,rounded(a.strength[j]),...e.weights.map(rounded),
          ...e.postWeights.map(rounded),...ref.weights.map(rounded)]
      }))
    }
    return out
  }finally{learned.close();original.close()}
}
export function confirm(data,result){
  validate(result,result.inputs.smoke===true)
  check(data.format==='wpk9-temporal-trace-1'&&sha(data.design)===sha(design)&&
    data.receipt===result.records&&data.blockDigests.length===result.config.blocks&&
    sha(data.blockDigests)===result.records&&sha(data.events)===data.public&&
    data.roles.length===8&&data.roles.filter(x=>x==='switch').length===4&&
    sha(data.seats)===sha(seatIds)&&data.events.length===300&&data.readings.length===300,
    'unmatched control')
  for(const row of data.readings){
    check(row.length===8,'incomplete seat vector')
    for(const r of row)check(r.length===12&&r.every(Number.isFinite)&&r[2]>=0&&r[2]<=1&&
      r.slice(3).every(x=>x>=0&&x<=1)&&[3,6,9].every(i=>Math.abs(r[i]+r[i+1]+r[i+2]-1)<1e-6),
      'invalid temporal mixture')
  }
  return true
}
async function capture(path,smoke){
  const plan=read(join(path,'plan.json')),result=read(join(path,'result.json'))
  check(smoke||sha(result)===sha(read(join(dir,'duel.json'))),'different experiment')
  const blockDigests=[],events=[]
  let panel,session
  for(const b of blocks(path,plan)){
    blockDigests.push(sha(b))
    if(b.index)continue
    panel=b.panels.find(p=>p.label===design.panel)
    session=panel.results[design.arm].find(v=>v.rot===design.rot)
  }
  check(session.ledger.length===300&&plan.config.switch_at===150,'wrong table duration')
  const roles=seatIds.map(j=>panel.roster.byId[j])
  const judge=new Worker({binary:join(root,'build/wpk2_public'),env:{},timeoutMs:1700})
  try{
    for(const {request:{button,stack,actions}} of session.ledger){
      const observation=await judge.request({op:'complete',button,stack,actions})
      const row=countEvents(observation)
      row[2]=null
      events.push(row)
    }
  }finally{judge.close()}
  const data={format:'wpk9-temporal-trace-1',design,receipt:result.records,blockDigests,
      roles,seats:seatIds,events,public:sha(events),readings:await trace(events)}
  confirm(data,result)
  freeze(smoke?join(path,'trace.json'):target,data)
}
if(process.argv[1]&&pathToFileURL(resolve(process.argv[1])).href===import.meta.url){
  const [action,path]=process.argv.slice(2)
  if(action==='verify'||action==='replay'){
    const r=read(target)
    confirm(r,read(join(dir,'duel.json')))
    if(action==='replay')check(sha(await trace(r.events))===sha(r.readings),'control path changed')
  }else if(['capture','smoke'].includes(action)&&path)await capture(resolve(path),action==='smoke')
  else throw Error('trace.mjs capture DIR | smoke DIR | verify | replay')
  console.log('PASS control table 300 hands, 2400 pairs of attention weights')
}
