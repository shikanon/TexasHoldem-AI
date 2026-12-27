// Physical seats only. No DOM, private opponent data or future cards.
import {spawn} from 'node:child_process'
import {createHash} from 'node:crypto'
import {fileURLToPath} from 'node:url'

const seats=Array.from({length:9},(_,i)=>i)
const seat=x=>Number.isInteger(x)&&x>=0&&x<9
const chips=x=>Number.isInteger(x)&&x>=0&&x<=2147483647
const nine=(x,fn)=>Array.isArray(x)&&x.length===9&&seats.every(i=>fn(x[i],i))
const sum=xs=>xs.reduce((a,b)=>a+b,0)
const token=x=>typeof x==='string'&&/^(?:f|x|c|r[1-9][0-9]{0,9})$/.test(x)
const check=(ok,reason)=>{if(!ok)throw Error('Tracker: '+reason)}
export const digest=value=>createHash('sha256').update(JSON.stringify(value)).digest('hex')

export function freeze(x) {
  if(x && typeof x==='object'&&!Object.isFrozen(x)) {
    for(const y of Object.values(x)) freeze(y)
    Object.freeze(x)
  }
  return x
}

function actionsOf(xs) {
  check(Array.isArray(xs)&&xs.length<=2048,'invalid action history')
  return Array.from(xs,p=>{
    check(Array.isArray(p)&&p.length===2&&seat(p[0])&&token(p[1]),'invalid public action')
    return [p[0],p[1]]
  })
}

function publicInput(q) {
  const {profile,sb,bb,button,stack,actions}=q
  check(['wpk9-each-1sb','wpk9-each-1bb'].includes(profile)&&chips(sb)&&sb>0&&chips(bb)&&
    bb>sb&&seat(button)&&nine(stack,chips)&&chips(sum(stack)),'invalid public start')
  return {profile,sb,bb,button,stack:Array.from(stack),actions:actionsOf(actions)}
}

function validateState(q,s) {
  check(s && typeof s==='object'&&!Array.isArray(s),'invalid replay response')
  if(s.error) throw Error('Tracker: replay rejected '+s.error)
  check(s.profile===q.profile && nine(s.dealt,(v,i)=>v===i) &&
    Array.isArray(s.live)&&s.live.length>=1&&s.live.every((v,i)=>seat(v)&&(!i||s.live[i-1]<v))&&
    chips(s.street)&&s.street<=3&&chips(s.pot)&&nine(s.stack,chips)&&nine(s.bet,chips)&&
    nine(s.returned,chips)&&nine(s.paid,(n,i)=>chips(n)&&n+s.stack[i]===q.stack[i]&&n>=s.bet[i])&&
    sum(s.paid)===s.pot,'incoherent replay state')
  if(s.closed===true) check(s.actor===-1,'terminal actor')
  else {
    check(s.closed===false&&s.live.includes(s.actor)&&s.stack[s.actor]>0&&chips(s.call)&&
      s.call===Math.min(s.stack[s.actor],Math.max(...s.bet)-s.bet[s.actor]),'invalid replay turn')
    if(s.raise_to!==undefined) {
      const a=s.raise_to
      check(Array.isArray(a)&&a.length===2&&a.every(chips)&&a[0]>Math.max(...s.bet)&&
        a[1]===s.bet[s.actor]+s.stack[s.actor]&&a[0]<=a[1],'invalid replay bounds')
    }
  }
  return freeze(s)
}

