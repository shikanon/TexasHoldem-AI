// One active expert per hand. Both consume the same private view, prior
// public observations, blend limits, retry code and model time allowance.
import {fileURLToPath} from 'node:url'
import {readFileSync} from 'node:fs'
import {execFileSync} from 'node:child_process'
import {createHash} from 'node:crypto'
import {engines,selected} from '../wpk9_pool/controller.mjs'
import {memory,fusedSeat} from '../wpk9_fusion/controller.mjs'
import {currentMode} from '../wpk9_fusion/runtime.mjs'
import {engine,seatAgent} from '../wpk9_combined/controller.mjs'
import {reader} from './reader.mjs'

export const expected='a6afd71caadebeb76f808a172bbddf918772b415dfddda0bb153234e1fd3767b'
function check(b){if(!b)throw Error('invalid expert state')}
export function experts(){
  const data=readFileSync(new URL('../../versions/wpk9-v2/selector/weights.json',import.meta.url))
  check(createHash('sha256').update(data).digest('hex')===expected&&selected('memory')==='memory1')
  const {models}=JSON.parse(data)
  execFileSync(fileURLToPath(new URL('../../build/wpk2_memory',import.meta.url)),[],
    {env:{},stdio:'ignore',timeout:2500})
  const a=engines('origin'),b=engines('memory1')
  return {models,origin:a.decision,memory1:b.decision,close(){a.close();b.close()}}
}

function seatController(seat,pair,history){
  const learner=reader(seat,pair.models)
  const totals={hands:0,special:0,early:0,changes:0,first:0,entered:0,score:0,decisions:0}
  let last='origin'
  const proxy=fusedSeat(seat,{async request(q){
    const s=learner.state
    check(s.hands===q.completed&&q.seat===seat&&q.trust[seat]===0&&
      (s.expert==='origin'||q.completed>=11))
    const r=await pair[s.expert].request(q)
    r.fusion.selector=s
    if(s.expert==='memory1')totals.decisions++
    return r
  }},history,currentMode())
  return {decide:proxy.decide,
    async analyze(q){
      const {action,actions,prob,initial,known,limited,route,iterations,fusion,fallback}=await proxy.analyze(q)
      return {mode:'selector',action,actions,prob,initial,known,limited,route,iterations,fusion,fallback}
    },
    observe(receipt){
      const prev=learner.state
      proxy.observe(receipt)
      learner.observe(receipt)
      totals.hands++
      totals.score+=prev.hands>=10?prev.score:0
      if(prev.expert!==last)totals.changes++
      last=prev.expert
      if(last==='memory1'){
        totals.special++
        if(totals.hands<=11)totals.early++
        if(!totals.entered){totals.first=totals.hands;totals.entered=1}
      }
    },
    stats(){
      const a=proxy.stats()
      a.signals.selector={...totals}
      return a
    },
    close(){proxy.close()}}
}
export function seatPlayer(seat,shared=null){
  const core=shared??experts(),history=memory(),a=seatController(seat,core,history)
  return {...a,close(){a.close();history.close();if(!shared)core.close()}}
}
export function lane(){
  const pair=experts(),history=memory(),fixed=engine('full')
  let current=null
  return {primary:{decide:(q,l)=>current.decide(q,l)},
    session(id,seat){
      check(!current&&['origin','memory1','full','selector'].includes(id))
      const p=id==='full'?seatAgent(seat,fixed):id==='selector'?seatController(seat,pair,history):
        fusedSeat(seat,pair[id],history,currentMode())
      current=p
      let first=1
      return {observe(x){p.observe(x);first++},stats:p.stats,
        async decide({q,base,sequence}){
          check(q.seat===seat&&p===current&&base.actor===seat&&sequence===first)
          return {action:base.action}
        },close(){current=null;p.close()}}
    },close(){current?.close();history.close();fixed.close();pair.close()}}
}
