// Optional anonymous, table-local observation. The counts are updated once
// after settlement, never from the current hand or from private cards.
import {join} from 'node:path'
import {Worker,decisionInput} from '../wepoker9_worker.mjs'
import {observations} from '../wepoker9_stats.mjs'
import {valid} from '../wpk9/play.mjs'
import {root,check,read,hashFile} from '../wpk9/config.mjs'
import {roomOf} from '../wpk9_v2/engine.mjs'

function blank(){return Array(24).fill(0)}
export function countEvents({button,bb,actions,live,saw_flop}){
  const events=Array.from(actions,({seat,street,action,pot,bet,call,to_call,can_raise})=>
    ({seat,street,action,pot,bet,call,to_call,can_raise}))
  check(bb===6,'different game')
  observations({button,bb,actions:events,live:Array.from(live),saw_flop})
  const now=Array.from({length:9},blank)
  let raised=false,limp=false
  for(const {seat,street,call,action,bet,pot} of events){
    const values=now[seat]
    const add=(j,v)=>{values[2*j]++;values[2*j+1]+=Number(v)}
    const r=action[0]==='r'
    const ratio=r?(Number(action.slice(1))-bet-call)/(pot+call):0
    if(!street){
      if(!values[0]){add(0,r||action==='c');add(1,r)}
      if(!raised&&!limp)add(2,r)
      if(raised&&call){add(3,action==='f');add(4,r)}
      if(r)add(5,ratio>=.97)
      if(action==='c')limp=true
      if(r)raised=true
    }else{
      if(!call)add(6,r)
      else{add(7,action==='f');add(8,r)}
      if(r){add(9,ratio>=.97);add(10,ratio<=.4);add(11,Math.min(1,ratio/2))}
    }
  }
  return now
}
export function bridge(file){
  const dir=join(root,'versions/wpk9-v2/history')
  const layer=join(dir,'history.wph')
  const evidence=read(join(dir,'training.json'))
  check(hashFile(layer)===evidence.sha256&&evidence.generator.spec===hashFile(join(dir,'../config/history.json')),
    'changed conditioning model')
  const env=Object.fromEntries(Object.keys(process.env).map(k=>[k,undefined]))
  env.WPK9_PREFLOP_FILE=file
  env.WPK9_HISTORY_FILE=layer
  return new Worker({binary:join(root,'build/wpk2_history'),env,timeoutMs:1150})
}

export function createObserver(seat,weight,worker){
  check(Number.isInteger(seat)&&seat>=0&&seat<9&&Number.isInteger(weight)&&weight>=0&&weight<=1000,
    'invalid seat or scale')
  const memory=Array.from({length:9},blank)
  const counts={kind:'history',seat,hands:0,decisions:0,adjusted:0,changed:0,fallbacks:0,reasons:{},
    max_weight:weight/1000,signals:{}}
  let pending=false,closed=false
  return Object.freeze({
    observe(receipt) {
      check(!pending&&!closed&&receipt.sequence===counts.hands+1,'out of order receipt')
      const now=countEvents(receipt)
      for(let k=0;k<9;k++)if(k!==seat)
        for(let i=0;i<24;i++)memory[k][i]=memory[k][i]*.976+now[k][i]
      counts.hands++
    },
    async decide({q,legal,base,sequence,u}) {
      check(!pending&&!closed&&sequence===counts.hands+1,'out of order decision')
      const projected=decisionInput(q)
      check(projected.seat===seat&&roomOf(projected)===0&&base.actor===seat&&
        base.call===legal.call&&valid(base.action,legal)&&projected.seed/2**31===u,'unknown decision')
      const skip=key=>{
        counts.reasons[key]=(counts.reasons[key]??0)+1
        return {action:base.action}
      }
      counts.decisions++
      const live=new Set(Array.from({length:9},(_,i)=>i))
      for(const [s,a] of projected.actions)if(a==='f')live.delete(s)
      check(live.delete(seat),'acting player already folded')
      if(live.size!==1)return skip('multiway')
      const [opponent]=live
      if(!base.experiment?.adopted)return skip('no_search')
      if(counts.hands<10||memory[opponent][0]<7)return skip('early')
      delete projected.continuation
      const input={...projected,op:'duel',counts:memory[opponent].slice(),opponent,weight,
        budget_ms:Math.min(1000,projected.budget_ms)}
      pending=true
      try{
        const r=await worker.request(input)
        check(r.opponent===opponent&&r.actor===seat&&r.call===base.call&&r.pot===base.pot&&
          JSON.stringify(r.actions)===JSON.stringify(base.actions)&&valid(r.action,legal)&&
          r.accepted&&!r.limited,'history mismatch')
        counts.adjusted++
        counts.changed+=Number(base.action!==r.action)
        const tag=r.field>.75?'field':r.field<.25?'learned':'mixed'
        counts.signals[tag]=(counts.signals[tag]??0)+1
        return {action:r.action}
      }catch(e){
        counts.fallbacks++
        const fallback=e.message==='timeout'?'timeout':'history_failed'
        return {...skip(fallback),fallback}
      }finally{pending=false}
    },
    stats(){return structuredClone(counts)},
    close(){closed=true}
  })
}

