// Public observations only. A caller simulating future responses must
// provide the simulated prefix, never later actions from a historical hand.
import {readFileSync} from 'node:fs'
import {bindings} from '../wpk9_bayes/model.mjs'

const ensure=(ok,msg)=>{if(!ok)throw Error('Context: '+msg)}
const validSeat=s=>Number.isInteger(s)&&s>=0&&s<=8
const positive=x=>Number.isFinite(x)&&x>0
const legal=s=>2*Number(s.call>0)+Number(s.can_raise!==false)
const norm=([a,b,c])=>{const z=a+b+c;return [a/z,b/z,c/z]}
let model
function fitted(){
  if(!model){
    model=JSON.parse(readFileSync(new URL('./fit.json',import.meta.url)))
    ensure(model.format==='wpk9-public-context-v1'&&model.hands===32552&&
      positive(model.strength)&&model.rows,'bad model')
  }
  return model
}

// Decimal paths begin with the legal action mask. Adjacent depth levels
// supply progressively more specific counts, keeping sparse spots pooled.
// A return to the same player is distinct from their first turn.
export function keys(s){
  const {seat,button,street=0,raises=0,calls=0,acted=false,call,pot,live=9}=s
  const price=call===0?0:8*call<=pot?1:3*call<=pot?2:3
  const size=live<=2?0:live<=4?1:2,pos=(seat+9-button)%9
  const r=Math.min(raises,2),c=Math.min(calls,2)
  const path=street?[legal(s),street,+acted,size,price,r,c,pos]:
    [legal(s),0,+acted,r,c,pos,price,size]
  for(let j=1;j<path.length;j++)path[j]+=10*path[j-1]
  return path
}

export function pooled(path,rows,strength){
  const mask=path[0]
  let p=mask===3?[1/3,1/3,1/3]:mask===2?[.5,.5,0]:mask===1?[.5,0,.5]:[1,0,0]
  for(const k of path){
    const counts=rows[k]
    if(!counts)break
    const w=k<10?3:strength
    p=norm([counts[0]+p[0]*w,counts[1]+p[1]*w,counts[2]+p[2]*w])
  }
  return p
}

// Latent categorical odds relative to the local population forecast.
// The neutral, tighter, loose/passive, loose/aggressive and intermediate
// hypotheses are intentionally few and shared across all players.
const odds=[[1,1,1],[1,.34,.38],[1,2.8,.45],[1,1.7,3.8],[1,.45,1.7],
  [1,1.3,.25],[1,.82,6],[1,3.4,1.25]]
const prior=[.30,.13,.11,.10,.09,.09,.08,.10]
const hazard=.012
function adjust(p,j,y){
  const o=odds[j]
  return p[y]*o[y]/(p[0]*o[0]+p[1]*o[1]+p[2]*o[2])
}
// Conditional hazards are per opportunity, not per hands dealt. The
// posterior of a reset grows when the fresh model predicted y better.
function update(state,p,y,hand){
  let alpha=0,beta=0
  const run=[]
  const weight=prior.map((v,j)=>{
    const like=adjust(p,j,y)
    const fresh=like*v,old=like*(state?.weight[j]??v)
    alpha+=fresh
    beta+=old
    const mass=old*(1-hazard)+fresh*hazard
    // Track the conditional expectation of the run length in each
    // state. A move to a new style can quickly erase old confidence.
    run[j]=1+(state?.run[j]??0)*(1-hazard)*old/mass
    return mass
  })
  const mass=alpha*hazard+beta*(1-hazard),change=alpha*hazard/mass
  const n=state?run.reduce((total,x,j)=>total+x*weight[j],0)/mass:1
  return {weight:weight.map(x=>x/mass),run,n,change,hand}
}
function estimate(shared,state){
  if(!state)return {shared,personal:shared.slice(),n:0,trust:0,change:0}
  const {n,change,weight}=state
  const trust=n/(n+6)
  const population=[0,0,0],tilted=[0,0,0]
  for(let j=0;j<odds.length;j++){
    const w=weight[j]*(1-hazard)+prior[j]*hazard
    for(let y=0;y<3;y++){
      const value=adjust(shared,j,y)
      population[y]+=prior[j]*value
      tilted[y]+=w*value
    }
  }
  // Recenter so that the prior mixture alone never shifts a calibrated
  // public forecast. Structural zeros remain zero for every posterior.
  const personal=norm(shared.map((p,y)=>p?p*tilted[y]/population[y]:0))
  for(let y=0;y<3;y++)personal[y]=shared[y]+trust*(personal[y]-shared[y])
  return {shared,personal,n,trust,change}
}

