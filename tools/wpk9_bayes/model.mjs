// One Book per trusted, pseudonymous roster namespace. The worker receives
// neither aliases nor outcomes. No nickname, position or style matching.
import {bindHand} from '../wepoker9_roster.mjs'
import {positionOf} from '../wepoker9_stats.mjs'
import {countEvents} from '../wpk9_session/controller.mjs'
import {handEvents} from './events.mjs'

const require=(ok,msg)=>{if(!ok)throw Error('Bayes: '+msg)}
const keys=['vpip','pfr','threeBet','wtsd','foldCbet','fold3bet','af','gap']
// Development frequencies, rounded. Their concentration and the control
// thresholds below are engineering choices, not estimates of optimal play.
const center=[.259147,.137647,.080005,.401447,.570040,.597752,.633943,.121659]
const strength=[20,20,30,22,20,24,18,20]
const legacy=[.259147,.132053,.185303,.741291,.083892,.095855,.298252,.512040,.134810,.305326,.283881,.376108]
const prototypes={
  TAG:[.179,.135,.740],NIT:[.108,.064,.744],LAG:[.282,.223,.690],
  LoosePassive:[.366,.038,.214],Maniac:[.483,.424,.771]
}
const names=Object.keys(prototypes)
const base=[.30,.20,.20,.20,.10]
const decay=.998,recent=24,hazard=.01
const zero=()=>Array(24).fill(0)
const positive=(x)=>Math.max(0,Math.min(1,x))
const freshPair=()=>[0,0]
const seatOk=i=>Number.isInteger(i)&&i>=0&&i<9

// Regularized incomplete beta via a continued fraction. Quantiles are
// computed lazily for display; decisions only evaluate a single tail.
function logGamma(x){
  let c=0
  while(x<12)c-=Math.log(x++)
  const u=1/(x*x)
  return c+(x-.5)*Math.log(x)-x+.5*Math.log(2*Math.PI)+
    (1/12+u*(-1/360+u*(1/1260+u*(-1/1680+u/1188))))/x
}
function tail(a,b,x){
  if(x<=0)return 0
  if(x>=1)return 1
  if(x>(a+1)/(a+b+2))return 1-tailDirect(b,a,1-x)
  return tailDirect(a,b,x)
}
function tailDirect(a,b,x){
  const safe=v=>Math.abs(v)<1e-280?1e-280:v
  const factor=Math.exp(logGamma(a+b)-logGamma(a)-logGamma(b)+a*Math.log(x)+b*Math.log1p(-x))/a
  let c=1,d=1/safe(1-x*(a+b)/(a+1)),v=d
  for(let m=1;m<=200;m++){
    const j=a+2*m
    for(const t of [m*(b-m)*x/((j-1)*j),-(a+m)*(a+b+m)*x/(j*(j+1))]){
      c=safe(1+t/c)
      d=1/safe(1+t*d)
      v*=c*d
    }
    if(Math.abs(c*d-1)<1e-12)return positive(factor*v)
  }
  throw Error('Beta CDF did not converge')
}
function quantile(a,b,p){
  let lo=0,hi=1
  for(let i=0;i<32;i++){
    const m=(lo+hi)/2
    if(tail(a,b,m)<p)lo=m
    else hi=m
  }
  return (lo+hi)/2
}

// Start tracking on hand one. Age is never sufficient on its own.
// These limits bound trust, before the native mixer's additional limits.
export function ceiling(age){
  if(age<=30)return 0
  const lerp=(from,to,left,right)=>left+(right-left)*(age-from)/(to-from)
  if(age<100)return lerp(30,100,0,.15)
  if(age<200)return lerp(100,200,.15,.35)
  if(age<500)return lerp(200,500,.35,.65)
  if(age<2000)return lerp(500,2000,.65,.85)
  return .85
}
function posterior(n,h,prior,s){
  const a=prior*s+h,b=(1-prior)*s+Math.max(0,n-h),mean=a/(a+b)
  // A 95% central credible interval must lie entirely beyond the
  // two-point indifference band on one side. Not a sequential guarantee.
  const direction=mean>prior
  const edge=prior+(direction ? .02 : -.02)
  const probability=n<8?0:direction?1-tail(a,b,edge):tail(a,b,edge)
  const evidence=n/(n+s)*positive((probability-.975)/.025)
  return {n,prior,mean,evidence,a,b}
}
function metric(pair,index,cap){
  const {n,mean,prior,evidence,a,b}=posterior(...pair,center[index],strength[index])
  return {n,mean,prior,weight:cap*evidence,get low(){return quantile(a,b,.025)},get high(){return quantile(a,b,.975)}}
}

