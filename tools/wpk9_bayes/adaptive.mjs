// Bayesian filtering on a probability grid. Exact recursion for the finite
// model, with a fixed amount of work per observation. Hand count is never
// a decision gate. Keep the original, frozen Book for paired comparisons.
import {readFileSync} from 'node:fs'
import {bindings} from './model.mjs'
import {handEvents} from './events.mjs'
import {countEvents} from '../wpk9_session/controller.mjs'
import {positionOf} from '../wepoker9_stats.mjs'

const calibration=JSON.parse(readFileSync(new URL('./adaptive_priors.json',import.meta.url)))
const keys=Object.keys(calibration.metrics)
const check=(v,m)=>{if(!v)throw Error('Adaptive: '+m)}
const seatOk=i=>Number.isInteger(i)&&i>=0&&i<9
const blank=()=>Array(24).fill(0)
const size=72
const grid=Float64Array.from({length:size},(_,i)=>Math.sin((i+.5)*Math.PI/(2*size))**2)
// A uniform prior over logarithmically spaced per-deal hazards. For each
// behavior the data update the model probabilities, independently.
const rates=[.001,.01,.1]
const speeds=w=>Object.freeze({stable:w[0],slow:w[1],fast:w[2]})
function prior({mean,strength}){
  // Density times Jacobian for p=sin^2(u). A one-dimensional exponential
  // tilt preserves the fitted prior mean even for endpoint-heavy densities.
  const mass=grid.map(p=>p**(mean*strength-.5)*(1-p)**((1-mean)*strength-.5))
  for(let t=0;t<8;t++){
    let z=0,a=0,b=0
    for(let i=0;i<size;i++){
      z+=mass[i];a+=mass[i]*grid[i];b+=mass[i]*grid[i]**2
    }
    const shift=(mean-a/z)/(b/z-(a/z)**2)
    for(let i=0;i<size;i++)mass[i]*=Math.exp(shift*(grid[i]-mean))/z
  }
  return {mean,strength,mass}
}
const profiles=Object.values(calibration.metrics).map(prior)
const network=calibration.features.map(prior)
const quantile=(pdf,fraction)=>{
  let c=0
  for(let i=0;i<size;i++)if((c+=pdf[i])>=fraction)return grid[i]
  return grid[size-1]
}
function emptyMetric({mass,mean}){
  return Object.freeze({mean,prior:mean,n:0,observations:0,weight:0,change:0,
    low:quantile(mass,.025),high:quantile(mass,.975),speeds:speeds(rates.map(()=>1/3))})
}
const initial=profiles.map(emptyMetric)

class Filter{
  constructor(spec){
    this.spec=spec
    this.last=0
    this.observations=0
    this.change=0
    this.parts=rates.map(h=>({h,w:1/rates.length,
      p:spec.mass.map(x=>x/rates.length),count:new Float64Array(size)}))
  }
  update(hand,y){
    const {mass}=this.spec
    const likelihood=y===0||y===1?null:grid.map(p=>p**y*(1-p)**(1-y))
    let z=0,change=0
    for(const r of this.parts){
      const survival=this.last?(1-r.h)**(hand-this.last):1
      const restart=(1-survival)*r.w
      let integral=0
      for(let i=0;i<size;i++){
        const l=likelihood?likelihood[i]:y?grid[i]:1-grid[i]
        const fresh=restart*mass[i],next=(survival*r.p[i]+fresh)*l
        // Joint first moment of the number of eligible observations since
        // the last change. A new segment retains none of the old count.
        r.count[i]=survival*r.count[i]*l+next
        r.p[i]=next
        integral+=next
        change+=fresh*l
      }
      r.w=integral
      z+=integral
    }
    check(z>0&&Number.isFinite(z),'invalid update')
    for(const r of this.parts){
      r.w/=z
      for(let i=0;i<size;i++){r.p[i]/=z;r.count[i]/=z}
    }
    this.last=hand
    this.change=Math.min(1,change/z)
    this.observations++
  }
  forecast(hand,detail=false){
    const {mean:mu,strength,mass}=this.spec
    const pdf=detail?new Float64Array(size):null
    let mean=0,second=0,n=0
    for(const r of this.parts){
      const survival=(1-r.h)**(hand-this.last),restart=(1-survival)*r.w
      for(let i=0;i<size;i++){
        const p=grid[i],w=survival*r.p[i]+restart*mass[i]
        mean+=p*w;second+=p*p*w;n+=survival*r.count[i]
        if(detail)pdf[i]+=w
      }
    }
    const variance=Math.max(0,second-mean*mean)
    const d2=(mean-mu)**2
    const weight=n/(n+strength)*d2/(d2+variance)
    if(!detail)return {mean,n,weight}
    return Object.freeze({mean,prior:mu,n,weight,variance,change:this.change,observations:this.observations,
      low:quantile(pdf,.025),high:quantile(pdf,.975),speeds:speeds(this.parts.map(r=>r.w))})
  }
}

