// Predict expert reliability separately for each opponent. The first two
// experts share the same fitted parameters and differ only in evidence.
import {readFileSync} from 'node:fs'
import {Filter,categorical,model,normalize,symbols} from './filter.mjs'

const fit=model(JSON.parse(readFileSync(new URL('./fit.json',import.meta.url))).params)
const mass=([p,r])=>[1-p,p-r,r]
const firstOnly={...fit,emission:fit.moments.map(mass)}
const center=[.65,.14,.21],prior=[.25,.25,.25,.25]
const slow=1-fit.hazard,fast=1-Math.sqrt(fit.hazard)
const estimate=(counts,keep,n)=>normalize(counts.map((c,j)=>keep*c+n*center[j]))
function distribution(expert,hand){
  const {paid,raise}=expert.forecast(hand)
  return mass([paid,raise])
}
export class OnlineFilter{
  #full=new Filter(fit)
  #first=new Filter(firstOnly)
  #recent=[0,0,0]
  #total=[0,0,0]
  #weights=prior
  #last=0
  #predict(hand){
    if(!Number.isSafeInteger(hand)||hand<=this.#last)throw Error('out-of-order online forecast')
    if(!this.#last)return {weights:[...prior],experts:prior.map(()=>center)}
    const gap=hand-this.#last,retain=slow**gap
    // Fixed-share mixing permits a poorly performing expert to recover.
    // Windows are never keyed to the scripted switch time or style.
    const weights=prior.map((p,i)=>p+(this.#weights[i]-p)*retain)
    return {weights,experts:[distribution(this.#full,hand),distribution(this.#first,hand),
      estimate(this.#recent,fast**gap,Math.sqrt(13)),estimate(this.#total,1,13)]}
  }
  forecast(hand){
    const {weights,experts}=this.#predict(hand)
    const mean=k=>weights.reduce((s,w,i)=>s+w*experts[i][k],0)
    return {paid:1-mean(0),raise:mean(2),weights}
  }
  update(hand,symbol){
    if(symbol===-1)return
    if(!Number.isInteger(symbol)||symbol<0||symbol>=symbols)throw Error('invalid observation')
    const {weights,experts}=this.#predict(hand)
    // Score only the common first-action label. Richer evidence may
    // update the full model, but never the likelihood for this hand.
    const k=categorical(symbol),keep=fast**(hand-this.#last)
    this.#weights=normalize(weights.map((w,i)=>w*experts[i][k]))
    this.#recent=this.#recent.map((c,j)=>keep*c+Number(k===j))
    this.#total[k]++
    this.#full.update(hand,symbol)
    this.#first.update(hand,k)
    this.#last=hand
  }
}

