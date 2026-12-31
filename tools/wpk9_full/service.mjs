import {homedir} from 'node:os'
import {join,resolve} from 'node:path'
import {Worker} from 'node:worker_threads'
import {archive,rows} from './archive.mjs'
import {predict,validModel} from './model.mjs'
import {width} from '../wpk9_offline/train.mjs'

export const interval=100,prospective=50
export const defaultDirectory=join(homedir(),'Library','Application Support','WPK9','fulltrain-v1')
export const trainer=workerData=>new Worker(new URL('./worker.mjs',import.meta.url),{env:{},execArgv:[],workerData})
const check=(ok,msg)=>{if(!ok)throw Error('Full training: '+msg)}
function probabilities(model,row){
  const {paid,raise}=predict(model,row)
  return [1-paid,paid-raise,raise]
}
const loss=(p,y)=>p[0]**2+p[1]**2+p[2]**2+1-2*p[y]
export function compare(frames,baseline,candidate){
  const blocks=[]
  let n=0,anchor=0,model=0,logGain=0
  for(let i=0;i<frames.length;i+=5){
    let delta=0,count=0
    for(const f of frames.slice(i,i+5))for(let j=0;j<f.length;j+=width){
      const row=f.subarray(j,j+width),y=row[0]
      const a=probabilities(baseline,row),b=probabilities(candidate,row)
      const x=loss(a,y),z=loss(b,y)
      anchor+=x;model+=z;delta+=x-z
      logGain+=Math.log(Math.max(1e-12,b[y]))-Math.log(Math.max(1e-12,a[y]))
      count++
    }
    if(count)blocks.push(delta/count)
    n+=count
  }
  const k=blocks.length,mean=k?blocks.reduce((s,x)=>s+x,0)/k:0
  const se=k>1?Math.sqrt(blocks.reduce((s,x)=>s+(x-mean)**2,0)/(k*(k-1))):null
  const d=n||1
  return {n,blocks:k,baseline:anchor/d,candidate:model/d,gain:(anchor-model)/d,logGain:logGain/d,mean,se}
}
const initial=()=>({hands:0,opportunities:0,interval,trained:0,accepted:0,rejected:0,failures:0,
  rolledBack:0,late:0,lastMs:null,trainedThrough:0,trainedRows:0,attempted:0,
  activeThrough:0,activeSince:0,pendingThrough:0,pendingSince:0})