// Report the strongest consistent deviations without turning independent
// opportunities into a joint likelihood for correlated features.
function support(values){
  let first=0,second=0
  for(const v of values){first+=v;second+=v*v}
  return first?second/first:0
}
const prototypes={
  TAG:[.179,.135,.740],NIT:[.108,.064,.744],LAG:[.282,.223,.690],
  LoosePassive:[.366,.038,.214],Maniac:[.483,.424,.771]
}
const base=[.30,.20,.20,.20,.10]
function describe(old,events,change){
  const {vpip:[n,v],pfr:[canRaise,r],af:[m,a]}=events
  const scores=Object.values(prototypes).map(([vpip,pfr,agg],i)=>{
    const pre=!n?1:!v?1-vpip:!canRaise?vpip:r?pfr:vpip-pfr
    const post=!m?1:agg**(a/m)*(1-agg)**(1-a/m)
    return ((1-change)*old[i]+change*base[i])*(pre*post)**.6
  })
  const z=scores.reduce((a,b)=>a+b)
  return scores.map(x=>x/z)
}
const fresh=()=>({hands:0,last:0,metrics:[],channels:new Map(),types:base})
function update(person,hand,e,row){
  const put=(key,k,n,h)=>{
    if(!n)return
    if(!person.channels.has(key))person.channels.set(key,new Filter(network[k]))
    person.channels.get(key).update(hand,h/n)
  }
  for(let k=0;k<keys.length;k++){
    const [n,y]=keys[k]==='gap'?e.gap:e.counts[keys[k]]
    if(n)(person.metrics[k]??=new Filter(profiles[k])).update(hand,y/n)
  }
  // Context specialists are trained immediately. Generic and local
  // forecasts are averaged, their overlapping observations never summed.
  for(let k=0;k<network.length;k++){
    const n=row[2*k],h=row[2*k+1]
    put(k,k,n,h)
    if(k<6)put(e.pos+'/'+k,k,n,h)
  }
  for(let street=1;street<=3;street++){
    const part=e.byStreet[street]
    for(const k of [7,9]){
      const [n,h]=k===7?part.facing:part.large
      put(street+'/'+k,k,n,h)
      put(e.pos+'/'+street+'/'+k,k,n,h)
    }
  }
  const change=e.counts.vpip[0]?person.metrics[0].change:0
  person.types=describe(person.types,e.counts,change)
  person.hands++
  person.last=hand
}
function summary(p,hand){
  const metrics=Object.freeze(Object.fromEntries(keys.map((k,i)=>[k,p.metrics[i]?.forecast(hand,true)??initial[i]])))
  const trust=support(keys.filter(k=>k!=='gap').map(k=>metrics[k].weight))
  const wait=Math.max(0,hand-p.last-1)
  const retain=rates.reduce((s,h,i)=>s+(1-h)**wait*Object.values(metrics.vpip.speeds)[i],0)
  const types=Object.fromEntries(Object.keys(prototypes).map((k,i)=>[k,base[i]+retain*(p.types[i]-base[i])]))
  return Object.freeze({hands:p.hands,age:p.hands,resets:0,warning:false,trust,
    change:metrics.vpip.change,speeds:metrics.vpip.speeds,types:Object.freeze(types),metrics})
}
function projection(p,hand,pos,street){
  const out=blank(),evidence=[]
  for(let k=0;k<network.length;k++){
    const global=p.channels.get(k)?.forecast(hand)
    if(!global)continue
    const groups=k<6?[pos+'/'+k]:[street+'/'+k,pos+'/'+street+'/'+k]
    let {mean,n,weight}=global
    for(const name of groups){
      const cell=p.channels.get(name)?.forecast(hand)
      if(!cell)continue
      const share=cell.n/(cell.n+network[k].strength)
      mean+=share*(cell.mean-mean)
      weight+=share*(cell.weight-weight)
    }
    // The historical network was trained with decay .976. A continuous
    // saturation keeps its exposure on that scale without an age cutoff.
    const count=n/(1+.024*n)
    out[2*k]=count
    out[2*k+1]=count*mean
    evidence.push(weight)
  }
  return [out,support(evidence)]
}

export class AdaptiveBook{
  #players=new Map()
  #hand=0
  #open=false
  get completed(){return this.#hand}
  begin({hand,roster}){
    check(!this.#open&&Number.isSafeInteger(hand)&&hand===this.#hand+1,'unexpected hand')
    const bound=bindings(hand,roster)
    const rows=bound.map(id=>this.#players.get(id)??fresh())
    this.#open=true
    const active=()=>check(this.#open&&hand===this.#hand+1,'closed hand')
    const cache=[],contexts=new Map()
    const profile=i=>{
      active()
      check(seatOk(i),'invalid seat')
      return cache[i]??=summary(rows[i],hand)
    }
    const project=({seat,button,board})=>{
      active()
      check(seatOk(seat)&&seatOk(button)&&typeof board==='string'&&[0,6,8,10].includes(board.length),'invalid view')
      const street=board.length?board.length/2-2:0
      const key=button+'/'+street
      if(!contexts.has(key))contexts.set(key,rows.map((p,i)=>projection(p,hand,positionOf(i,button),street)))
      const mapped=contexts.get(key)
      const counts=[],trust=[]
      for(let i=0;i<9;i++){
        const [row,v]=mapped[i]
        const score=i===seat?0:Math.sqrt(profile(i).trust*v)
        counts.push(score?row.slice():blank())
        trust.push(score)
      }
      return {counts,trust,completed:hand-1}
    }
    const commit=receipt=>{
      active()
      check(receipt.bb===6&&(receipt.sequence===undefined||receipt.sequence===hand),'out-of-order settlement')
      if(receipt.roster!==undefined){
        const actual=bindings(hand,receipt.roster)
        check(bound.every((id,i)=>id===actual[i]),'changed roster within hand')
      }
      const events=handEvents(receipt),counts=countEvents(receipt)
      for(let i=0;i<9;i++)if(bound[i]!==null){
        update(rows[i],hand,events[i],counts[i])
        this.#players.set(bound[i],rows[i])
      }
      // Bound local storage on high-churn simulations; live members are
      // never evicted. This limit does not control policy strength.
      if(this.#players.size>128){
        const old=[...this.#players].sort((a,b)=>a[1].last-b[1].last)
        for(const [id] of old.slice(0,old.length-128))this.#players.delete(id)
      }
      this.#hand=hand;this.#open=false
    }
    return Object.freeze({profile,project,commit})
  }
}
