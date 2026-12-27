// Decision capability for a verified local frame. No coordinate or click API.
import {statSync,readFileSync} from 'node:fs'
import {createHash} from 'node:crypto'
import {resolve} from 'node:path'
import {BookWorker} from '../tools/wepoker9_book.mjs'
import {Worker,defaultBinary,decisionInput} from '../tools/wepoker9_worker.mjs'
import {Replay,scopeOf,epochOf,watchSnapshot,freeze,legalOf,digest} from './tracker.mjs'

const check=(ok,reason)=>{if(!ok)throw Error('Vision engine: '+reason)}
const positive=n=>Number.isInteger(n)&&n>0
const stamp=file=>{
  const {dev,ino,size,mtimeNs,ctimeNs}=statSync(file,{bigint:true})
  return [dev,ino,size,mtimeNs,ctimeNs].join('/')
}
const key=(q,{pot,legal})=>digest([q,pot,legal.call,legal.raise,legal.min,legal.max])
function request(s,{seed,iterations,budget_ms,continuation='research'}) {
  check(positive(iterations)&&iterations<=1000000&&positive(budget_ms)&&budget_ms<=2400&&
    ['research','prior','blueprint'].includes(continuation),'invalid search options')
  return decisionInput({...s.q,seed,iterations,budget_ms,continuation})
}

// Worker.decide intentionally turns IPC faults into check/fold for synthetic
// matches. Such a transport fallback must never reach the screen executor.
function validated(reply,q,{legal:l,pot},source,allowPaired) {
  if(reply?.actor===undefined&&reply?.fallback==='timeout') throw Error('Vision engine: transport timeout')
  check(reply&&reply.actor===q.seat&&reply.pot===pot&&reply.call===l.call,'missing or mismatched decision')
  const {action,method,raise_to:bounds,fallback,limited}=reply
  check(l.raise?Array.isArray(bounds)&&bounds.length===2&&bounds[0]===l.min&&bounds[1]===l.max:
    bounds===undefined,'wrong raise boundaries')
  check((action==='x'&&l.call===0)||((action==='f'||action==='c')&&l.call>0)||
    (l.raise&&typeof action==='string'&&/^r[1-9][0-9]*$/.test(action)&&
      Number(action.slice(1))>=l.min&&Number(action.slice(1))<=l.max),'illegal action')
  check(Array.isArray(reply.actions)&&reply.actions.includes(action),'action missing from menu')
  if(source==='book') {
    check(method==='wpk9_book_v1'&&q.continuation==='research'&&!q.board&&limited===false&&
      reply.visits>=32&&reply.effective_visits>=24&&reply.seeds>=2&&reply.max_tv<=.20+1e-12,
      'unsupported book')
  } else if(q.continuation!=='research') {
    check(method==='wpk9_'+q.continuation+'_v4'&&limited===false&&reply.iterations===0,'invalid fast policy')
  } else if(method==='river_call_enumeration_ignore_folded_ranges') {
    check(limited===undefined&&q.board.length===10&&!l.raise&&l.call&&
      Number.isFinite(reply.call_minus_fold),'invalid heads-up river answer')
  } else if(method==='wpk9_joint_river_call_v3') {
    check(limited===false&&q.board.length===10&&!l.raise&&l.call&&reply.joint_samples>=16&&
      Number.isFinite(reply.joint_call_delta),'invalid joint river answer')
  } else {
    check(method==='wpk9_research_v4'&&limited===false&&reply.iterations===q.iterations,
      'unknown method or limited search')
    if(fallback==='paired_multiway') {
      check(allowPaired&&reply.baseline_samples===128&&reply.baseline_action===action,'paired fallback refused')
      return reply
    }
    if(fallback==='forced_or_dominated') {
      check(reply.actions.length===1,'unverified forced action')
      return reply
    }
    check(reply.visits>=32&&reply.effective_visits>=24,'insufficient support')
  }
  check(fallback===undefined,'unsupported fallback')
  return reply
}

function branches(s) {
  const hero=s.q.seat
  if(s.actor===hero||s.folded[hero]||!s.stacks[hero]) return []
  // Predict only immediately preceding active actors and one same-street step.
  for(let i=(s.actor+1)%9;i!==hero;i=(i+1)%9)
    if(!s.folded[i]&&s.stacks[i]) return []
  const {call,raise,min,max}=s.legal
  const paths=call?['f','c']:['x']
  if(raise) {
    const price=s.bets[s.actor]+call
    const size=s.street===0?3*price:price+Math.round((s.pot+call)*.6)
    paths.push('r'+Math.min(max,Math.max(min,size)))
  }
  return paths
}