function status(s,active,job,queuedThrough){
  return {...s,modelType:active?.model.type??'online',training:!!job,trainingThrough:job?.through??0,
    validationHands:s.pendingThrough?s.hands-s.pendingSince:0,queuedThrough}
}
const wins=v=>v.blocks>=5&&v.se!==null&&v.mean>v.se&&v.gain>0&&v.logGain>0
// The validation clock starts on receipt, not on dispatch. Rollback and
// activation are only possible at the end of a completed hand.
function review(s,active,pending,batch){
  const event={at:s.hands}
  const incumbent=active
  if(active&&(s.hands-s.activeSince)%prospective===0){
    const v=compare(batch(),null,active.model)
    if(v.se!==null&&v.mean < -2*v.se&&v.gain<0&&v.logGain<0){
      event.reverted=active.through
      active=null;s.activeThrough=s.activeSince=0;s.rolledBack++
    }
  }
  if(pending&&s.hands===s.pendingSince+prospective){
    const anchor=compare(batch(),null,pending.model)
    const previous=incumbent?compare(batch(),incumbent.model,pending.model):anchor
    Object.assign(event,{through:pending.through,anchor,previous,against:incumbent?.through??0})
    if(wins(anchor)&&wins(previous)){
      active=pending;s.activeThrough=pending.through;s.activeSince=s.hands
      event.result='accepted';s.accepted++
    }else{event.result='future';s.rejected++}
    pending=null;s.pendingThrough=s.pendingSince=0
  }
  return {active,pending,event}
}
function validateReply(r,job){
  const v=r?.validation
  return r?.through===job.through&&r.fitHands===job.through&&r.fitRows===job.rows&&
    v?.trainHands===Math.floor(.8*r.fitHands)&&v.holdHands===r.fitHands-v.trainHands&&
    [v.trainRows,v.holdRows].every(n=>Number.isSafeInteger(n)&&n>=0)&&v.trainRows+v.holdRows===r.fitRows&&
    [v.loss,v.baseline,r.readMs,r.fitMs].every(x=>Number.isFinite(x)&&x>=0)&&
    validModel(r.model)&&v.rounds===r.model.trees.length
}
export class TrainingService{
  #db
  #spawn
  #s
  #active
  #pending
  #job=null
  #closed=false
  #last=null
  #events=[]
  constructor({directory=defaultDirectory,spawn=trainer}={}){
    this.#db=archive(directory)
    this.#spawn=spawn
    try{
      const db=this.#db,totals=db.totals(),s=this.#s=db.get('state')??{...initial(),...totals}
      check(s.hands===totals.hands&&s.opportunities===totals.opportunities,'history mismatch')
      this.#active=db.get('active');this.#pending=db.get('pending');this.#last=db.get('last')
      for(const [key,m] of [['active',this.#active],['pending',this.#pending]]){
        const cut=s[key+'Through'],since=s[key+'Since']
        check(!cut?!m&&since===0:m?.through===cut&&cut>0&&cut<=since&&since<=s.hands&&validModel(m.model),
          'bad saved version')
      }
      check(!this.#pending||s.hands-s.pendingSince<prospective,'invalid pending window')
      this.#launch()
    }catch(e){this.close();throw e}
  }
  get current(){return this.#active}
  #queue(){
    const s=this.#s
    return Math.floor(s.hands/interval)*interval>Math.max(s.attempted,this.#job?.through??0)?s.hands:0
  }
  status(){return status(this.#s,this.#active,this.#job,this.#queue())}
  audit(){return {...this.status(),last:structuredClone(this.#last),events:structuredClone(this.#events)}}
  #record(event){
    this.#events.push(event)
    if(this.#events.length>64)this.#events.shift()
  }
  #launch(){
    if(this.#closed||this.#job||this.#pending||!this.#queue())return
    // Coalesce missed ticks. Include even the newest hands between ticks.
    const job=this.#job={through:this.#s.hands,rows:this.#s.opportunities,start:performance.now()}
    try{
      const w=job.worker=this.#spawn({file:this.#db.file,through:job.through})
      w.once('message',r=>this.#finish(job,r))
      w.once('error',()=>this.#finish(job,null))
      w.once('exit',()=>this.#finish(job,null))
      job.timer=setTimeout(()=>this.#finish(job,null),90*60*1000)
    }catch{this.#finish(job,null)}
  }
  #finish(job,r){
    if(this.#closed||job!==this.#job)return
    clearTimeout(job.timer)
    this.#job=null
    job.worker?.terminate()
    const s={...this.#s,attempted:job.through},last={through:job.through,received:s.hands}
    let pending=null
    if(r&&validateReply(r,job)){
      s.trained++;s.lastMs=performance.now()-job.start
      s.trainedThrough=r.through;s.trainedRows=r.fitRows
      const v=r.validation
      Object.assign(last,{validation:v,fitRows:r.fitRows,fitMs:r.fitMs,readMs:r.readMs,wallMs:s.lastMs})
      if(v.trainRows&&v.holdRows&&v.loss<v.baseline){
        pending={through:r.through,model:r.model}
        s.pendingThrough=r.through;s.pendingSince=s.hands
        last.result='pending'
      }else{s.rejected++;last.result='selection'}
    }else{s.failures++;last.result='failed'}
    this.#db.transaction(()=>{
      this.#db.set('state',s);this.#db.set('pending',pending);this.#db.set('last',last)
    })
    this.#s=s;this.#last=last;this.#pending=pending
    this.#record(last)
    this.#launch()
  }
  commit(frame){
    check(!this.#closed,'closed')
    const s={...this.#s,hands:this.#s.hands+1,opportunities:this.#s.opportunities+rows(frame)}
    let result
    this.#db.transaction(()=>{
      this.#db.insert(s.hands,frame)
      let recent
      result=review(s,this.#active,this.#pending,()=>recent??=this.#db.range(s.hands-prospective+1,s.hands))
      if(this.#active!==result.active)this.#db.set('active',result.active)
      if(this.#pending!==result.pending)this.#db.set('pending',result.pending)
      this.#db.set('state',s)
    })
    this.#s=s;this.#active=result.active;this.#pending=result.pending
    if(result.event.result||result.event.reverted)this.#record(result.event)
    this.#launch()
  }
  close(){
    if(this.#closed)return
    this.#closed=true
    if(this.#job){clearTimeout(this.#job.timer);this.#job.worker?.terminate();this.#job=null}
    this.#db.close()
  }
}
// A fresh game is constructed before the previous game is torn down.
// Share only the archive, training queue and global calibration model.
const services=new Map()
export function acquire(directory=defaultDirectory){
  const key=resolve(directory)
  if(!services.has(key))services.set(key,{service:new TrainingService({directory:key}),refs:0})
  const item=services.get(key)
  item.refs++
  let open=true
  return {service:item.service,release(){
    if(open&&!--item.refs){services.delete(key);item.service.close()}
    open=false
  }}
}

// Frozen model evaluation uses the same future gate with no user archive,
// no worker and no fitting on any examination ledger.
export function frozen(snapshot){
  check(snapshot.through>0&&validModel(snapshot.model),'invalid snapshot')
  const s={...initial(),trained:1,trainedThrough:snapshot.through,pendingThrough:snapshot.through}
  let active=null,pending=snapshot
  const recent=[],events=[]
  return {
    get current(){return active},
    commit(frame){
      s.hands++;s.opportunities+=rows(frame)
      recent.push(frame)
      if(recent.length>prospective)recent.shift()
      const r=review(s,active,pending,()=>recent)
      active=r.active;pending=r.pending
      if(r.event.result||r.event.reverted)events.push(r.event)
    },
    status(){return status(s,active,null,0)},
    audit(){return {...this.status(),events:structuredClone(events)}},
    close(){recent.length=0}
  }
}
