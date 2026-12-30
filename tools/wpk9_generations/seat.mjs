// All nine combinations of three generations with three responses. The
// ranges and search parameters are identical between practice and study.
import {engines,seatPlayer} from '../wpk9_pool/controller.mjs'
import {solver,balancedSeat} from '../wpk9_balance/controller.mjs'
import {memory,policies} from '../wpk9_fusion/controller.mjs'
import {seatAgent} from '../wpk9_combined/controller.mjs'
export const lineup=Object.freeze(['fixed0','memory0','river0','fixed1','memory1','river1',
  'fixed2','memory2','river2'])
export function arrange(k='river2'){
  if(!lineup.includes(k))throw Error('unrecognized generation')
  const index=lineup.indexOf(k)
  return [...lineup.slice(index),...lineup.slice(0,index)]
}
export function host(id){
  if(!lineup.includes(id))throw Error('unexpected generation')
  const core=engines(id.endsWith('0')?'origin':id)
  const tree=id==='river0'?solver():null
  const reader=id==='river0'?memory():null
  let current=null
  return {
    player(seat){
      if(current)throw Error('unreleased generation seat')
      if(id==='fixed0')current=seatAgent(seat,{mode:'plain',request(q){
        return core.decision.request({...q,op:'fusion',policy:policies.indexOf(core.cfg.response),
          counts:Array.from({length:9},()=>Array(24).fill(0)),trust:Array(9).fill(0),completed:0})
      }})
      else if(id==='river0')current=balancedSeat(seat,{decision:core.decision,tree},reader,'balance',core.cfg.response)
      else current=seatPlayer(seat,core.id,core)
      const p=current
      return {decide:p.decide,observe:p.observe,stats:p.stats,close(){
        if(current===p){p.close();current=null}
      }}
    },
    close(){current?.close();current=null;core.close();reader?.close();tree?.close()}
  }
}