// A small dynamic mixture over style hypotheses. One categorical preflop
// outcome avoids double-counting VPIP, PFR, the gap and re-raises. At most
// one fractional observation per hand for postflop aggression.
function likelihood({counts},vpip,pfr,agg){
  const [n,v]=counts.vpip,[canRaise,r]=counts.pfr,[m,a]=counts.af
  const pre=!n?1:!v?1-vpip:!canRaise?vpip:r?pfr:vpip-pfr
  const post=!m?1:Math.pow(agg,a/m)*Math.pow(1-agg,1-a/m)
  return pre*post
}
function updateTypes(old,likelihoods){
  const scores=likelihoods.map((v,i)=>((1-hazard)*old[i]+hazard*base[i])*Math.pow(v,.6))
  const total=scores.reduce((a,b)=>a+b)
  return scores.map(x=>x/total)
}
const start=()=>({
  hands:0,age:0,resets:0,types:[...base],stats:keys.map(freshPair),
  counts:zero(),position:new Map(),streets:new Map(),situations:new Map(),
  last:0,history:[],alarm:false,change:0
})
function discount(xs,factor){
  for(let i=0;i<xs.length;i++)xs[i]*=factor
}
function fade(p,factor){
  for(const x of p.stats)discount(x,factor)
  discount(p.counts,factor)
  for(const map of [p.position,p.streets,p.situations])for(const x of map.values())discount(x,factor)
}
function addPair(xs,i,n,y){
  if(!n)return
  // Fractional likelihood: a burst of correlated bets on a single hand
  // contributes at most one unit of evidence per behavior.
  xs[2*i]+=1
  xs[2*i+1]+=y/n
}
function cell(map,key){
  if(!map.has(key))map.set(key,zero())
  return map.get(key)
}
function add(p,{event,row,likelihoods}){
  fade(p,decay)
  p.types=updateTypes(p.types,likelihoods)
  const obs=event.counts
  for(let i=0;i<keys.length;i++)addPair(p.stats[i],0,...(i===7?event.gap:obs[keys[i]]))
  const pos=cell(p.position,event.pos)
  for(let i=0;i<12;i++){
    addPair(p.counts,i,row[2*i],row[2*i+1])
    addPair(pos,i,row[2*i],row[2*i+1])
  }
  // Do not reinterpret a c-bet or 3-bet counter as a generic network
  // feature. These subsets use exactly the original feature definitions.
  for(let street=1;street<=3;street++){
    const part=event.byStreet[street]
    if(!part.facing[0]&&!part.large[0])continue
    for(const group of [cell(p.streets,street),cell(p.situations,event.pos+'/'+street)]){
      addPair(group,7,...part.facing)
      addPair(group,9,...part.large)
    }
  }
}
// Online likelihood ratio: for each possible recent switch, compare a
// fresh style drawn from the prior with the pre-hand predictions actually
// made by this person's stable model. Only one preflop outcome per hand.
function changeEvidence(p){
  const ratios=base.slice()
  const odds=[]
  let mass=0
  for(let i=p.history.length-1;i>=0;i--){
    const {likelihoods,predicted}=p.history[i]
    let sum=0
    for(let j=0;j<ratios.length;j++){
      ratios[j]*=likelihoods[j]/(predicted*(1-hazard))
      sum+=ratios[j]
    }
    odds.push(hazard*sum)
    mass+=hazard*sum
  }
  let span=0,cumulative=0
  while(cumulative<mass/2)cumulative+=odds[span++]
  return {probability:mass/(1+mass),span}
}
function observe(p,entry,hand){
  const mean=i=>(p.stats[i][1]+center[i]*strength[i])/(p.stats[i][0]+strength[i])
  // VPIP uses all preflop decisions; PFR and gap share the
  // common set of decisions where raising was legal.
  const eligible=entry.event.counts.pfr[0]
  const raised=mean(1)
  entry.predicted=likelihood(entry.event,eligible?raised+mean(7):mean(0),raised,mean(6))
  entry.likelihoods=names.map(k=>likelihood(entry.event,...prototypes[k]))
  p.age++;p.hands++;p.last=hand
  add(p,entry)
  p.history.push(entry)
  if(p.history.length>recent)p.history.shift()
  const {probability,span}=changeEvidence(p)
  p.change=probability
  const alarm=p.age>=40&&probability>=.70
  if(alarm&&p.alarm){
    const corrected=start()
    // Use the median run length conditional on a change. Never carry the
    // old predictive scores into the next regime. Re-earn trust from zero.
    for(const item of p.history.slice(-span))add(corrected,item)
    Object.assign(p,corrected,{hands:p.hands,last:hand,resets:p.resets+1})
  }else p.alarm=alarm
}
function summary(p){
  const cap=ceiling(p.age)*(p.alarm ? 0 : 1-p.change)
  const metrics=Object.fromEntries(keys.map((k,i)=>[k,metric(p.stats[i],i,cap)]))
  const types=Object.fromEntries(names.map((k,i)=>[k,p.types[i]]))
  const trust=Math.max(...keys.slice(0,7).map(k=>metrics[k].weight))
  for(const m of Object.values(metrics))Object.freeze(m)
  return Object.freeze({hands:p.hands,age:p.age,trust,resets:p.resets,warning:p.alarm,
    change:p.change,types:Object.freeze(types),metrics:Object.freeze(metrics)})
}
function projection(p,report,pos,street){
  const out=zero()
  if(!report.trust)return [out,0]
  let reliability=0
  for(let i=0;i<12;i++){
    // Last feature is a continuous average. Do not apply a Bernoulli
    // interval to it; defer to the two binary sizing features instead.
    if(i===11)continue
    const offset=2*i
    const combine=xs=>posterior(xs[offset],xs[offset+1],legacy[i],16)
    const global=combine(p.counts)
    if(!global.evidence)continue
    let rate=global.mean
    const local=p.age>=2000?p.situations.get(pos+'/'+street):undefined
    const group=p.age>=500?(i<6?p.position.get(pos):p.streets.get(street)):undefined
    for(const sample of [group,local]){
      if(!sample||sample[offset]<12)continue
      const context=combine(sample)
      rate+=(context.mean-rate)*context.evidence
    }
    // Keep the frozen layer inside its original input scale.
    const count=Math.min(global.n,41)*global.evidence
    out[offset]=count;out[offset+1]=rate*count
    reliability=Math.max(reliability,global.evidence)
  }
  if(!reliability)return [out,0]
  // Use the measured preflop exposure but center its rate at the frozen
  // network prior when the individual deviation is not supported.
  if(!out[0]){
    if(!p.counts[0])return [zero(),0]
    out[0]=Math.min(p.counts[0],41)
    out[1]=out[0]*.35
  }
  return [out,Math.min(report.trust,reliability)]
}