export class Engine {
  #worker
  #book
  #binary
  #stamp
  #sha
  #settings
  #allowPaired
  #ttl
  #bgReplay
  #bgWorker
  #window
  #pending
  #last
  #closed=false
  #stats={book_hits:0,ponder_hits:0,foreground:0,failures:0,windows:0,submitted:0,completed:0,
    discarded:0,cancelled:0,expired:0}
  constructor({book,binary=defaultBinary,timeoutMs=2800,allowPaired=true,ttlMs=6000}={}) {
    check(positive(ttlMs)&&ttlMs<=9000&&typeof allowPaired==='boolean','invalid settings')
    this.#ttl=ttlMs
    this.#allowPaired=allowPaired
    this.#binary=resolve(binary)
    this.#settings={binary:this.#binary,timeoutMs}
    this.#stamp=stamp(this.#binary)
    this.#sha=createHash('sha256').update(readFileSync(this.#binary)).digest('hex')
    if(book!==undefined) this.#book=new BookWorker(book,this.#settings)
    this.#worker=new Worker(this.#settings)
    this.#check()
  }
  get stats(){return {...this.#stats,book:this.#book?.stats,running:!!this.#window?.running,
    cached:this.#window?.cache.size??0}}
  #check() {
    check(!this.#closed,'closed')
    check(stamp(this.#binary)===this.#stamp,'engine changed, open a new session')
  }
  #halt(w) {
    if(w.running) {
      this.#stats.cancelled++
      this.#bgWorker?.close()
      this.#bgReplay?.close()
      this.#bgWorker=this.#bgReplay=undefined
      w.running=false
    }
    w.stopped=true
    w.unwatch()
  }
  #drop() {
    const w=this.#window
    if(!w) return
    this.#window=undefined
    this.#halt(w)
    clearTimeout(w.timer)
    w.cache.clear()
  }
  #open(w) {
    return this.#window===w&&!w.stopped&&performance.now()<w.expires&&!this.#closed
  }
  ponder(snapshot,opts) {
    this.#check()
    const scope=scopeOf(snapshot)
    const moves=branches(snapshot)
    if(this.#pending||!moves.length) {this.#drop();return 0}
    const q=request(snapshot,opts)
    const signature=key(q,snapshot)
    if(this.#window?.scope===scope&&this.#window.signature===signature&&this.#open(this.#window))
      return moves.length
    this.#drop()
    const w=this.#window={scope,epoch:epochOf(snapshot),signature,cache:new Map(),expires:performance.now()+this.#ttl,
      stopped:false,running:true}
    w.unwatch=watchSnapshot(snapshot,()=>this.#halt(w))
    w.timer=setTimeout(()=>{
      if(this.#window===w){this.#stats.expired++;this.#drop()}
    },this.#ttl)
    w.timer.unref()
    this.#stats.windows++
    void this.#predict(snapshot,q,moves,w)
    return moves.length
  }
  async #predict(snapshot,q,moves,w) {
    try {
      const replay=this.#bgReplay??=new Replay()
      for(const move of moves) {
        if(!this.#open(w)) break
        const next={...q,actions:[...q.actions,[snapshot.actor,move]]}
        const s=await replay.inspect(next)
        if(!this.#open(w)) break
        if(s.closed||s.street!==snapshot.street||s.actor!==q.seat) continue
        const turn={pot:s.pot,legal:legalOf(s)}
        const worker=this.#bgWorker??=new Worker({...this.#settings,background:true})
        this.#stats.submitted++
        const reply=await worker.decide(next,turn.legal)
        if(!this.#open(w)) break
        this.#check()
        try {
          validated(reply,next,turn,'ponder',this.#allowPaired)
          w.cache.set(key(next,turn),reply)
          this.#stats.completed++
        } catch { this.#stats.discarded++ }
      }
    } catch {if(this.#open(w)) this.#stats.discarded++}
    finally {w.running=false}
  }
  async decide(snapshot,opts) {
    const started=performance.now()
    this.#check()
    const scope=scopeOf(snapshot)
    check(snapshot.actor===snapshot.q.seat,'not hero turn')
    const q=request(snapshot,opts)
    const signature=key(q,snapshot)
    if(this.#last?.scope===scope&&this.#last.hash===snapshot.hash) {
      check(this.#last.signature===signature,'already sampled this turn')
      return this.#last.value
    }
    check(!this.#pending,'foreground busy')
    const w=this.#window
    let source='engine'
    let result
    try {
      if(!q.board&&q.continuation==='research') result=this.#book?.lookup(q,snapshot.legal)
      if(result) source='book'
      else if(w&&w.scope===scope&&w.epoch===epochOf(snapshot)&&performance.now()<w.expires&&w.cache.has(signature)) {
        result=w.cache.get(signature)
        source='ponder'
      }
    } finally {this.#drop()}
    const task=this.#pending={}
    const unwatch=watchSnapshot(snapshot,()=>this.cancel())
    try {
      if(!result) {
        this.#stats.foreground++
        result=await this.#worker.decide(q,snapshot.legal)
      }
      this.#check()
      check(this.#pending===task&&scopeOf(snapshot)===scope,'cancelled')
      validated(result,q,snapshot,source,this.#allowPaired)
      if(source==='book') this.#stats.book_hits++
      if(source==='ponder') this.#stats.ponder_hits++
      const value=freeze({...result,source,state_hash:snapshot.hash,engine_sha256:this.#sha,
        decision_ms:Math.ceil(performance.now()-started)})
      this.#last={scope,hash:snapshot.hash,signature,value}
      return value
    } catch(err) {
      this.#stats.failures++
      throw err
    } finally {
      unwatch()
      if(this.#pending===task) this.#pending=undefined
    }
  }
  cancel() {
    this.#drop()
    if(this.#pending) {
      this.#pending=undefined
      this.#worker.close()
      if(!this.#closed) this.#worker=new Worker(this.#settings)
    }
  }
  close() {
    this.#closed=true
    this.cancel()
    this.#worker.close()
    this.#book?.close()
    this.#bgReplay?.close()
    this.#bgWorker?.close()
    this.#last=undefined
  }
}
