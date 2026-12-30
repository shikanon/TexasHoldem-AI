// Independent checks of all 1,081 conditional best-response losses. The
// offline witness is derived entirely from model priors and public cards.
import {check,sum,sha} from '../wpk9/config.mjs'
import {snapshot,rules} from '../wpk9_v2/engine.mjs'
import {validate,solver} from '../wpk9_balance/controller.mjs'
import {engines as population} from '../wpk9_pool/controller.mjs'
import {engines,certify} from './controller.mjs'

export const ids=['origin','river1','river2']
const near=(a,b)=>Number.isFinite(a)&&Number.isFinite(b)&&Math.abs(a-b)<1e-6
const dot=(a,b)=>a.reduce((v,x,i)=>v+x*b[i],0)
const deck=[...'cdhs'].flatMap(s=>[...'23456789TJQKA'].map(t=>t+s))
const array=x=>Array.isArray(x)&&x.length===1081&&x.every(Number.isFinite)
const prob=x=>array(x)&&x.every(v=>v>=0&&v<=1)&&near(sum(x),1)

// Dual identity using a weighted quantile, as opposed to the greedy
// allocation of mass in the C++ worker. Includes ties and fractional mass.
export function dual(p,x,cap){
  check(p.length===x.length&&cap>=1&&Number.isFinite(cap)&&x.every(Number.isFinite)&&
    p.every(v=>v>=0&&v<=1)&&near(sum(p),1),'inconsistent probability')
  const order=x.map((_,j)=>j).sort((a,b)=>x[a]-x[b])
  let acc=0,cut
  for(const j of order){
    acc+=p[j]
    if(acc>=1-1/cap){cut=x[j];break}
  }
  check(Number.isFinite(cut),'bad quantile')
  return cut+cap*p.reduce((t,v,i)=>t+v*Math.max(0,x[i]-cut),0)
}
function available(v){
  const {hero,cards}=v
  check(prob(hero)&&array(cards)&&new Set(cards).size===1081,'invalid support')
  const used=Array(52).fill(0),pairs=new Set()
  for(const [i,k] of cards.entries()){
    const a=Math.floor(k/52),b=k%52
    check(Number.isInteger(k)&&k>=0&&k<52*52&&a!==b,'invalid public game')
    used[a]+=hero[i];used[b]+=hero[i]
    pairs.add(Math.min(a,b)*52+Math.max(a,b))
  }
  check(pairs.size===1081&&used.filter(x=>x>0).length===47,'wrong number of private combinations')
  return cards.map((k,i)=>1-used[Math.floor(k/52)]-used[k%52]+hero[i])
}
function marginal(free,p){
  check(prob(p),'incorrect prior')
  const weights=p.map((x,j)=>x*free[j]),z=sum(weights)
  check(free.every(x=>x>0)&&z>0&&z<=1.000001,'impossible prior')
  return weights.map(x=>x/z)
}

export function witness(e){
  const {proof:v}=e
  const free=available(v)
  const a=marginal(free,v.other),b=marginal(free,v.adapted)
  check(prob(v.prior[0])&&prob(v.prior[1])&&a.every((x,j)=>near(x,v.prior[0][j])&&
    near(b[j],v.prior[1][j])),'inconsistent blockers')
  for(const key of ['before','after']){
    const x=v[key],r=e[key]
    check(array(x)&&near(dot(x,a),r.original)&&near(dot(x,b),r.conditioned)&&
      near(dual(a,x,2),r.stressBase)&&near(dual(b,x,2),r.stressAdapted)&&
      near(Math.max(dual(a,x,4),dual(b,x,4)),r.stress4)&&near(Math.max(...x),r.peak),
      'incorrect robust loss')
  }
  // Against each fixed hand, constant mixing of full plans gives convex
  // best-response loss relative to pure defense.
  const t=e.before.weight===0?0:e.after.weight/e.before.weight
  check(v.after.every((x,i)=>x<=v.before[i]*t+1e-5),'not realization-plan mixing')
  check(Number.isFinite(v.fitSafe)&&Number.isFinite(v.fitReply),'invalid conditioned model')
  return free
}
export function request({view,counts,trust,completed},last=false){
  const cards=deck.filter(x=>!view.board.includes(x))
  check(cards.length===47,'invalid board')
  const hole=(last?cards.slice(-2):cards.slice(0,2)).join('')
  const q=snapshot({...rules[0],...view,hole,seed:last?182357:287347})
  delete q.continuation
  return {...q,op:'balance',trust,counts,completed,policy:1}
}
const report=r=>({rival:r.rival,lower:r.lower,upper:r.upper,worst:r.worst,model:r.model,weight:r.weight,
  modelAnchor:r.modelAnchor,proposed:r.proposed,trust:r.trust,pot:r.pot,budget:r.budget})
