// Private local simulator. Only the match director holds unrevealed cards.
// Every branch uses the same initial stacks, rank/suit permutation and
// indexed action draws. There is no endpoint for importing a live decision.
import {randomInt} from 'node:crypto'
import {fileURLToPath} from 'node:url'
import {Worker} from '../wepoker9_worker.mjs'
import {NinePlayer,rules} from '../wpk9_v2/engine.mjs'
import {observedLineup,personal} from './lineup.mjs'
import {prospective} from '../wpk9_offline/service.mjs'
import {choices} from './contenders.mjs'
import {lineup as generations} from '../wpk9_generations/seat.mjs'
import {selection} from './graduation.mjs'
import {Notebook} from './notebook.mjs'
import {populationModes,populationStyle} from './population.mjs'

const seats=Array.from({length:9},(_,i)=>i)
const check=(v,msg)=>{if(!v)throw Error(msg)}
const sum=a=>a.reduce((s,v)=>s+v,0)
const referee=fileURLToPath(new URL('../../build/wpk2_referee',import.meta.url))
export function dealer(){
  return new Worker({binary:referee,timeoutMs:1800,
    env:Object.fromEntries(Object.keys(process.env).map(k=>[k,undefined]))})
}
function pack(){
  const cards=[...'cdhs'].flatMap(s=>[...'23456789TJQKA'].map(r=>r+s))
  for(let i=cards.length-1;i>0;i--){
    const j=randomInt(i+1)
    const tmp=cards[i];cards[i]=cards[j];cards[j]=tmp
  }
  const keys=new Map()
  return {hands:seats.map(i=>cards.slice(2*i,2*i+2).join('')),board:cards.slice(18,23).join(''),
    key(a,street,index){
      const k=[a,street,index].join('/')
      if(!keys.has(k))keys.set(k,randomInt(2**31))
      return keys.get(k)
    }}
}
const visible=(cards,z)=>z.done&&z.live.length>1?cards.board:
  cards.board.slice(0,z.street?2*(z.street+2):0)
function legal(a,l){
  if(a==='c'||a==='f')return l.call>0
  if(a==='x')return !l.call
  return l.raise&&typeof a==='string'&&/^r[1-9][0-9]{0,8}$/.test(a)&&
    +a.slice(1)>=l.min&&+a.slice(1)<=l.max
}
function command(q,keys){
  check(q&&typeof q==='object'&&!Array.isArray(q)&&Object.keys(q).length===keys.length&&
    keys.every(k=>Object.hasOwn(q,k)),'invalid command')
}
function view(r){
  const {done,street,actor,live,stack,bets,paid,pot,returned,legal}=r
  return {done,street,actor,live,stack,bets,paid,pot,returned,legal}
}
// Expose only observer 0's aggregate estimates. Keep the local roster,
// model internals and all other observers' histories inside the process.
function publicProfiles(rows,style){
  const dynamic=style!=='bayes'
  const metrics=['vpip','pfr','gap','threeBet','af','wtsd','foldCbet','fold3bet']
  const types=['TAG','NIT','LAG','LoosePassive','Maniac']
  check(Array.isArray(rows)&&rows.length===9&&rows[0]===null,'invalid profile view')
  return rows.map((p,seat)=>{
    if(!seat)return null
    const {hands,age,trust,resets,warning}=p
    return {hands,age,trust,resets,warning,
      ...(dynamic?{change:p.change,
        speeds:{stable:p.speeds.stable,slow:p.speeds.slow,fast:p.speeds.fast}}:{}),
      types:Object.fromEntries(types.map(key=>[key,p.types[key]])),
      metrics:Object.fromEntries(metrics.map(key=>{
        const {n,mean,prior,weight,low,high,observations}=p.metrics[key]
        const item={n,mean,prior,weight,low,high}
        if(dynamic&&key==='vpip')item.observations=observations
        return [key,item]
      }))}
  })
}
// Do not export training records, model parameters or worker internals.
function publicLearning(status,style){
  const {hands,interval,training,trained,accepted,rejected,
    activeThrough,pendingThrough,lastMs,failures,rolledBack,late}=status
  const base={hands,interval,prospective,training,trained,accepted,rejected,
    activeThrough,pendingThrough,lastMs,failures,rolledBack,late}
  if(style!=='fulltrain')return base
  const {opportunities,trainingThrough,trainedThrough,trainedRows,validationHands,queuedThrough,modelType}=status
  return {...base,opportunities,trainingThrough,trainedThrough,trainedRows,validationHands,queuedThrough,modelType}
}
function fresh(){
  return {played:0,manual:0,auto:0,human:0,shadow:0,compared:0,different:0,
    decisions:0,longest:0,limited:0,fallbacks:0}
}
function line(room,stack,button){
  return {room,stack,button,actions:[],events:[],reviews:[],z:null}
}
function snapshot(t){return {room:t.room,stack:t.stack,button:t.button,actions:t.actions}}
const tallyWarning=(t,r)=>{
  t.decisions++
  t.longest=Math.max(t.longest,r.elapsed)
  t.limited+=Number(!!r.limited)
  t.fallbacks+=Number(!!r.fallback)
}

