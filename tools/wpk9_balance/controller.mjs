// Independent research lane. The frozen dynamic player supplies the
// original decision and the exact history it saw. Only on a heads-up
// river can the local game solver override that decision.
import {fileURLToPath} from 'node:url'
import {join} from 'node:path'
import {Worker} from '../wepoker9_worker.mjs'
import {loadRoom} from '../wpk9_v2/engine.mjs'
import {engineFusion,memory,fusedSeat} from '../wpk9_fusion/controller.mjs'
const root=fileURLToPath(new URL('../../',import.meta.url))
const check=(cond,text)=>{if(!cond)throw Error(text)}
const near=(a,b)=>Number.isFinite(a)&&Number.isFinite(b)&&Math.abs(a-b)<1e-6
const sum=xs=>xs.reduce((a,b)=>a+b,0)
export const modes=['fusion','defend','balance']
export function solver(){
  const env=Object.fromEntries(Object.keys(process.env).map(k=>[k,undefined]))
  env.WPK9_PREFLOP_FILE=loadRoom(0).file
  env.WPK9_HISTORY_FILE=join(root,'versions/wpk9-v2/history/history.wph')
  return new Worker({binary:join(root,'build/wpk2_balance'),env,timeoutMs:2200})
}
export function engines(){
  const decision=engineFusion(),tree=solver()
  return {decision,tree,close(){decision.close();tree.close()}}
}
export function validate(q,r,prior){
  const {prob,actions,anchor,target,weight,posterior:w,lower,worst,upper,budget,trust}=r
  check(q.seat===r.seat&&r.rival!==q.seat&&Number.isInteger(r.rival)&&r.rival>=0&&r.rival<9&&
    trust===(q.policy?q.trust[r.rival]:0)&&r.hands===1081&&Number.isInteger(r.nodes)&&r.nodes>0&&
    r.steps===(trust>0?160:96)&&r.tests>=0&&r.tests<=6&&Number.isInteger(r.priorActions)&&
    r.priorActions>=0&&r.priorActions<=q.actions.length,'different public river')
  check(near(r.proposed,.93*trust)&&weight>=0&&weight<=r.proposed+1e-9&&
    near(budget,trust*Math.min(12,.035*r.pot))&&[lower,worst,upper,r.model,r.modelAnchor].every(Number.isFinite)&&
    worst+1e-6>=lower-budget&&worst<=upper+1e-6&&lower<=upper+1e-6&&
    w>=0&&w<=1&&(r.priorActions||near(w,weight)),'broken local protection')
  check(Array.isArray(actions)&&actions.length>0&&new Set(actions).size===actions.length&&
    actions.every(a=>prior.includes(a))&&[prob,anchor,target].every(row=>Array.isArray(row)&&
    row.length===actions.length&&row.every(x=>x>=0&&x<=1+1e-10)&&near(sum(row),1))&&
    prob.every((v,i)=>near(v,anchor[i]*(1-w)+target[i]*w)),'invalid local probabilities')
}
function draw(actions,p,seed){
  let u=seed/2**31,pick
  for(let i=0;i<p.length;i++)if(p[i]>0){
    pick=actions[i]
    if(u<p[i])break
    u-=p[i]
  }
  check(pick,'no action')
  return pick
}
export function balancedSeat(seat,processes,reader,mode,policy){
  check(modes.includes(mode),'unknown branch')
  let last,active=false
  const player=fusedSeat(seat,{request(q){
    last=q
    return processes.decision.request(q)
  }},reader,policy)
  if(mode==='fusion')return player
  const totals={solved:0,first:0,altered:0,updated:0,constrained:0,continued:0,closed:0,
    off_tree:0,failed:0,guardGap:0,finalGap:0,securityChange:0,allowance:0,movement:0}
  const limited=r=>{
    totals.failed++
    return {...r,limited:true,balanceSkip:'timeout'}
  }
  async function analyze(input,legal){
    check(!active,'one decision at a time')
    active=true
    let original
    try{
      const start=performance.now()
      last=null
      const r=await player.analyze(input,legal)
      original=r
      if(r.limited||!last||last.board.length!==10||last.actions.filter(a=>a[1]==='f').length!==7)return r
      const used=performance.now()-start
      if(used>400||used+160>=last.budget_ms)return limited(r)
      const q={...last,op:'balance',policy:mode==='balance'?1:0,
        budget_ms:Math.floor(Math.min(2050,last.budget_ms-used))}
      let t
      try{t=await processes.tree.request(q)}catch(e){
        if(e.message==='timeout')return limited(r)
        throw e
      }
      if(t.skip==='timeout'||performance.now()-start>=last.budget_ms)return limited(r)
      if(t.skip){
        check(['closed','off_tree','iterations'].includes(t.skip),'unexpected exit')
        totals[t.skip]=(totals[t.skip]??0)+1
        return {...r,balanceSkip:t.skip}
      }
      validate(q,t,r.actions)
      const action=draw(t.actions,t.prob,q.seed)
      totals.solved++
      totals.altered+=Number(action!==r.action)
      if(!t.priorActions){
        totals.first++
        totals.updated+=Number(t.weight>0)
        totals.constrained+=Number(t.weight+1e-9<t.proposed)
        totals.guardGap+=(t.upper-t.lower)/6
        totals.finalGap+=(t.upper-t.worst)/6
        totals.securityChange+=(t.worst-t.lower)/6
        totals.allowance+=t.budget/6
        totals.movement+=t.weight
      }else totals.continued++
      const {fusion,...other}=r
      return {...other,action,actions:t.actions,prob:t.prob,priorAction:r.action,
        balance:{...t,observed:fusion.observed},method:'wpk2_resolve',route:'balance',
        refinement:{source:'balance'},experiment:{searched:true,adopted:true,trigger:'balance',changed:r.initial!==action},
        iterations:r.iterations+t.steps,elapsed_ms:performance.now()-start}
    }catch(e){
      if(!original)throw e
      totals.failed++
      return {...original,fallback:'river_unavailable',balanceSkip:'error'}
    }finally{active=false;last=null}
  }
  return {
    analyze,async decide(q,l){
      try{return await analyze(q,l)}
      catch(e){
        totals.failed++
        return {action:l.call?'f':'x',fallback:e.message,actor:seat,limited:true}
      }
    },
    observe(event){check(!active,'decision in progress');player.observe(event)},
    stats(){
      const r=player.stats()
      return {...r,signals:{...r.signals,balance:{...totals}}}
    },close:player.close
  }
}
export function players(policy){
  const shared=engines(),reader=memory()
  let current
  return {primary:{decide:(q,l)=>current.decide(q,l)},
    session(mode,seat){
      check(!current,'concurrent player')
      const p=balancedSeat(seat,shared,reader,mode,policy)
      current=p
      let expected=1
      return {observe(x){p.observe(x);expected++},stats:p.stats,
        async decide({q,base,sequence}){
          check(current===p&&q.seat===seat&&base.actor===seat&&sequence===expected,'out of sequence')
          return {action:base.action}
        },
        close(){current=null;p.close()}}
    },
    close(){current?.close();shared.close();reader.close()}
  }
}

