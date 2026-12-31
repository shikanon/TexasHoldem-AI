// Pair the original predictive log-score ensemble with AdaptiveBook's
// context forecasts. Neither process receives the scheduled switch time.
import {AdaptiveBook} from '../wpk9_bayes/adaptive.mjs'
import {bindings} from '../wpk9_bayes/model.mjs'
import {countEvents} from '../wpk9_session/controller.mjs'

const prior=[[4.55,.98,1.47],[2.70,1.80],[1.8,2.6,.6],[1.36,1.08,1.56]]
const groups=z=>[[z[0]-z[1],z[1]-z[3],z[3]],[z[12]-z[13],z[13]],
  [z[15],z[14]-z[15]-z[17],z[17]],[z[18]-z[19]-z[21],z[19],z[21]]]
const blank=()=>Array(24).fill(0)
const sum=a=>a.reduce((s,x)=>s+x,0)
const clip=(x,k)=>Math.min(k,Math.max(-k,x))
const unit=v=>Math.min(1,Math.max(0,v))
const rise=x=>-Math.expm1(-Math.max(0,x))
function predict(rows,obs){
  let p=1
  for(let g=0;g<obs.length;g++){
    const row=rows[g],base=prior[g]
    let n=sum(row)+sum(base)
    for(let k=0;k<row.length;k++)for(let i=0;i<obs[g][k];i++)
      p*=(base[k]+row[k]+i)/(n++)
  }
  return Math.max(1e-250,p)
}
class Track{
  last=0
  gain=0
  parts=[.998,.976,.90].map(rate=>({rate,row:blank(),score:0}))
  weights(){
    const high=Math.max(...this.parts.map(t=>t.score))
    const w=this.parts.map(t=>Math.exp(.55*(t.score-high))),total=sum(w)
    return w.map(x=>.93*x/total+.07/3)
  }
  add(z,hand){
    const w=this.weights(),obs=groups(z),base=predict(groups(blank()),obs)
    const gap=this.last?hand-this.last:1
    let pred=0
    for(const [j,t] of this.parts.entries()){
      const p=predict(groups(t.row),obs)
      pred+=w[j]*p
      t.score=t.score*.973**gap+clip(Math.log(p/base),4)
      const keep=t.rate**gap
      for(let i=0;i<z.length;i++)t.row[i]=keep*t.row[i]+z[i]
    }
    this.gain=this.gain*.986**gap+clip(Math.log(pred/base),3)
    this.last=hand
  }
  forecast(p,hand){
    const {vpip,pfr}=p.metrics
    const w=this.weights(),slow=this.parts[0].row,fast=this.parts[2].row
    // Compare the quick forecast to the posterior and the slow trace.
    // Loss of effective support and short/long disagreement shift mass
    // toward the recent trace. Isolated outliers have little influence.
    const stale=(m,k)=>{
      const mean=(z)=>(z[k+1]+3*m.prior)/(z[k]+3)
      const d=mean(fast)-mean(slow)
      const variance=mean(fast)*(1-mean(fast))/(fast[k]+4)+
        mean(slow)*(1-mean(slow))/(slow[k]+4)
      const surprise=d*d/variance
      const loss=unit(1-m.n/Math.max(1,slow[k]))
      return rise(.38*surprise)*Math.sqrt(loss)*(1-.5*Math.abs(mean(fast)-m.mean))
    }
    const correction=Math.max(stale(vpip,0),stale(pfr,2))
    const row=blank()
    for(const [i,t] of this.parts.entries()){
      const share=((1-correction)*w[i]+(i===2?correction:0))*Math.min(1,41/Math.max(1,t.row[0]))
      for(let j=0;j<24;j++)row[j]+=share*t.row[j]
    }
    const retain=sum(Object.values(p.speeds).map((v,i)=>v*(1-[.001,.01,.1][i])**(hand-this.last-1)))
    const skill=rise(this.gain/3)
    const trust=unit(retain*rise(slow[0]/14)*(.32+.68*skill)*(1-.38*correction))
    const loose=m=>unit((m.mean-m.prior)/.22)*Math.sqrt(m.weight)
    return {row,trust,correction,activity:Math.max(loose(vpip),loose(pfr))}
  }
}

export class HybridBook{
  #bayes=new AdaptiveBook()
  #memory=new Map()
  constructor(mode){
    if(!['recover','initiative'].includes(mode))throw Error('unknown hybrid policy')
    this.mode=mode
  }
  get completed(){return this.#bayes.completed}
  begin({hand,roster}){
    const ids=bindings(hand,roster),view=this.#bayes.begin({hand,roster:ids})
    const tracks=ids.map(id=>this.#memory.get(id)??new Track()),cache=[]
    const project=q=>{
      const {counts,trust,completed}=view.project(q)
      let correction=0
      const pressure=Array(9).fill(0)
      for(let i=0;i<9;i++){
        if(i===q.seat||ids[i]===null||!tracks[i].last)continue
        const t=cache[i]??=tracks[i].forecast(view.profile(i),hand)
        correction+=t.correction/8
        const context=trust[i],share=context*(.30+.55*t.correction)
        counts[i]=t.row.map((x,k)=>x+share*(counts[i][k]-x))
        trust[i]=counts[i][0]?unit(t.trust+(1-t.trust)*context*.45):0
        if(this.mode==='initiative')pressure[i]=trust[i]*t.activity
      }
      return {counts,trust,completed,pressure,correction}
    }
    const commit=receipt=>{
      const rows=countEvents(receipt)
      view.commit(receipt)
      for(let i=0;i<9;i++)if(ids[i]!==null){
        tracks[i].add(rows[i],hand)
        this.#memory.set(ids[i],tracks[i])
      }
      if(this.#memory.size>128){
        const old=[...this.#memory].sort((a,b)=>a[1].last-b[1].last)
        for(const [key] of old.slice(0,-128))this.#memory.delete(key)
      }
    }
    return Object.freeze({project,profile:view.profile,commit})
  }
}