export class Practice {
  #selection=selection()
  #pool=populationModes()
  #worker=dealer()
  #engine
  #deal
  #table
  #hand=0
  #revision=0
  #room=0
  #depth=100
  #archive=[]
  #notebook
  #carried=0
  #summary=fresh()
  #busy=false
  #closed=false
  #finished
  #first
  #auto=false
  #timing=fresh()
  #defaultDealer
  #fullDirectory
  constructor({makePack=pack,fullDirectory}={}){
    this.#defaultDealer=makePack
    this.#fullDirectory=fullDirectory
  }
  startDefault(){
    return this.accept({op:'start',revision:0,room:0,depth:100,style:this.#selection.style})
  }
  async #turn(t){
    const r=await this.#worker.request({...snapshot(t),op:'turn'})
    check(sum(r.paid)===r.pot&&sum(r.stack)+r.pot===sum(t.stack),'unbalanced pot')
    t.z=r
  }
  async #decision(t){
    const {z,events}=t
    const a=z.actor
    const index=events.filter(e=>e.seat===a&&e.street===z.street).length
    const q={...rules[t.room],stack:t.stack,seat:a,button:t.button,actions:t.actions,
      board:visible(this.#deal,z),hole:this.#deal.hands[a],seed:this.#deal.key(a,z.street,index)}
    const start=performance.now()
    const r=await this.#engine.decide(q,z.legal)
    const elapsed=performance.now()-start
    check(legal(r.action,z.legal),'illegal model action')
    const out={action:r.action,elapsed,fallback:r.fallback??null,limited:!!r.limited,
      searched:!!r.experiment?.adopted}
    if(a===0){
      out.actions=r.actions??[]
      out.prob=r.prob??[]
      out.iterations=r.iterations??0
      if(r.fusion&&personal(this.#engine.style)){
        const {considered,weight,protected:capped,reference,response,confidence,tv,base,observed,trust}=r.fusion
        out.fusion={bayes:true,considered,weight,protected:capped,reference,response,confidence,tv,base,observed,trust}
        if(this.#engine.style==='adaptive'){
          out.fusion.adaptive=true
          out.fusion.support=r.fusion.support
        }else if(['guard4','response5','focus6','selective7'].includes(this.#engine.style)){
          const style=this.#engine.style
          const {signal,quality,mix,edge,attempted,accepted,moved,error,samples,original,
            priced,gain,margin,strength}=r.fusion[style]
          // Settled hero reviews receive only scalar diagnostics. Never
          // expose the target identity, per-seat signals or engine errors.
          const trace={signal,quality,mix,edge,attempted,accepted,moved,error,samples,original}
          if(style==='selective7'){
            trace.priced=priced
            if(!q.board&&Number.isFinite(strength))trace.strength=strength
          }else if(style==='focus6'){
            trace.priced=priced
            if(priced&&!error&&!q.board)Object.assign(trace,{gain,margin})
          }
          out.fusion[style]=trace
        }else if(this.#engine.style.startsWith('context')){
          // Only the hero's settled review receives these scalar diagnostics.
          // Simulated deals, identities and per-seat model state stay private.
          const {contextVersion,correction,context,personal:shift,worlds,replies,reraises,penalty}=r.fusion
          check(this.#engine.style==='context'+contextVersion,'wrong context version')
          Object.assign(out.fusion,{contextVersion,correction,context,personal:shift,worlds,replies,reraises,penalty})
        }else if(this.#engine.learning){
          const {modelThrough,correction,riskScale,valueScale,valueEdge,valueSpread}=r.fusion
          Object.assign(out.fusion,{[this.#engine.style]:true,modelThrough,correction,riskScale,valueScale,valueEdge,valueSpread})
        }else if(this.#engine.style==='hybrid'||this.#engine.style==='recalibrated'){
          out.fusion.correction=r.fusion.correction
          if(this.#engine.style==='recalibrated'){
            out.fusion.recalibrated=true
            out.fusion.riskScale=r.fusion.riskScale
          }else out.fusion.hybrid=true
        }
      }else if(r.fusion)out.fusion=r.fusion
      if(r.balance){out.balance=r.balance;out.priorAction=r.priorAction}
      if(r.balanceSkip)out.balanceSkip=r.balanceSkip
      if(r.route){
        out.route=r.route
        out.known=r.known
        out.historyHands=this.#carried+this.#hand-1
      }
    }
    return out
  }
  async #step(t,a,model){
    const {actor:seat,street,legal:l,pot,stack}=t.z
    check(legal(a,l),'illegal wager')
    const cost=a==='c'?l.call:a[0]==='r'?+a.slice(1)-t.z.bets[seat]:0
    const event={seat,street,action:a,pot,call:l.call,stack:stack[seat],cost,allin:cost===stack[seat]&&cost>0}
    if(model){
      tallyWarning(this.#timing,model)
      Object.assign(event,{ms:model.elapsed,limited:model.limited,fallback:model.fallback,searched:model.searched})
    }
    t.events.push(event)
    t.actions.push([seat,a])
    await this.#turn(t)
  }
  async #award(t){
    const {z}=t
    check(z.done,'open hand')
    const showdown=z.live.length>1
    const show=this.#deal.hands.map((h,i)=>showdown&&z.live.includes(i)?h:null)
    const r=await this.#worker.request({...snapshot(t),op:'award',show,board:showdown?this.#deal.board:''})
    const {net,won,next,fee}=r.result
    check(sum(net)===-fee&&sum(won)+fee===z.pot&&next.every((x,i)=>t.stack[i]+net[i]===x),
      'unbalanced practice award')
    return {...r.result,show}
  }
  async #advance(){
    const t=this.#table
    while(!t.z.done&&(t.z.actor!==0||this.#auto)){
      const model=await this.#decision(t)
      if(t.z.actor===0)t.reviews.push(this.#describe(t,model.action,model))
      await this.#step(t,model.action,model)
    }
    if(t.z.done)await this.#finish()
  }
  #describe(t,action,r){
    const {z}=t
    return {step:t.events.length,street:z.street,board:visible(this.#deal,z),pot:z.pot,call:z.legal.call,
      stack:z.stack[0],legal:z.legal,played:action,...r}
  }
  async #finish(){
    const t=this.#table
    const actual=await this.#award(t)
    // Replay from the start. Do not expose the model policy to the browser
    // until the human line has already been fully settled.
    const other=line(t.room,t.stack,t.button)
    await this.#turn(other)
    let first=null
    while(!other.z.done){
      const i=other.events.length
      const r=await this.#decision(other)
      if(first===null){
        const entry=t.events[i]
        check(entry?.seat===other.z.actor&&entry.pot===other.z.pot,'different public prefix')
        if(entry.action!==r.action)first={step:i,seat:entry.seat,human:entry.action,model:r.action,
          street:entry.street,issue:entry.seat!==0||!!entry.fallback||!!r.fallback}
      }
      await this.#step(other,r.action,r)
    }
    const shadow=await this.#award(other)
    if(first===null)check(JSON.stringify(shadow)===JSON.stringify(actual),'mismatched duplicate')
    await this.#engine.complete?.(snapshot(t),this.#carried+this.#hand)
    const invalid=!!first?.issue||this.#timing.fallbacks>0||this.#timing.limited>0||
      (this.#auto&&first!==null)
    const summary=this.#summary
    summary.played++
    if(this.#auto)summary.auto++
    else summary.manual++
    if(!this.#auto&&!invalid){
      if(t.reviews.length)this.#notebook?.append(snapshot(t))
      summary.compared++
      summary.human+=actual.net[0]
      summary.shadow+=shadow.net[0]
      summary.different+=Number(first!==null)
    }
    for(const k of ['decisions','fallbacks','limited'])summary[k]+=this.#timing[k]
    summary.longest=Math.max(summary.longest,this.#timing.longest)
    this.#finished={actual,auto:this.#auto,invalid,first,reviews:t.reviews,timing:this.#timing,
      shadow:{net:shadow.net[0],fee:shadow.fee,pot:other.z.pot,board:visible(this.#deal,other.z),
        events:other.events}}
    this.#archive.unshift({hand:this.#hand,hole:this.#deal.hands[0],button:t.button,
      board:visible(this.#deal,t.z),stack:t.stack,events:t.events,final:this.#finished})
    if(this.#archive.length>100)this.#archive.pop()
  }
  async #begin(){
    this.#hand++
    const button=(this.#hand+5)%9
    const reserve=this.#depth*6
    const prior=this.#finished?.actual.next
    const ante=this.#room<3?3:6
    const stack=seats.map(i=>{
      const needed=ante+(i===(button+1)%9?3:i===(button+2)%9?6:0)
      return prior&&prior[i]>=needed?prior[i]:reserve
    })
    this.#first=stack.map((v,i)=>prior&&prior[i]<v?v-prior[i]:0)
    this.#deal=this.#defaultDealer()
    this.#table=line(this.#room,stack,button)
    this.#finished=undefined
    this.#timing=fresh()
    this.#auto=false
    await this.#turn(this.#table)
    await this.#advance()
  }
  #public(){
    const t=this.#table
    const style=this.#engine.style??'static'
    const eligible=this.#room===0?this.#selection.accepted.includes(style):
      this.#engine.spec.status==='validated_offline'
    const last=this.#archive.slice(0,100).map(r=>({
      hand:r.hand,hole:r.hole,net:r.final.actual.net[0],ai:r.final.shadow.net,
      auto:r.final.auto,invalid:r.final.invalid,button:r.button
    }))
    return structuredClone({revision:this.#revision,hand:this.#hand,room:this.#room,
      model:this.#engine.spec.file,status:!this.#carried&&this.#depth===100&&eligible?'validated_offline':'research',
      style,selection:this.#selection,pool:this.#pool,lineup:this.#engine.mode??Array(9).fill('plain'),
      ...(personal(style)?{profiles:publicProfiles(this.#engine.profiles(),style)}:{}),
      ...(this.#engine.learning?{learning:publicLearning(this.#engine.learning(),style)}:{}),
      observed:this.#engine.observed??0,
      carried:this.#carried,remembered:this.#notebook?.length??0,
      depth:this.#depth,button:t.button,initial:t.stack,refill:this.#first,...view(t.z),
      hole:this.#deal.hands[0],board:visible(this.#deal,t.z),events:t.events,
      canWatch:!t.z.done&&!t.reviews.length,final:this.#finished,summary:this.#summary,last})
  }
  read(){
    check(!this.#busy&&this.#table&&!this.#closed,'practice unavailable')
    return this.#public()
  }
  history(n){
    check(!this.#busy&&!this.#closed&&Number.isInteger(n),'invalid history request')
    const row=this.#archive.find(x=>x.hand===n)
    check(row,'round unavailable')
    return structuredClone(row)
  }
  notebook(){
    check(!this.#busy&&!this.#closed&&this.#notebook,'no saved observations')
    return this.#notebook.dump()
  }
  async resume(q){
    check(!this.#busy&&!this.#closed&&q?.op==='resume'&&q.revision===this.#revision,
      'expired practice turn')
    command(q,['op','revision','notebook'])
    check(!personal(this.#engine?.style),'practice notebook lacks member identities')
    this.#busy=true
    let next
    try{
      next=observedLineup(Notebook.style(q.notebook))
      const book=await Notebook.reload(q.notebook,next)
      check(!this.#closed,'practice closed during restore')
      const depth=q.notebook.depth
      this.#engine?.close()
      this.#engine=next
      this.#reset(0,depth,book)
      await this.#begin()
      this.#revision++
      return this.#public()
    }catch(e){
      // A corrupt import may not invalidate the currently open table.
      if(next&&this.#engine===next)this.close()
      else next?.close()
      throw e
    }finally{this.#busy=false}
  }
  #reset(room,depth,book){
    this.#room=room
    this.#depth=depth
    this.#hand=0
    this.#summary=fresh()
    this.#archive=[]
    this.#finished=undefined
    this.#carried=book?.length??0
    this.#notebook=book
  }
  async accept(q){
    check(!this.#busy&&!this.#closed&&q&&q.revision===this.#revision,'expired practice turn')
    const op=q.op
    if(op==='start'){
      const fields=['op','revision','room','depth']
      if(Object.hasOwn(q,'style'))fields.push('style')
      if(['round','generations'].includes(q.style)&&Object.hasOwn(q,'substitute'))fields.push('substitute')
      command(q,fields)
      if(Object.hasOwn(q,'substitute'))check(typeof q.substitute==='string'&&
        (q.style==='generations'?generations:choices()).includes(q.substitute),
        'unknown substitute')
      check(Number.isInteger(q.room)&&rules[q.room]&&[25,100,250].includes(q.depth),'unknown practice room')
      check(!Object.hasOwn(q,'style')||q.style==='static'||q.room===0&&
        (['heads','field','mixed','round','fusion','balance'].includes(q.style)||personal(q.style)||
          this.#pool&&(q.style==='generations'||populationStyle(q.style))),'unavailable practice mode')
    }else{
      command(q,op==='play'?['op','revision','action']:['op','revision'])
      const t=this.#table
      check(t&&(op==='next'?!!this.#finished:!t.z.done&&t.z.actor===0&&
        (op==='watch'&&!t.reviews.length||op==='play'&&legal(q.action,t.z.legal))),'illegal practice turn')
    }
    this.#busy=true
    try{
      if(op==='start'){
        const next=q.style&&q.style!=='static'?observedLineup(q.style,q.substitute,this.#fullDirectory):new NinePlayer(q.room)
        this.#engine?.close()
        this.#engine=next
        const remember=['fusion','balance'].includes(q.style)||populationStyle(q.style)
        this.#reset(q.room,q.depth,remember?new Notebook(q.depth,q.style):undefined)
        await this.#begin()
      }else if(op==='next')await this.#begin()
      else if(op==='watch'){
        this.#auto=true
        await this.#advance()
      }else{
        const t=this.#table
        const model=await this.#decision(t)
        tallyWarning(this.#timing,model)
        t.reviews.push(this.#describe(t,q.action,model))
        await this.#step(t,q.action)
        await this.#advance()
      }
      this.#revision++
      return this.#public()
    }catch(error){
      // A failed transition is not eligible for replay or further play.
      this.close()
      throw error
    }finally{this.#busy=false}
  }
  close(){this.#closed=true;this.#worker.close();this.#engine?.close()}
}