export function bindings(hand,roster=Array(9).fill(null)){
  require(Array.isArray(roster)&&roster.length===9,'expected nine identities')
  const ids=roster.map(x=>{
    require(x===null||(typeof x==='string'&&x.length>0&&x.length<=128&&x.trim()===x),'invalid alias')
    return x
  })
  // Ambiguous identities are excluded from reading AND updating.
  const players=Array.from(ids,(x,seat)=>({seat,user_id:ids.indexOf(x)===ids.lastIndexOf(x)?x:null}))
  return Object.freeze(bindHand({session_id:'local',hand_id:String(hand),players}).bySeat.map(r=>r.user_id))
}

export class Book {
  #hand=0
  #open=false
  #players=new Map()
  get completed(){return this.#hand}
  begin({hand,roster}){
    require(!this.#open&&Number.isSafeInteger(hand)&&hand===this.#hand+1,'unexpected hand')
    const bound=bindings(hand,roster)
    const states=bound.map(id=>{
      if(id===null)return start()
      const p=this.#players.get(id)??start()
      const absent=hand-p.last-1
      if(p.hands&&absent){
        fade(p,Math.pow(decay,absent))
        p.types=p.types.map((v,i)=>base[i]+Math.pow(.99,absent)*(v-base[i]))
        p.history=[];p.alarm=false;p.change=0
        if(absent>=100)p.age=0
      }
      return p
    })
    this.#open=true
    const active=()=>require(this.#open&&this.#hand+1===hand,'closed hand')
    const cache=[]
    const profile=seat=>{
      active()
      require(seatOk(seat),'invalid seat')
      return cache[seat]??=summary(states[seat])
    }
    const project=({seat,button,board})=>{
      active()
      require(seatOk(seat)&&seatOk(button)&&typeof board==='string'&&[0,6,8,10].includes(board.length),'invalid view')
      const street=board.length?board.length/2-2:0
      const counts=[],trust=[]
      for(let i=0;i<9;i++){
        const [row,v]=i===seat?[zero(),0]:projection(states[i],profile(i),positionOf(i,button),street)
        counts.push(row);trust.push(v)
      }
      return {counts,trust,completed:hand-1}
    }
    const commit=receipt=>{
      active()
      require(receipt.bb===6&&(receipt.sequence===undefined||receipt.sequence===hand),'out-of-order settlement')
      if(receipt.roster!==undefined){
        const actual=bindings(hand,receipt.roster)
        require(bound.every((id,i)=>id===actual[i]),'changed roster within hand')
      }
      const facts=handEvents(receipt),counts=countEvents(receipt)
      for(let i=0;i<9;i++)if(bound[i]!==null){
        observe(states[i],{event:facts[i],row:counts[i]},hand)
        this.#players.set(bound[i],states[i])
      }
      // Bound churn in long-running local simulations. After 4,000
      // absent hands less than 0.04% of the evidence would remain.
      if(hand%100===0)for(const [id,p] of this.#players){
        if(hand-p.last>=4000)this.#players.delete(id)
      }
      this.#hand=hand;this.#open=false
    }
    return Object.freeze({profile,project,commit})
  }
}
