// Private player histories are local to this lineup. The anonymous
// calibration archive may span many independent tables.
// No settled private cards or rewards are passed to the training service.
import {fileURLToPath} from 'node:url'
import {join} from 'node:path'
import {assets} from '../wpk9_combined/controller.mjs'
import {loadRoom,roomOf} from '../wpk9_v2/engine.mjs'
import {Worker,decisionInput} from '../wepoker9_worker.mjs'
import {bindings} from '../wpk9_bayes/model.mjs'
import {HybridBook} from '../wpk9_hybrid/belief.mjs'
import {OnlineFilter} from '../wpk9_recalibrated/mixture.mjs'
import {encode,categorical} from '../wpk9_recalibrated/filter.mjs'
import {example} from '../wpk9_offline/train.mjs'
import {predict} from './model.mjs'
import {acquire,compare,frozen} from './service.mjs'

const check=(v,msg)=>{if(!v)throw Error('Offline: '+msg)}
const fixed=Array.from({length:9},(_,i)=>'local-member-'+i)

class LearningBook{
  #history=new HybridBook('initiative')
  #players=new Map()
  #service
  #exclude
  #release
  #summary={handsActive:0,samples:0,used:0,baseline:0,model:0,post:[]}
  constructor({exclude,service,directory}={}){
    this.#exclude=exclude
    const lease=service?{service,release:()=>service.close()}:acquire(directory)
    this.#service=lease.service;this.#release=lease.release
  }
  get completed(){return this.#history.completed}
  status(){return this.#service.status()}
  audit(){return {...this.#service.audit(),quality:structuredClone(this.#summary)}}
  close(){this.#release()}
  begin({hand,roster}){
    const ids=bindings(hand,roster)
    const view=this.#history.begin({hand,roster:ids})
    const current=this.#service.current
    const members=ids.map(id=>this.#players.get(id)??new OnlineFilter())
    const prior=members.map(f=>f.forecast(hand))
    const at=(i,button,y)=>example(prior[i],(i+9-button)%9,y)
    const project=q=>{
      const base=view.project(q)
      const forecast=prior.map((v,i)=>{
        if(!base.trust[i])return [0,0,0]
        const {paid,raise}=predict(current?.model,at(i,q.button))
        // Use different experts' posterior concentration as a diagnostic.
        // Normalized Gini impurity is uncertainty about the expert, not
        // about the strength of a particular hand.
        const uncertainty=Math.min(1,Math.max(0,(1-v.weights.reduce((s,p)=>s+p*p,0))*4/3))
        return [paid,raise,uncertainty]
      })
      return {...base,forecast,reserve:false}
    }
    const commit=receipt=>{
      const events=encode(receipt),frame=[]
      for(const [i,id] of ids.entries())if(id!==null&&i!==this.#exclude&&events[i]>=0)
        frame.push(...at(i,receipt.button,categorical(events[i])))
      // Validate settlement and identity before mutating any learning state.
      view.commit(receipt)
      for(const [i,id] of ids.entries())if(id!==null){
        members[i].update(hand,events[i])
        this.#players.delete(id)
        this.#players.set(id,members[i])
      }
      while(this.#players.size>128)this.#players.delete(this.#players.keys().next().value)
      const row=Float64Array.from(frame)
      const v=compare([row],null,current?.model)
      const s=this.#summary
      s.samples+=v.n;s.used+=current?v.n:0;s.handsActive+=Number(!!current)
      s.baseline+=v.n*v.baseline;s.model+=v.n*v.candidate
      if(hand%100===1){
        s.post.push({samples:0,baseline:0,model:0,used:0})
        if(s.post.length>64)s.post.shift()
      }
      const w=s.post.at(-1)
      w.samples+=v.n;w.baseline+=v.n*v.baseline;w.model+=v.n*v.candidate;w.used+=current?v.n:0
      this.#service.commit(row)
    }
    return Object.freeze({project,commit,profile:view.profile,modelThrough:current?.through??0})
  }
}


const root=fileURLToPath(new URL('../../',import.meta.url))
function engine(){
  const spec=assets('full'),dir=join(root,'versions/wpk9-v2')
  const env=Object.fromEntries(Object.keys(process.env).map(k=>[k,undefined]))
  env.WPK9_PREFLOP_FILE=loadRoom(0).file
  env.WPK9_HISTORY_FILE=join(dir,'history/history.wph')
  env.WPK9_TABLE_FILE=join(dir,'table/table.wpt')
  env.WPK9_TABLE_PRICING=JSON.stringify(spec.pricing)
  return new Worker({binary:join(root,'build/wpk2_offline'),env,timeoutMs:2630})
}
const unit=v=>Number.isFinite(v)&&v>=0&&v<=1
function validate(r,q,legal,trust){
  const {fusion:f,prob,actions,action,call}=r
  const vector=x=>Array.isArray(x)&&x.length===actions.length&&x.every(unit)&&
    Math.abs(x.reduce((a,b)=>a+b,0)-1)<1e-6
  check(r.actor===q.seat&&Array.isArray(actions)&&actions.includes(action)&&actions.length<=6&&
    new Set(actions).size===actions.length&&actions.includes(f?.base)&&vector(prob)&&
    vector(f.reference)&&vector(f.response),'invalid probability vector')
  if(legal)check(call===legal.call&&(legal.raise?
    r.raise_to?.[0]===legal.min&&r.raise_to?.[1]===legal.max:!r.raise_to),'incorrect host bounds')
  check(unit(f.weight)&&unit(f.confidence)&&unit(f.riskScale)&&
    f.confidence<=Math.max(...trust)+1e-7&&f.weight<=.93*f.confidence*f.riskScale+1e-7&&
    (f.considered||!f.weight)&&
    f.tv<=f.tvBudget+1e-6&&f.cost<=f.costBudget+1e-5&&
    (!r.limited||!f.weight)&&(!f.weight?f.base===action:true),'invalid risk limits')
  let draw=q.seed/2**31,selected,tv=0
  for(const [i,a] of actions.entries()){
    check(a==='x'?!call:a==='c'||a==='f'?call>0:/^r[1-9]\d*$/.test(a)&&
      +a.slice(1)>=r.raise_to?.[0]&&+a.slice(1)<=r.raise_to?.[1],'illegal menu')
    check(Math.abs(prob[i]-((1-f.weight)*f.reference[i]+f.weight*f.response[i]))<1e-6,'mix mismatch')
    tv+=Math.abs(prob[i]-f.reference[i])*.5
    if(prob[i]>0&&draw>=0){selected=a;draw-=prob[i]}
  }
  check(selected===action&&Math.abs(f.tv-tv)<1e-6,'invalid sample')
}

export function fullLineup(options){
  const local=options===undefined||!Object.hasOwn(options,'roster')
  const book=new LearningBook(options)
  let table,worker
  try{
    table=book.begin({hand:1,roster:local?fixed:options.roster})
    worker=engine()
  }catch(e){book.close();throw e}
  let closed=false,pending=false
  const ready=()=>check(!closed&&!pending,'table busy or closed')
  const players=fixed.map((_,seat)=>{
    const stats={kind:'fulltrain',seat,decisions:0,fallbacks:0,changed:0,max_weight:.93,
      signals:{active:0,scaled:0,abstained:0,valueScale:0,count:0,capped:0,weight:0,changed:0}}
    async function analyze(input,legal){
      ready()
      const q=decisionInput(input)
      check(q.seat===seat&&roomOf(q)===0&&q.budget_ms<=2400&&
        (!q.continuation||q.continuation==='blueprint'),'wrong seat or rule')
      delete q.continuation
      const {correction,...projection}=table.project(q)
      const {completed,trust,counts}=projection
      check(completed===book.completed&&!trust[seat]&&!counts[seat].some(Boolean),'invalid projection')
      pending=true
      try{
        const r=await worker.request({...q,op:'offline',...projection})
        validate(r,q,legal,trust)
        const f=r.fusion
        f.observed=completed
        f.modelThrough=table.modelThrough
        check(f.valueScale===1&&f.riskScale===1,'unexpected risk multiplier')
        stats.signals.active+=Number(f.modelThrough>0)
        if(f.considered){
          stats.signals.scaled+=Number(f.valueScale<.999)
          stats.signals.abstained+=Number(f.valueScale===0)
          stats.signals.valueScale+=f.valueScale
        }
        f.correction=correction
        f.trust=trust
        stats.decisions++
        stats.signals.count+=Number(f.considered)
        stats.signals.weight+=f.weight
        stats.signals.capped+=Number(f.protected)
        stats.changed+=Number(f.base!==r.action)
        stats.signals.changed=stats.changed
        return r
      }finally{pending=false}
    }
    return Object.freeze({analyze,
      async decide(q,legal){
        check(Number.isInteger(legal?.call)&&legal.call>=0,'missing host call')
        try{return await analyze(q,legal)}
        catch(e){
          stats.fallbacks++
          return {action:legal.call?'f':'x',fallback:e.message}
        }
      },
      stats(){return structuredClone({...stats,hands:book.completed})}
    })
  })
  return {players,status:()=>book.status(),audit:()=>book.audit(),
    profiles(observer){
      ready()
      check(Number.isInteger(observer)&&observer>=0&&observer<9,'unknown observer')
      return fixed.map((_,i)=>i===observer?null:table.profile(i))
    },
    complete(receipt,nextRoster){
      ready()
      check(!local||nextRoster===undefined,'cannot replace fixed practice seats')
      check(receipt.sequence===book.completed+1,'unexpected hand')
      const roster=local?fixed:bindings(receipt.sequence+1,nextRoster)
      table.commit(receipt)
      table=book.begin({hand:book.completed+1,roster})
    },
    close(){if(!closed){closed=true;book.close();worker.close()}}
  }
}
export function trialSeat(seat,snapshot){
  check(Number.isInteger(seat)&&seat>=0&&seat<9,'invalid seat')
  const x=fullLineup({service:frozen(snapshot),exclude:seat}),p=x.players[seat]
  return {decide:p.decide,observe:r=>x.complete(r),close:x.close,
    stats(){const s=p.stats();return {...s,learning:{...x.audit(),signals:s.signals}}}}
}
