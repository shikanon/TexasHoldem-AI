// Experimental table-wide preflop intervention. No identities or past
// private hands. A new object and zero counters are created for every session.
import {join} from 'node:path'
import {Worker,decisionInput} from '../wepoker9_worker.mjs'
import {countEvents} from '../wpk9_history/agent.mjs'
import {valid} from '../wpk9/play.mjs'
import {root,check,read,hashFile} from '../wpk9/config.mjs'
import {roomOf} from '../wpk9_v2/engine.mjs'

export function bridge(file,dir=join(root,'versions/wpk9-v2/table')){
  const spec=read(join(dir,'paired.json'))
  const network=join(dir,'table.wpt')
  check(hashFile(network)===spec.sha256,'table checksum error')
  const env=Object.fromEntries(Object.keys(process.env).map(k=>[k,undefined]))
  env.WPK9_PREFLOP_FILE=file
  env.WPK9_TABLE_FILE=network
  env.WPK9_TABLE_PRICING=JSON.stringify(spec.pricing)
  return new Worker({binary:join(root,'build/wpk2_table'),env,timeoutMs:550})
}
const blank=()=>Array.from({length:9},()=>Array(24).fill(0))
export function createObserver(seat,weight,worker) {
  check(Number.isInteger(seat)&&seat>=0&&seat<9&&Number.isInteger(weight)&&Math.abs(weight)<=1000,
    'invalid preflop settings')
  const t=Math.abs(weight)/1000
  const memory=blank()
  const counts={kind:'table',seat,hands:0,decisions:0,adjusted:0,changed:0,fallbacks:0,reasons:{},
    max_weight:t,signals:{}}
  let pending=false,closed=false
  return Object.freeze({
    observe(receipt) {
      check(!pending&&!closed&&receipt.sequence===counts.hands+1,'invalid receipt order')
      const now=countEvents(receipt)
      if(weight>0)for(let k=0;k<9;k++)if(k!==seat)
        for(let i=0;i<24;i++)memory[k][i]=.976*memory[k][i]+now[k][i]
      counts.hands++
    },
    async decide({q,legal,base,sequence,u}){
      check(!pending&&!closed&&sequence===counts.hands+1,'invalid decision order')
      const view=decisionInput(q)
      check(view.seat===seat&&roomOf(view)===0&&base.actor===seat&&base.call===legal.call&&
        valid(base.action,legal)&&u===view.seed/2**31,'unexpected context')
      const skip=key=>{
        counts.reasons[key]=(counts.reasons[key]??0)+1
        return {action:base.action}
      }
      counts.decisions++
      if(view.board)return skip('post')
      if(view.actions.some(([s])=>s===seat))return skip('repeat')
      if(base.experiment?.searched||base.limited||base.fallback)return skip('baseline_search')
      const input={op:'table',seat,button:view.button,stack:view.stack,hole:view.hole,actions:view.actions,
                   counts:memory.map(a=>a.slice())}
      pending=true
      try{
        const r=await worker.request(input)
        check(r.actor===seat&&r.pot===base.pot&&r.call===base.call&&typeof r.use==='boolean','bad match')
        if(!r.use)return skip('outside')
        check(JSON.stringify(r.actions)===JSON.stringify(base.actions)&&r.prob.length===r.actions.length&&
          r.base.length===base.prob.length&&r.base.every((x,i)=>Math.abs(x-base.prob[i])<1e-6)&&
          r.actions.every(v=>valid(v,legal))&&r.prob.every(v=>v>=0&&v<=1)&&
          Math.abs(r.prob.reduce((s,y)=>s+y,0)-1)<1e-6,'invalid policy')
        let action=base.action
        if(t>0){
          let v=u
          for(let i=0;i<r.prob.length;i++){
            const p=t*r.prob[i]+(1-t)*base.prob[i]
            if(!p)continue
            action=r.actions[i]
            v-=p
            if(v<0)break
          }
        }
        counts.adjusted++
        counts.changed+=Number(base.action!==action)
        const group=(view.actions.some(([,x])=>x[0]==='r')?'vsRaise':'unraised')+
          (counts.hands<10?'Early':'Later')
        counts.signals[group]=(counts.signals[group]??0)+1
        return {action}
      }catch(e){
        counts.fallbacks++
        const fallback=e.message==='timeout'?'timeout':'table_failed'
        return {...skip(fallback),fallback}
      }finally{pending=false}
    },
    stats(){return structuredClone(counts)},
    close(){closed=true}
  })
}