// The C++ public replay protocol has no request_id. Keep only one request
// outstanding and destroy its pipe generation on any transport failure.
export class Replay {
  #child
  #pending
  #closed=false
  #binary
  #timeout
  constructor({binary=fileURLToPath(new URL('../build/wepoker9_replay',import.meta.url)),timeoutMs=900}={}) {
    check(chips(timeoutMs)&&timeoutMs>0&&timeoutMs<=2400,'invalid replay timeout')
    this.#binary=binary
    this.#timeout=timeoutMs
  }
  #stop(child,why) {
    if(!child||this.#child!==child) return
    const p=this.#pending
    this.#pending=this.#child=undefined
    if(p) {clearTimeout(p.timer);p.reject(Error('Tracker: '+why))}
    child.stdin.destroy()
    child.stdout.destroy()
    if(child.exitCode===null&&child.signalCode===null) child.kill('SIGKILL')
  }
  #start() {
    const child=this.#child=spawn(this.#binary,[],{stdio:['pipe','pipe','ignore']})
    const fail=()=>this.#stop(child,'replay disconnected')
    child.on('error',fail)
    child.stdin.on('error',fail)
    child.stdout.on('error',fail)
    child.once('close',fail)
    child.stdout.once('end',fail)
    child.stdout.setEncoding('utf8')
    child.stdout.on('data',bytes=>{
      if(this.#child!==child) return
      const p=this.#pending
      if(!p) return this.#stop(child,'unsolicited replay response')
      p.text+=bytes
      const end=p.text.indexOf('\n')
      if(p.text.length>65536||(end!==-1&&end!==p.text.length-1))
        return this.#stop(child,'unexpected replay framing')
      if(end===-1) return
      if(performance.now()>=p.due) return this.#stop(child,'replay timeout')
      let r
      try { r=JSON.parse(p.text) } catch { return this.#stop(child,'invalid replay JSON') }
      clearTimeout(p.timer)
      this.#pending=undefined
      p.resolve(r)
    })
    return child
  }
  async inspect(q) {
    check(!this.#closed&&!this.#pending,'replay unavailable')
    const request=publicInput(q)
    const child=this.#child??this.#start()
    const state=await new Promise((resolve,reject)=>{
      const timer=setTimeout(()=>this.#stop(child,'replay timeout'),this.#timeout)
      this.#pending={text:'',due:performance.now()+this.#timeout,timer,resolve,reject}
      try {child.stdin.write(JSON.stringify(request)+'\n')}
      catch {this.#stop(child,'replay write failed')}
    })
    return validateState(request,state)
  }
  close(){ this.#closed=true;this.#stop(this.#child,'replay closed') }
}

export function legalOf(s) {
  return {call:s.call,raise:!!s.raise_to,min:s.raise_to?.[0]??null,max:s.raise_to?.[1]??null}
}

// Authorization never comes from the hash alone. Cloning a snapshot cannot
// manufacture authority to call the engine. Each Tracker covers one deal.
const permits=new WeakMap()
export function scopeOf(snapshot) {
  const grant=permits.get(snapshot)
  check(grant,'stale or unverified snapshot')
  return grant.scope
}
export function epochOf(snapshot) {
  scopeOf(snapshot)
  return permits.get(snapshot).epoch
}
export function watchSnapshot(snapshot,onChange) {
  scopeOf(snapshot)
  const {listeners}=permits.get(snapshot)
  listeners.add(onChange)
  return ()=>listeners.delete(onChange)
}
function revoke(snapshot) {
  const grant=permits.get(snapshot)
  if(!grant) return
  permits.delete(snapshot)
  for(const fn of grant.listeners) fn()
  grant.listeners.clear()
}

// Only extract authenticated visible fields. Discard arbitrary extra fields.
function read(frame,cfg) {
  const {hand,street,actor,button,hole,board,pot,stacks,bets,folded,call,canRaise,ante,bb}=frame
  check(chips(hand)&&hand>0&&chips(street)&&street<=3&&seat(actor)&&seat(button)&&chips(pot)&&
    ante===cfg.ante&&bb===cfg.bb,'wrong room, hand, actor or street')
  check(typeof hole==='string'&&hole.length===4&&typeof board==='string'&&board.length===[0,6,8,10][street]&&
    /^(?:[23456789TJQKA][cdhs])+$/.test(hole+board)&&
    new Set((hole+board).match(/../g)).size===(hole.length+board.length)/2,'invalid visible cards')
  check(nine(stacks,chips)&&nine(folded,x=>typeof x==='boolean')&&!folded[actor]&&stacks[actor]>0&&
    nine(bets,(v,i)=>chips(v)||(v===null&&folded[i]))&&chips(sum(stacks)+pot),'invalid nine-seat observation')
  check(actor===cfg.hero ? chips(call)&&typeof canRaise==='boolean' :
    call===null&&canRaise===null,'missing or unexpected hero controls')
  return {hand,street,actor,button,hole,board,pot,stacks:Array.from(stacks),bets:Array.from(bets),
    folded:Array.from(folded),call,canRaise}
}
function matches(s,f,hero) {
  return !s.closed&&s.actor===f.actor&&s.street===f.street&&s.pot===f.pot&&
    (s.actor!==hero||(s.call===f.call&&!!s.raise_to===f.canRaise))&&
    seats.every(i=>s.stack[i]===f.stacks[i]&&s.live.includes(i)!==f.folded[i]&&
      (f.bets[i]===null||s.bet[i]===f.bets[i]))
}

// In two actions an actor may close a street and immediately lead the next
// one. Keep the passive transition even if a second wager consumed chips.
function candidates(s,f) {
  if(s.closed||s.street>f.street||s.pot>f.pot) return []
  const i=s.actor, delta=s.stack[i]-f.stacks[i]
  if(f.folded[i]) return s.call&&delta===0?['f']:[]
  if(delta<s.call) return []
  const tokens=[]
  if(delta===s.call||s.street<f.street) tokens.push(s.call?'c':'x')
  const amount=s.bet[i]+delta
  if(s.raise_to&&amount>=s.raise_to[0]&&amount<=s.raise_to[1]) tokens.push('r'+amount)
  return tokens
}

export class Tracker {
  #cfg
  #replay
  #owns
  #scope=Object.freeze({})
  #epoch=0
  #last
  #current
  #busy=false
  #closed=false
  constructor({hero,ante,mode,sb=3,bb=6,rounding='floor',allocation='proportional',startStack,
    session_id='',room='',replay}={}) {
    check(seat(hero)&&[sb,bb].includes(ante)&&chips(sb)&&sb>0&&chips(bb)&&bb>sb&&
      ['fixed100','flop_only','every_hand'].includes(mode)&&['floor','nearest','ceil'].includes(rounding)&&
      ['proportional','main_first'].includes(allocation)&&typeof session_id==='string'&&typeof room==='string',
      'invalid configuration')
    if(chips(startStack)) startStack=Array(9).fill(startStack)
    if(startStack!==undefined) {
      check(nine(startStack,chips)&&chips(sum(startStack)),'invalid startStack')
      startStack=Array.from(startStack)
      check(startStack.every(n=>n>=ante),'short forced post')
    }
    this.#cfg=freeze({hero,ante,mode,sb,bb,rounding,allocation,startStack,session_id,room})
    this.#owns=!replay
    this.#replay=replay??new Replay()
  }
  async #recover(last,f) {
    const found=[]
    let tried=0
    const walk=async (s,prefix,depth)=>{
      for(const move of candidates(s,f)) {
        check(++tried<=32,'action recovery limit')
        const actions=[...prefix,[s.actor,move]]
        const next=await this.#replay.inspect({...last.q,actions})
        if(matches(next,f,this.#cfg.hero)) found.push({s:next,q:{...last.q,board:f.board,actions}})
        if(depth<2) await walk(next,actions,depth+1)
      }
    }
    await walk(last.s,last.q.actions,1)
    check(found.length===1,found.length?'ambiguous action history':'no matching history in two actions')
    return found[0]
  }
  // visibleActions, if provided, must be the independently read *complete*
  // public log, excluding forced posts. Mid-hand binding also needs startStack.
  async observe(frame,{visibleActions}={}) {
    check(!this.#closed&&!this.#busy,'unavailable')
    this.#busy=true
    try {
      const f=read(frame,this.#cfg)
      const history=visibleActions===undefined?undefined:actionsOf(visibleActions)
      const {hero,ante,mode,sb,bb,rounding,allocation,startStack,session_id,room}=this.#cfg
      const last=this.#last
      let record
      if(last) {
        check(f.hand===last.hand&&f.button===last.q.button&&f.hole===last.q.hole&&
          f.board.startsWith(last.q.board),'hand, seat or card drift')
        check(sum(f.stacks)+f.pot===sum(last.q.stack),'chip inventory drift')
        const n=last.q.actions.length
        if(history) check(history.length>=n&&last.q.actions.every(([i,a],j)=>
          history[j][0]===i&&history[j][1]===a),'conflicting public log')
        if(matches(last.s,f,hero)&&(!history||history.length===n)) {
          if(this.#current) return this.#current
          record=last
        }
      }
      revoke(this.#current)
      this.#current=undefined
      if(!record) {
        if(last&&!history) record=await this.#recover(last,f)
        else {
          check(last||startStack||!history?.length,'unknown starting balances')
          const stack=last?.q.stack??startStack??f.stacks.map((n,i)=>{
            const pos=(i+9-f.button)%9
            return n+ante+(pos===1?sb:pos===2?bb:0)
          })
          const q={op:'decide',profile:ante===sb?'wpk9-each-1sb':'wpk9-each-1bb',
            sb,bb,button:f.button,stack,actions:history??[],board:f.board,mode,rounding,allocation,
            seat:hero,hole:f.hole}
          const s=await this.#replay.inspect(q)
          check(matches(s,f,hero),'observations disagree with public replay')
          record={s,q}
        }
      }
      check(!this.#closed,'closed')
      const {s,q}=record
      const snapshot=freeze({q,legal:legalOf(s),actor:s.actor,pot:s.pot,hand:f.hand,street:s.street,
        turn_seq:q.actions.length,stacks:s.stack,bets:s.bet,live:s.live,folded:f.folded,paid:s.paid,
        returned:s.returned,hash:digest([session_id,room,f.hand,q])})
      this.#last={s,q,hand:f.hand}
      this.#current=snapshot
      permits.set(snapshot,{scope:this.#scope,epoch:this.#epoch,listeners:new Set()})
      return snapshot
    } catch(err) {
      // A later good read may prove the original turn again. Keep its sampled
      // decision but never carry predictions across a failed observation.
      this.#epoch++
      revoke(this.#current)
      this.#current=undefined
      throw err
    } finally { this.#busy=false }
  }
  close() {
    this.#closed=true
    revoke(this.#current)
    this.#current=undefined
    if(this.#owns) this.#replay.close()
  }
}