// Independent evidence streams prevent cheap limps and free checks
// from being counted as defensive calls against a later raise.
function channel(s){
  if(!s.street)return s.acted?1:0
  return s.call?2:3
}
const fixed=Array.from({length:9},(_,i)=>'context-fixed-'+i)
export class ContextModel {
  #member=new Map()
  #roster
  #hero
  #hand=0
  #fit=fitted()
  constructor({hero=null,roster=fixed}={}){
    ensure(hero===null||validSeat(hero),'invalid hero')
    this.#hero=hero
    this.#roster=bindings(1,roster)
  }
  get completed(){return this.#hand}
  predict(s){
    ensure(validSeat(s.seat)&&validSeat(s.button)&&Number.isFinite(s.call)&&s.call>=0&&
      positive(s.pot)&&[0,1,2,3].includes(s.street??0),'invalid public context')
    const {rows,strength}=this.#fit
    const shared=pooled(keys(s),rows,strength)
    const id=this.#roster[s.seat]
    return estimate(shared,s.seat===this.#hero?null:this.#member.get(id)?.[channel(s)])
  }
  observe({sequence,button,actions},nextRoster,callback){
    // Forced posts can leave nobody with an action. Advance the roster
    // and hand number but register no evidence in that case.
    ensure(sequence===this.#hand+1&&validSeat(button)&&Array.isArray(actions)&&
      actions.length<=2048,'invalid receipt')
    const roster=nextRoster===undefined?this.#roster:bindings(sequence+1,nextRoster)
    let raises=0,calls=0,street=0,live=9,seen=0
    // Update at most once per player and channel in a hand. All scored
    // decisions use the model from before the hand, even on later streets.
    const staged=new Map()
    for(const a of actions){
      const {seat,action,call,pot,can_raise}=a
      ensure(validSeat(seat)&&Number.isInteger(a.street)&&a.street>=street&&a.street<=3&&
        typeof can_raise==='boolean'&&typeof action==='string'&&
        (/^r[1-9][0-9]*$/.test(action)?can_raise:call>0?action==='f'||action==='c':action==='x'),
        'invalid action')
      if(a.street!==street){street=a.street;raises=0;calls=0;seen=0}
      const acted=!!(seen&(1<<seat)),id=this.#roster[seat]
      const context={seat,button,street,raises,calls,acted,call,pot,can_raise,live}
      const y=action[0]==='r'?2:action==='c'?1:0
      if(seat!==this.#hero){
        const k=channel(context),next=staged.get(id)
        const learn=id!==null&&(call>0||can_raise)&&next?.[k]?.hand!==sequence
        if(callback||learn){
          const f=this.predict(context)
          if(learn){
            const row=next??(this.#member.get(id)?.slice()??[])
            row[k]=update(row[k],f.shared,y,sequence)
            staged.set(id,row)
          }
          callback?.({...f,seat,street,acted,y})
        }
      }
      seen|=1<<seat
      if(action==='f')live--
      if(y===1)calls++
      if(y===2)raises++
    }
    for(const [id,row] of staged){
      this.#member.delete(id)
      this.#member.set(id,row)
    }
    while(this.#member.size>128)this.#member.delete(this.#member.keys().next().value)
    this.#hand=sequence
    this.#roster=roster
  }
}
