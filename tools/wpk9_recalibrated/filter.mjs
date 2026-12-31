// One public symbol per player's first preflop action. Optional details
// (sizing and subsequent aggression) are available only AFTER settlement.
// No hole cards, payoff, clock, seat label or scripted style is an input.
export const symbols=13
export function encode({actions,bb}){
  const out=Array(9).fill(-1)
  let open=false,limps=0
  for(const {seat,street,action,pot,bet,call} of actions){
    const raise=action[0]==='r'
    if(!street){
      if(out[seat]<0){
        // 0 fold/check, 1-3 call, 4-6 smaller open, 7-9 larger
        // open, 10-12 reraise. Remove the common one-BB limp surcharge.
        out[seat]=raise?(open?10:+action.slice(1)/bb-limps>3.5?7:4):action==='c'?1:0
      }
      if(raise)open=true
      else if(action==='c')limps++
    }else if(raise&&out[seat]>0&&(out[seat]-1)%3===0){
      out[seat]+=(+action.slice(1)-bet-call)/(pot+call)>=.97?2:1
    }
  }
  return out
}
export function categorical(sym){
  if(sym<0)return -1
  return sym===0?0:sym<4?1:2
}
export function normalize(v){
  const n=v.reduce((s,x)=>s+x,0)
  if(!Number.isFinite(n)||n<=0||v.some(x=>x<0))throw Error('invalid likelihood')
  return v.map(x=>x/n)
}
export function model({hazard,prior,emission}){
  if(!(hazard>0&&hazard<1&&prior.length>1&&emission.length===prior.length))
    throw Error('bad state model')
  function unit(row,size){
    if(row.length!==size||!row.every(x=>Number.isFinite(x)&&x>0&&x<1)||
       Math.abs(row.reduce((s,x)=>s+x,0)-1)>1e-8)throw Error('bad probability row')
    return Object.freeze([...row])
  }
  const rows=emission.map(x=>unit(x,symbols))
  const moments=rows.map(row=>Object.freeze([1-row[0],row.slice(4).reduce((s,x)=>s+x,0)]))
  return Object.freeze({hazard,prior:unit(prior,prior.length),
    emission:Object.freeze(rows),moments:Object.freeze(moments)})
}

// Transition matrix (1-h) I + h 1 pi^T. The same recurrence handles
// arbitrary gaps without counting an absence as a fold.
export class Filter{
  #spec
  #w
  #last=0
  constructor(spec){this.#spec=spec;this.#w=spec.prior}
  #predict(hand){
    if(!Number.isSafeInteger(hand)||hand<=this.#last)throw Error('out-of-order estimate')
    const {hazard,prior}=this.#spec
    const stay=(1-hazard)**(hand-this.#last)
    return this.#w.map((p,i)=>prior[i]+stay*(p-prior[i]))
  }
  forecast(hand){
    const w=this.#predict(hand),{moments}=this.#spec
    let paid=0,raise=0
    for(let i=0;i<w.length;i++){
      paid+=w[i]*moments[i][0];raise+=w[i]*moments[i][1]
    }
    let variance=0
    for(let i=0;i<w.length;i++)
      variance+=w[i]*((moments[i][0]-paid)**2+(moments[i][1]-raise)**2)
    // Between-state uncertainty as a fraction of predictive variance.
    const uncertainty=Math.sqrt(Math.max(0,Math.min(1,
      variance/Math.max(1e-12,paid*(1-paid)+raise*(1-raise)))))
    return {paid,raise,uncertainty}
  }
  update(hand,sym){
    if(sym===-1)return
    if(!Number.isInteger(sym)||sym<0||sym>=symbols)throw Error('bad public event')
    const p=this.#predict(hand)
    this.#w=normalize(p.map((x,i)=>x*this.#spec.emission[i][sym]))
    this.#last=hand
  }
}
