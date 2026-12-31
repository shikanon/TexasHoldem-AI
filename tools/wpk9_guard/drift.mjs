// V4. Runs after settlement, with one observation per member, hand and
// opportunity channel. Uses only the same public prefixes that V2 can see.
import {readFileSync} from 'node:fs'
import {ContextModel} from '../wpk9_context/predict.mjs'
import {bindings} from '../wpk9_bayes/model.mjs'

const cfg=Object.freeze(JSON.parse(readFileSync(new URL('./guard.json',import.meta.url))))
const positive=x=>Number.isFinite(x)&&x>0
const fraction=x=>positive(x)&&x<1
if(cfg.format!=='wpk9-guard-drift-v1'||
   ![cfg.fastRetention,cfg.slowRetention,cfg.enter,cfg.leave,cfg.reliabilityRetention].every(fraction)||
   cfg.fastRetention>=cfg.slowRetention||cfg.enter+cfg.leave>=1||
   ![cfg.pseudoCount,cfg.evidenceMass,cfg.maxLogRatio].every(positive))throw Error('Invalid drift parameters')
const fixed=Array.from({length:9},(_,i)=>'guard-sim-'+i)
const prior=cfg.enter/(cfg.enter+cfg.leave)
const clip=x=>Math.min(cfg.maxLogRatio,Math.max(-cfg.maxLogRatio,x))
const reliability=()=>({mass:0,logOdds:0})
const expert=()=>({seen:[0,0,0],expected:[0,0,0]})
const player=()=>({p:prior,channels:Array.from({length:4},()=>[expert(),expert()]),
  pre:reliability(),post:reliability()})

// Tilt each legal class of the local V1 distribution by a regularised
// observed/expected frequency ratio. This avoids interpreting every
// increase in folds against a higher price as a strategy change.
function scoreAndLearn(state,{shared,y},retention){
  let total=0,actual=0
  for(let i=0;i<3;i++){
    const a=state.seen[i],b=state.expected[i]
    const v=shared[i]*(cfg.pseudoCount+a)/(cfg.pseudoCount+b)
    total+=v
    if(i===y)actual=v
    state.seen[i]=retention*a+Number(i===y)
    state.expected[i]=retention*b+shared[i]
  }
  return actual/total
}

function assess(q,f){
  // Relative predictive log score of V2 vs V1, measured before fitting
  // the outcome. Shrink evidence when V2 itself has weak support.
  q.mass=cfg.reliabilityRetention*q.mass+f.trust
  q.logOdds=cfg.reliabilityRetention*q.logOdds+clip(Math.log(f.personal[f.y]/f.shared[f.y]))
}
const confidence=q=>q.mass/(q.mass+cfg.evidenceMass)/(1+Math.exp(-q.logOdds))
const signal=p=>Math.max(0,(p-prior)/(1-prior))
function reduceSupport(q,keep){
  q.mass*=keep
  // Erasing contrary evidence could *increase* confidence in a poor
  // forecast. Only another real prediction may repair a negative score.
  if(q.logOdds>0)q.logOdds*=keep
}
function update(state,row){
  // One latent fast/slow state per person. Experts retain separate
  // histories and never borrow action counts from other channels.
  for(const [k,f] of row.entries()){
    if(!f)continue
    const [fast,slow]=state.channels[k]
    const a=scoreAndLearn(fast,f,cfg.fastRetention)
    const b=scoreAndLearn(slow,f,cfg.slowRetention)
    const before=signal(state.p)
    const p=state.p*(1-cfg.leave)+(1-state.p)*cfg.enter
    const evidence=Math.exp(clip(Math.log(a/b)))
    state.p=p*evidence/(p*evidence+1-p)
    // Only an increase in change evidence can reduce old support.
    // A sustained elevated signal does not repeatedly erase fresh
    // observations. No preflop move creates postflop skill or calls.
    const keep=1-Math.max(0,signal(state.p)-before)
    reduceSupport(state.pre,keep)
    reduceSupport(state.post,keep)
    assess(k<2?state.pre:state.post,f)
  }
}

export class DriftBook {
  #roster
  #hero
  #model
  #players=new Map()
  constructor({hero=null,roster=fixed}={}){
    this.#hero=hero
    this.#roster=bindings(1,roster)
    this.#model=new ContextModel({hero,roster})
  }
  get completed(){return this.#model.completed}
  observe(receipt,nextRoster){
    const next=nextRoster===undefined?this.#roster:bindings(this.completed+2,nextRoster)
    const rows=new Map()
    // ContextModel validates the whole receipt and commits only if every
    // action is valid. Keep the drift state untouched on a rejected receipt.
    this.#model.observe(receipt,nextRoster,f=>{
      const id=this.#roster[f.seat]
      const paid=f.shared[1]>0
      if(id===null||(!paid&&!f.shared[2]))return
      const k=f.street?(paid?2:3):Number(f.acted)
      const row=rows.get(id)??[]
      if(!row[k])row[k]=f
      rows.set(id,row)
    })
    for(const [id,row] of rows){
      const state=this.#players.get(id)??player()
      update(state,row)
      this.#players.delete(id)
      this.#players.set(id,state)
    }
    while(this.#players.size>128)this.#players.delete(this.#players.keys().next().value)
    this.#roster=next
  }
  snapshot(){
    return this.#roster.map((id,i)=>{
      const s=i===this.#hero?null:this.#players.get(id)
      return s?{signal:signal(s.p),quality:confidence(s.pre),postQuality:confidence(s.post)}
        :{signal:0,quality:0,postQuality:0}
    })
  }
}
