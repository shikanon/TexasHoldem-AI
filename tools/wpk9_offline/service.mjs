import {Worker} from 'node:worker_threads'
import {compare,validModel,maximum} from './train.mjs'

export const interval=100,prospective=50
export function trainer(){
  return new Worker(new URL('./learn_worker.mjs',import.meta.url),{env:{},execArgv:[]})
}
// Background completions can only stage candidates. retire() and commit()
// are invoked by the settlement path and are the only adoption boundaries.
export class TrainingService{
  #spawn
  #events=[]
  #frames=[]
  #worker=null
  #job=null
  #timer
  #closed=false
  #candidate=null
  #active=null
  #s={hands:0,interval,trained:0,accepted:0,rejected:0,failures:0,rolledBack:0,late:0,lastMs:null}
  constructor(spawn=trainer){this.#spawn=spawn}
  get current(){return this.#active}
  status(){
    return {...this.#s,training:!!this.#job,activeThrough:this.#active?.through??0,
      pendingThrough:this.#candidate?.through??0}
  }
  audit(){return {...this.status(),events:structuredClone(this.#events.map(({start,...e})=>e))}}
  #retire(failed){
    clearTimeout(this.#timer)
    if(failed&&this.#job){
      this.#s.failures++
      this.#job.result='failed'
    }
    const w=this.#worker
    this.#job=null;this.#worker=null
    w?.terminate()
  }
  #receive(w,result){
    if(!this.#job||w!==this.#worker||this.#closed)return
    const job=this.#job
    if(result?.through!==job.through||!validModel(result?.beta)||!Number.isFinite(result.computeMs)||
      !Number.isFinite(result.fitMs)||!Number.isFinite(result.hold?.gain)||typeof result.eligible!=='boolean'){
      this.#retire(true)
      return
    }
    clearTimeout(this.#timer)
    this.#job=null
    this.#s.trained++
    this.#s.lastMs=performance.now()-job.start
    delete job.start
    const {seen,split,hold,computeMs,fitMs}=result
    Object.assign(job,{seen,split,hold,computeMs,fitMs,wallMs:this.#s.lastMs})
    if(result.eligible){
      job.result='pending'
      this.#candidate={through:job.through,beta:Object.freeze(result.beta),job}
    }else{
      job.result='holdout'
      this.#s.rejected++
    }
  }
  #launch(){
    const through=this.#s.hands
    const job={through,start:performance.now(),result:'training',cold:!this.#worker}
    this.#events.push(job)
    if(this.#events.length>64)this.#events.shift()
    this.#job=job
    try{
      if(!this.#worker){
        const w=this.#worker=this.#spawn()
        w.on('message',r=>this.#receive(w,r))
        const lost=()=>{if(this.#worker===w)this.#retire(true)}
        w.on('error',lost);w.on('exit',lost)
      }
      this.#timer=setTimeout(()=>this.#retire(true),30000)
      this.#worker.postMessage({through,frames:this.#frames})
      job.enqueueMs=performance.now()-job.start
    }catch{this.#retire(true)}
  }
  #review(){
    const batch=this.#frames.slice(-prospective)
    const challenger=this.#candidate
    if(this.#job&&this.#s.hands===this.#job.through+prospective){
      this.#s.late++
      this.#retire(true)
    }
    // Independent future block for rollback. The frozen online mixture is
    // always available, even after the table has seen several promotions.
    if(this.#active){
      const v=compare(batch,null,this.#active.beta)
      if(v.se!==null&&v.mean < -2*v.se&&v.gain<0&&v.logGain<0){
        this.#active.job.revertedAt=this.#s.hands
        this.#active=null
        this.#s.rolledBack++
      }
    }
    if(!challenger||challenger.through+prospective!==this.#s.hands)return
    const {beta,job}=challenger
    const anchor=compare(batch,null,beta)
    const incumbent=this.#active?compare(batch,this.#active.beta,beta):anchor
    const wins=v=>v.blocks>=5&&v.se!==null&&v.mean>v.se&&v.gain>0&&v.logGain>0
    Object.assign(job,{anchor,incumbent,against:this.#active?.through??0})
    if(wins(anchor)&&wins(incumbent)){
      this.#active=challenger
      job.result='accepted'
      this.#s.accepted++
    }else{
      job.result='future'
      this.#s.rejected++
    }
    this.#candidate=null
  }
  commit(frame){
    if(this.#closed)throw Error('training service closed')
    this.#frames.push(frame)
    if(this.#frames.length>maximum)this.#frames.shift()
    this.#s.hands++
    if(this.#s.hands%prospective===0)this.#review()
    if(this.#spawn&&this.#s.hands%interval===0)this.#launch()
  }
  close(){
    if(!this.#closed){
      this.#closed=true
      this.#retire(false)
      this.#frames=[];this.#candidate=null;this.#active=null
    }
  }
}