export function auditGame(game,pot){
  const {e,change,transfer,fit,proofHash,ra}=game
  check(/^[a-f0-9]{64}$/.test(proofHash)&&e.proof===undefined&&Number.isInteger(ra.rival)&&
    ra.rival>=0&&ra.rival<9&&ra.trust>=0&&ra.trust<=1&&near(ra.trust*.93,ra.proposed)&&
    near(ra.trust*Math.min(12,.035*pot),ra.budget)&&ra.pot===pot&&
    ra.lower<=ra.upper+1.e-6&&ra.worst<=ra.model+1.e-6&&ra.worst<=ra.upper+1.e-6&&
    ra.lower<=ra.modelAnchor+1.e-6&&ra.proposed+1.e-6>=e.before.weight,'invalid anchor')
  certify(e,ra.lower,ra.worst,ra.budget,ra.weight,ra.model)
  check(near(change,e.before.bound-e.after.bound)&&
    [...fit,...transfer.flat()].every(Number.isFinite)&&fit.length===2&&transfer.length===4&&
    transfer.every(x=>x.length===3&&x[2]>=.999999&&x[0]<=e.before.peak+1e-6&&
      x[1]<=e.after.peak+1e-6&&(x[2]>2.00000001||
       (x[0]<=e.before.stressBase+1e-6&&x[1]<=e.after.stressBase+1e-6))),
    'bad alternative-range measurement')
  check(near(fit[0]*ra.weight,fit[1]*e.before.weight)&&
    (e.extra||near(fit[0],fit[1])&&transfer.every(x=>near(x[0],x[1]))),'unexpected response')
}
export function lanes(){
  const workers=ids.map(k=>engines(k,true))
  const old=ids.map(k=>k==='origin'?{tree:solver()}:population(k))
  async function measure(row,control=true){
    const results=[],q=request(row)
    for(const [index,w] of workers.entries()){
      const r=await w.tree.request(q)
      check(!r.skip&&r.priorActions===0&&r.pot===row.pot,'unmatched game')
      validate(q,r,r.actions)
      const free=witness(r.envelope)
      if(control){
        const other=request(row,true)
        const ref=await old[index].tree.request(q)
        const alt=await w.tree.request(other)
        validate(q,ref,ref.actions)
        validate(other,alt,alt.actions)
        const b=r.envelope.before
        check(sha(report(alt))===sha(report(r))&&sha(alt.envelope)===sha(r.envelope)&&
          near(ref.weight,b.weight)&&near(ref.lower-ref.worst,b.original)&&near(ref.model,b.modeled)&&
          near(ref.lower,r.lower)&&near(ref.upper,r.upper)&&near(ref.budget,r.budget)&&
          (r.envelope.extra||sha(ref.prob)===sha(r.prob)),'changed public computation or baseline')
      }
      results.push({r,free})
    }
    const generations=results.map(({r,free},i)=>{
      const {proof:v,...e}=r.envelope
      const transfer=[]
      for(const [j,{r:other}] of results.entries())if(i!==j){
        const alt=other.envelope.proof
        check(sha(v.cards)===sha(alt.cards),'different ordering')
        for(const p of [alt.other,alt.adapted]){
          const q=marginal(free,p)
          const ratio=Math.max(...q.map((z,k)=>z/v.prior[0][k]))
          transfer.push([dot(q,v.before),dot(q,v.after),ratio])
        }
      }
      const fit=[e.before,e.after].map(z=>z.weight*(v.fitReply-v.fitSafe))
      const game={ra:report(r),e,fit,transfer,change:e.before.bound-e.after.bound,proofHash:sha(v)}
      auditGame(game,row.pot)
      return game
    })
    return {...row,generations}
  }
  return {measure,close(){for(const v of workers)v.close();for(const x of old)x.close?x.close():x.tree.close()}}
}
