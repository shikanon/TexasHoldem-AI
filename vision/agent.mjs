// Separate process, with no handle to Trainer, the browser, fixtures or deal.
// A screenshot grants at most one mouse/keyboard operation. A final input
// additionally consumes a unique durable reservation.
import {isDeepStrictEqual as same} from 'node:util'
import {Reader,calibrate} from './perception/reader.mjs'
import {Tracker,Replay} from './tracker.mjs'
import {Engine} from './engine.mjs'
import {Journal} from './journal.mjs'
import {guard,verifyAck} from './guard.mjs'
import {closeHand} from './settlement.mjs'
import {options} from './options.mjs'
const now=()=>performance.timeOrigin+performance.now()
const check=(ok,msg)=>{if(!ok)throw Error('Agent: '+msg)}

export class Agent {
  constructor(cfg,palette){
    const cal=calibrate(palette)
    this.version=cal.version
    this.reader=new Reader(cal,cfg)
    this.cfg=cfg
    this.log=new Journal(cfg.database,{room:cfg.room,run:cfg.run})
    try {
      this.replay=new Replay()
      this.engine=new Engine({book:cfg.book})
      this.hand=0
      this.intents=[]
    } catch(e){this.close();throw e}
  }
  close(){
    try {
      const reserved=this.pending?.id??this.plan?.id
      if(reserved)this.log.unknown(reserved,'no_receipt')
    } finally {
      this.pending=null
      this.tracker?.close()
      this.replay?.close()
      this.engine?.close()
      this.log.close()
    }
  }
  begin(frame){
    const {hero,mode,ante,room,run,depthBB}=this.cfg
    check(frame.hand===this.hand+1&&frame.street===0,'new hand required')
    if(this.hand)check(frame.button===(this.button+1)%9,'button discontinuity')
    const stacks=this.balance?.map((v,i)=>{
      const pos=(9+i-frame.button)%9
      return v<ante+(pos===1?3:pos===2?6:0)?depthBB*6:v
    })??this.cfg.startStack??depthBB*6
    this.tracker=new Tracker({hero,ante,mode:mode==='native'?'flop_only':mode,
      session_id:run,room,replay:this.replay,startStack:stacks})
    this.hand=frame.hand
    this.button=frame.button
    this.index=-1
    this.intents=[]
  }
  end(seen,fee){
    this.balance=seen.stacks
    this.tracker.close()
    this.tracker=null
    this.engine.cancel()
    return {type:'end',hand:this.hand,intents:this.intents,stacks:seen.stacks,pot:seen.pot,fee,engine:this.engine.stats}
  }
  reserve(hash) {
    const p=this.plan
    check(p&&!p.id&&!this.pending&&p.snap.hash===hash&&now()-p.first<9250,'unexpected reservation')
    const {snap,decision,initial}=p
    const {allowAllIn,maxChips,hero}=this.cfg
    // Preview validation only. No screenshot or input capability is returned.
    // The durable transaction can be slow. Capture AFTER it and revalidate
    // against identical pixels on a separate, short-lived input lease.
    const {amount}=guard(snap,decision,initial,initial,{phase:'choice',elapsedMs:now()-p.first,
      ageMs:0,allowAllIn,maxChips})
    p.id=this.log.reserve({hand:this.hand,turn:snap.turn_seq,hash,seat:hero,action:decision.action,amount})
    return {type:'reserved'}
  }
  async process({png,at,captured,submittedAt}) {
    const seen=this.reader.read(png),{frame}=seen
    const {hero,allowInput,policy,allowAllIn,maxChips}=this.cfg
    if(this.plan){
      check(this.plan.id,'missing durable reservation')
      const {snap,decision,initial,phase,first}=this.plan
      const command=guard(snap,decision,initial,seen,{phase,allowAllIn,maxChips,elapsedMs:now()-first,ageMs:now()-captured})
      if(command.final) {
        this.pending={...this.plan,command}
        this.plan=null
      }else {
        this.plan.phase={choice:'edit',edit:'focus',focus:'filled'}[phase]
        check(this.plan.phase,'wrong raise transition')
      }
      return {type:'input',command,first,expires:Math.min(first+9800,captured+150)}
    }
    const nextHand=!this.tracker&&!seen.closed
    check(seen.ackSeq===(nextHand?0:this.intents.length+Number(!!this.pending)),'action count mismatch')
    if(!this.pending)check(seen.ack===(this.receipt??''),'changed receipt')
    if(this.pending) {
      const {initial,command,first}=this.pending
      check(submittedAt>=first&&submittedAt-first<10000&&at>=submittedAt,'stale submit')
      verifyAck(initial,seen,command)
    } else check(submittedAt===null,'unsolicited submit')
    let snap,settled
    if(!seen.closed){
      if(!this.tracker)this.begin(frame)
      snap=await this.tracker.observe(frame)
      check(snap.turn_seq===this.index+1,'missing or repeated turn')
      this.index=snap.turn_seq
      this.last=snap
    } else {
      check(this.last&&this.tracker&&seen.hand===this.hand,'unbound settlement')
      settled=await closeHand(this.replay,this.last,seen,this.cfg.mode,this.pending?.decision.action)
      check(settled,'uncertain settlement')
    }
    if(this.pending){
      const {snap:prior,decision,opts,id,first}=this.pending
      const {action,source,engine_sha256}=decision
      if(snap)check(same(snap.q.actions.at(-1),[hero,action]),'wrong public move')
      const latencyMs=submittedAt-first
      this.receipt=seen.ack
      this.log.confirm(id,{evidence:'visible_action',ms:Math.ceil(now()-first)})
      this.intents.push({index:prior.turn_seq,action,source,engine_sha256,options:opts,latencyMs})
      this.pending=null
    }
    if(seen.closed){
      this.last=null
      this.receipt=''
      return this.end(seen,settled.fee)
    }
    if(this.cfg.step&&submittedAt!==null)return {type:'stepped'}
    const observation={frame,actions:snap.q.actions}
    if(frame.actor!==hero) {
      if(this.cfg.ponder)this.engine.ponder(snap,options(policy,this.hand,snap.turn_seq+1))
      return {type:'advance',observation}
    }
    check(seen.controls.stage==='choice'&&seen.controls.seconds>=5,'no time for decision')
    const opts=options(policy,this.hand,snap.turn_seq)
    const decision=await this.engine.decide(snap,opts)
    check(now()-at<9000&&decision.state_hash===snap.hash,'decision expired')
    const {action,source,method,decision_ms}=decision
    const proposal={action,source,method,decision_ms,hand:this.hand,turn:snap.turn_seq,hash:snap.hash,
      street:snap.street,allIn:(action==='c'&&snap.legal.call===snap.stacks[hero])||
      (action.startsWith('r')&&Number(action.slice(1))===snap.legal.max)}
    this.log.note({hand:this.hand,kind:'decision',detail:{turn:snap.turn_seq,source,decision_ms:Math.ceil(decision_ms)}})
    if(this.cfg.step) {
      const {street,pot,call,hole,board}=frame
      const c=guard(snap,decision,seen,seen,{phase:'choice',elapsedMs:now()-at,ageMs:0,allowAllIn,maxChips})
      proposal.confirm={street,pot,call,hole,board,role:c.role,amount:c.amount,seconds:seen.controls.seconds,
        rect:[c.x-116,c.y-29,232,58]}
    }
    if(allowInput)this.plan={snap,decision,initial:seen,phase:'choice',first:at,opts}
    return {type:allowInput?'verify':'preview',proposal,observation}
  }
}
if(process.send){
  let agent,busy=false,failed=false
  const stop=()=>{agent?.close();agent=null}
  process.on('disconnect',stop)
  process.on('message',async m=>{
    if(failed||busy){process.exitCode=1;process.disconnect();return}
    busy=true
    try {
      if(m.type==='init'&&!agent){
        agent=new Agent(m.cfg,m.palette)
        process.send({type:'ready',version:agent.version})
      }else if(m.type==='reserve'&&agent)process.send(agent.reserve(m.hash))
      else if(m.type==='frame'&&agent)process.send(await agent.process(m))
      else if(m.type==='stop'){stop();process.disconnect()}
      else throw Error('invalid agent packet')
    }catch(e){
      failed=true
      stop()
      process.send({type:'error',message:e.message},()=>process.disconnect())
    }finally{busy=false}
  })
}
