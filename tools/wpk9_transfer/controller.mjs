// A synthetic test harness for resuming an anonymous, closed practice
// session. No seat features depend on post-resume outcomes or private cards.
import {join} from 'node:path'
import {Worker} from '../wepoker9_worker.mjs'
import {root,check,sum} from '../wpk9/config.mjs'
import {engines} from '../wpk9_pool/controller.mjs'
import {memory} from '../wpk9_fusion/controller.mjs'
import {balancedSeat} from '../wpk9_balance/controller.mjs'

export const first=['blind','live']
export const later=['empty','aligned','mismatch','frozen','stale']
export const opponents=seat=>Array.from({length:8},(_,i)=>(seat+1+i)%9)
export function shift(row,seat,offset){
  check(row.length===9&&row[seat]===null&&Number.isInteger(offset)&&offset>=0&&offset<8,'invalid history')
  const out=Array(9).fill(null),ids=opponents(seat)
  for(const [i,s] of ids.entries()){
    const prior=row[ids[(i+offset)%8]]
    check(prior?.length===24&&prior.every(Number.isFinite),'missing public counts')
    out[s]=prior
  }
  return out
}
export function mapping(mode,offset){
  check([...first,...later].includes(mode)&&[0,3].includes(offset),'unexpected comparison')
  return ['aligned','frozen'].includes(mode)?offset:
    ['mismatch','stale'].includes(mode)?(offset+5)%8:0
}

// The ordinary request uses the original reader. A fixed-history control
// uses the same state on every later hand. The first session is the only
// place where seats can be remapped.
export function project(reader,seat,n,mode,offset){
  const locked=['frozen','stale'].includes(mode)
  const turns=mapping(mode,offset)
  const measured={prior:0,at20:0,at50:0,at90:0,resetsPrior:0,resetsLater:0}
  let position=0,last,started=false
  check(n===0?[...first,'empty'].includes(mode):n===100&&mode!=='empty'&&later.includes(mode),
    'mismatched resume mode')
  return {
    measured,
    async request(q){
      check(q.first===position&&q.seat===seat&&q.op==='update'&&q.events.length>0,'invalid public sequence')
      let rows=q.events
      if(position<n){
        const events=rows.slice(0,n-position).map(x=>shift(x,seat,turns))
        last=await reader.request({...q,events})
        position+=events.length
        rows=rows.slice(events.length)
        if(position===n){
          measured.prior=sum(last.strength)/8
          measured.resetsPrior=last.alarms
          started=true
        }
      }
      if(rows.length){
        if(locked){
          check(started,'uninitialized frozen history')
          last={...last,completed:position+rows.length}
        }else last=await reader.request({...q,first:position,events:rows})
        position+=rows.length
      }
      if(mode==='blind'){
        last={...last,counts:last.counts.map(row=>row.map(()=>0)),strength:Array(9).fill(0)}
      }
      check(last.completed===position,'reader skipped a hand')
      if([20,50,90].includes(position-n))measured['at'+(position-n)]=sum(last.strength)/8
      measured.resetsLater=last.alarms-measured.resetsPrior
      return last
    }
  }
}

export function lane(id){
  const processes=engines(id),reader=memory(),cfg=processes.cfg
  const publicOnly=new Worker({binary:join(root,'build/wpk2_public'),env:{},timeoutMs:1300})
  let active
  return {
    primary:{decide:(q,l)=>active.decide(q,l)},
    async history(lines){
      const receipts=[]
      for(const {button,stack,actions} of lines){
        const {bb,saw_flop,live,actions:events}=await publicOnly.request({op:'complete',button,stack,actions})
        receipts.push({button,bb,saw_flop,live,actions:events,sequence:receipts.length+1})
      }
      return receipts
    },
    session(mode,seat,archive=[],offset=0){
      check(!active,'overlapping continuations')
      const prior=mode==='empty'?[]:archive
      const adapter=project(reader,seat,prior.length,mode,offset)
      const p=balancedSeat(seat,processes,adapter,cfg.river?'balance':'fusion',cfg.response)
      active=p
      for(const receipt of prior)p.observe(receipt)
      let index=0
      return {
        observe(x){
          check(x.sequence===index+1,'out of order')
          p.observe({...x,sequence:prior.length+x.sequence});index++
        },
        stats(){
          const s=p.stats()
          check(s.hands===prior.length+index,'missed receipts')
          s.hands=index
          s.signals.transfer={...adapter.measured,archived:prior.length,tables:1}
          return s
        },
        async decide({q,base,sequence}){
          check(active===p&&q.seat===seat&&base.actor===seat&&sequence===index+1,'unpaired observation')
          return {action:base.action}
        },
        close(){p.close();active=null}
      }
    },
    close(){active?.close();publicOnly.close();reader.close();processes.close()}
  }
}
