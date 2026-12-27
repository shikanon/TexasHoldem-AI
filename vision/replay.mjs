import {closeHand} from './settlement.mjs'
// Offline, read-only replay of a local Trainer diagnostic bundle. Deliberately
// no imports from run, Agent, room, browser, native driver or scoring modules.
import {readFileSync,writeFileSync,lstatSync,readdirSync} from 'node:fs'
import {resolve,join} from 'node:path'
import {createHash} from 'node:crypto'
import {DatabaseSync} from 'node:sqlite'
import {isDeepStrictEqual as same,parseArgs} from 'node:util'
import {Reader,calibrate,chairs} from './perception/reader.mjs'
import {decode} from './perception/png.mjs'
import {Tracker,Replay} from './tracker.mjs'
import {Engine} from './engine.mjs'
import {guard,verifyAck} from './guard.mjs'
import {options} from './options.mjs'
import {defaultBinary} from '../tools/wepoker9_worker.mjs'

const sha=b=>createHash('sha256').update(b).digest('hex')
const sum=xs=>xs.reduce((a,b)=>a+b,0)
const count=(n,max=2147483647)=>Number.isInteger(n)&&n>=0&&n<=max
const name=n=>String(n).padStart(6,'0')+'.png'
class Refusal extends Error {
  constructor(code,field){super(code);this.field=field}
}
function check(ok,code,field){if(!ok)throw new Refusal(code,field)}
function file(path,max=16*1024*1024) {
  const f=lstatSync(path)
  check(f.isFile()&&f.size>0&&f.size<=max,'invalid_file')
  return readFileSync(path)
}
function config(r) {
  const p=r.policy
  check(r.version===1&&r.diagnostics===true&&typeof r.id==='string'&&r.id.length>0&&r.id.length<=128&&
    ['preview','step','auto'].includes(r.access)&&['native','flop_only','every_hand','fixed100'].includes(r.mode)&&
    count(r.hero,8)&&[3,6].includes(r.ante)&&count(r.depthBB,2000)&&r.depthBB>=2&&
    count(r.requested,10000)&&r.requested>0&&count(r.frames,r.requested*600)&&r.frames>0&&
    typeof r.allowAllIn==='boolean'&&count(r.maxChips)&&r.maxChips>0&&
    count(p?.seed,2147483646)&&p.seed>0&&count(p.iterations,1000000)&&p.iterations>0&&
    count(p.budget_ms,2400)&&p.budget_ms>0&&['research','prior','blueprint'].includes(p.continuation)&&
    r.profile===p.continuation,'bad_config')
  if(r.frameHashes!==undefined) check(Array.isArray(r.frameHashes)&&r.frameHashes.length===r.frames,
    'hash_count')
}
function journal(dir,r) {
  // Isolate even an untrusted SQLite recording from its source directory.
  const db=new DatabaseSync(':memory:')
  try {
    db.deserialize(file(join(dir,'journal.sqlite'),128*1024*1024))
    db.enableDefensive(true)
    db.exec('PRAGMA trusted_schema=OFF; PRAGMA query_only=ON; PRAGMA temp_store=MEMORY')
    check(db.prepare('PRAGMA application_id').get().application_id===0x56504a31&&
      db.prepare('PRAGMA user_version').get().user_version===1&&
      db.prepare("SELECT count(*) AS n FROM sqlite_schema WHERE name IN ('intents','notes') AND type='table'").get().n===2,
      'bad_journal')
    const run=sha(r.id),room=sha('trainer-'+r.id)
    const intents=db.prepare('SELECT hand,turn,seat,action,amount,state_hash,status,evidence,ms FROM intents ORDER BY rowid').iterate()
    const notes=db.prepare("SELECT hand,detail FROM notes WHERE kind='decision' ORDER BY rowid").iterate()
    for(const table of ['intents','notes']) check(!db.prepare('SELECT 1 FROM '+table+
      ' WHERE run_hash!=? OR room_hash!=? LIMIT 1').get(run,room),'wrong_session')
    return {intents,notes,close:()=>{intents.return();notes.return();db.close()}}
  } catch(e) {db.close();throw e}
}

// Record coordinates directly at the Reader boundary, so the overlay follows
// calibration changes without duplicating OCR or putting card text in logs.
class TracedReader extends Reader {
  trace(bytes) {
    this.boxes=[['table',35,58,1010,650],['anchor',909,64,22,20]]
    this.field='pixels'
    for(const [i,[x,y]] of chairs.entries())
      this.boxes.push(['actor'+((i+this.cfg.hero)%9),x+37,y-37,16,16])
    return this.read(bytes)
  }
  text(pic,label,x,y,w,allowed,t,h=26) {
    this.field=label
    this.boxes.push([label,x,y,w,h])
    return super.text(pic,label,x,y,w,allowed,t,h)
  }
  identify(pic,x,y) {
    this.field=y>480?'hole':'boardCard'
    this.boxes.push([this.field,x,y,46,64])
    return super.identify(pic,x,y)
  }
}
function overlaySvg({bytes,boxes,n},fault) {
  let background=''
  // Don't embed malformed data or external references in the SVG.
  try {decode(bytes);background='<image width="1440" height="900" href="data:image/png;base64,'+
    bytes.toString('base64')+'"/>'} catch {}
  const tags=boxes.map(([id,x,y,w,h])=>{
    const active=fault&&(fault.field===id||fault.field==='table'&&id==='table')
    const color=active?'#ff6760':'#56eacc'
    return '<g><title>'+id+'</title><rect x="'+x+'" y="'+y+'" width="'+w+'" height="'+h+
      '" fill="none" stroke="'+color+'" stroke-width="'+(active?4:1.5)+'"/><text x="'+(x+1)+
      '" y="'+Math.max(12,y-2)+'" font-size="12" fill="'+color+
      '" stroke="#101a20" stroke-width="3" paint-order="stroke">'+id+'</text></g>'
  }).join('')
  return '<svg xmlns="http://www.w3.org/2000/svg" width="1440" height="942" viewBox="0 0 1440 942" font-family="monospace">'+
    '<rect width="100%" height="100%" fill="#101a20"/>'+background+tags+
    '<text x="30" y="927" font-size="18" fill="#fff">Frame '+n+'   '+
    (fault?fault.code+' / '+fault.field:'Verified regions')+'</text></svg>\n'
}

// Optional single-hand trace. Release only the projected fields, only after
// the entire recording passed, never the OCR strings, cards, query or database.
export async function replay(dir,{overlay,frame,book,trace}={}) {
  const rows=[]
  const result={ok:false,frames:0,decoded:0,hands:0,decisions:0,policyMatches:0,confirmed:0,
    observedActions:0,inferredOpponentClosers:0,steps:{},timingVerified:false,numberedReceipts:null}
  let at=0,stage='report',field='table',reader,log,engine,publicReplay,tracker
  let current,chosen,proposal,plan,pending,last,balance,previousButton,stopped
  let heroMoves=0,receipt=''
  try {
    dir=resolve(dir)
    const r=JSON.parse(file(join(dir,'report.json'),512*1024*1024))
    config(r)
    check(trace===undefined||typeof trace==='function'&&r.requested===1,'invalid_trace')
    result.frames=r.frames
    const timed=r.frameTimes!==undefined
    if(timed)check(Array.isArray(r.frameTimes)&&r.frameTimes.length===r.frames,'time_count')
    let lastMs=0
    result.frameHashesPresent=r.frameHashes!==undefined
    result.binaryHashPresent=r.engine_sha256!==undefined
    check(frame===undefined||(count(frame,r.frames)&&frame>0),'invalid_frame_number')
    const files=readdirSync(dir).filter(f=>/^\d+\.png$/.test(f))
    check(files.length===r.frames,'frame_count')
    stage='palette'
    const palette=file(join(dir,'palette.png'))
    check(sha(palette)===r.palette,'palette_hash','profile')
    reader=new TracedReader(calibrate(palette),r)
    stage='journal'
    log=journal(dir,r)
    stage='engine'
    result.engine_sha256=sha(readFileSync(defaultBinary))
    if(r.engine_sha256!==undefined)check(r.engine_sha256===result.engine_sha256,'binary_hash')
    engine=new Engine({book})
    publicReplay=new Replay()
    const {hero,ante,mode,depthBB}=r
    for(let i=1;i<=r.frames;i++){
      at=i;field='table';stage='frame'
      current={n:i,boxes:[]}
      check(!stopped,'unexpected_extra_frame')
      const bytes=current.bytes=file(join(dir,name(i)))
      // Inspect before reporting digest drift so a damaged field can be
      // located. Never pass a rejected frame to the tracker or policy.
      stage='recognition'
      let seen
      try {seen=reader.trace(bytes)} finally {current.boxes=reader.boxes}
      result.decoded++
      if(r.frameHashes!==undefined)check(sha(bytes)===r.frameHashes[i-1],'frame_hash')
      const stamp=r.frameTimes?.[i-1]
      if(timed){
        const {startMs,readyMs,sendMs,doneMs}=stamp??{}
        check(Number.isFinite(startMs)&&Number.isFinite(readyMs)&&startMs>=lastMs&&readyMs>=startMs,
          'nonmonotonic_frame','clock')
        check(plan?Number.isFinite(sendMs)&&sendMs>=readyMs&&Number.isFinite(doneMs)&&
            doneMs>=sendMs&&doneMs-plan.first<10000:sendMs===undefined&&doneMs===undefined,
          'wrong_input_interval','clock')
        lastMs=doneMs??readyMs
      }
      const f=seen.frame
      const traceRow=trace&&{n:i,boxes:current.boxes,phase:'watch',street:f?.street??last?.street,
        actor:f?.actor??null,pot:f?.pot??seen.pot,
        captureMs:timed?Math.round(stamp.readyMs-stamp.startMs):null,
        startMs:timed?Math.round(stamp.startMs):null}
      if(traceRow)rows.push(traceRow)
      if(frame===i||(!frame&&(!chosen||(!proposal&&f?.actor===hero))))chosen=current
      const expectedSeq=heroMoves+Number(!!pending)
      if(seen.ack) {
        const numbered=seen.ackSeq!==undefined
        result.numberedReceipts??=numbered
        check(result.numberedReceipts===numbered&&(numbered||r.ackSeq!==true),'missing_action_number','ordinal')
      }
      if(seen.ackSeq!==undefined)
        check(seen.ackSeq===expectedSeq,'wrong_action_number','ordinal')
      check(pending||seen.ack===receipt,'changed_receipt','receipt')
      if(plan){
        stage='guard';field=plan.phase==='choice'?'clock':'amount'
        // Older diagnostic bundles lack timing. Never issue real input.
        const {phase,initial,snap,decision}=plan
        const c=guard(snap,decision,initial,seen,{phase,allowAllIn:r.allowAllIn,
          maxChips:r.maxChips,elapsedMs:timed?stamp.sendMs-plan.first:0,ageMs:timed?stamp.sendMs-stamp.readyMs:0})
        current.boxes.push([c.role,c.x-19,c.y-17,38,34])
        const step=c.op==='fill'?'fill':c.role
        if(traceRow)Object.assign(traceRow,{phase:step,token:decision.action,
          submitMs:timed&&c.final?Math.round(stamp.doneMs-plan.first):null})
        result.steps[step]=(result.steps[step]??0)+1
        if(c.final){
          stage='journal'
          const row=log.intents.next().value
          check(row&&row.hand===snap.hand&&row.turn===snap.turn_seq&&row.seat===hero&&
            row.state_hash===snap.hash&&row.action===decision.action&&row.amount===c.amount,
            'intent_mismatch',c.role)
          pending={...plan,command:c,row};plan=undefined
        } else plan.phase={choice:'edit',edit:'focus',focus:'filled'}[phase]
        continue
      }
      const received=!!pending
      if(received) {
        stage='ack';field='receipt'
        verifyAck(pending.initial,seen,pending.command)
        const row=pending.row
        check(row.status==='confirmed'&&row.evidence==='visible_action'&&count(row.ms),'unconfirmed_intent')
        receipt=seen.ack
        heroMoves++
        if(traceRow)Object.assign(traceRow,{phase:'receipt',token:pending.decision.action,receiptMs:row.ms})
      }
      stage='history';field='table'
      if(seen.closed){
        check(last&&last.hand===seen.hand&&tracker,'unexpected_settlement','hand')
        const closed=await closeHand(publicReplay,last,seen,mode,pending?.decision.action)
        check(closed,'settlement_mismatch','board')
        if(traceRow)Object.assign(traceRow,{phase:'settlement',fee:closed.fee,firstMove:!last.bets.some(Boolean),
          move:[last.actor,closed.move],inferred:!received})
        if(received)result.confirmed++
        else result.inferredOpponentClosers++
        pending=undefined;balance=seen.stacks;heroMoves=0;receipt=''
        tracker.close();tracker=undefined;last=undefined
        result.hands++
        if(r.access==='step'||result.hands===r.requested)stopped=true
        continue
      }
      if(!tracker){
        check(f.hand===result.hands+1&&f.street===0&&
          (!result.hands||f.button===(previousButton+1)%9),'bad_hand_boundary','hand')
        // The older recording format does not store custom first stacks.
        // Recover these only from an exact forced-post frame.
        const startStack=balance?.map((n,j)=>{
          const pos=(9+j-f.button)%9
          return n<ante+(pos===1?3:pos===2?6:0)?depthBB*6:n
        })??r.initialStacks??undefined
        tracker=new Tracker({hero,ante,mode:mode==='native'?'flop_only':mode,
          session_id:r.id,room:'trainer-'+r.id,replay:publicReplay,startStack})
        previousButton=f.button
      }
      const s=await tracker.observe(f)
      check(s.turn_seq===(last?.turn_seq??-1)+1,'missing_or_repeated_turn')
      if(last)result.observedActions++
      if(traceRow&&last)Object.assign(traceRow,{move:[...s.q.actions.at(-1)],firstMove:!last.bets.some(Boolean)})
      last=s
      if(received){
        check(same(s.q.actions.at(-1),[hero,pending.decision.action]),'wrong_public_action','receipt')
        result.confirmed++
        pending=undefined
        if(r.access==='step')stopped=true
      }
      if(stopped||f.actor!==hero)continue
      stage='policy';field='clock'
      check(seen.controls.stage==='choice'&&seen.controls.seconds>=5,'invalid_turn')
      const decision=await engine.decide(s,options(r.policy,s.hand,s.turn_seq))
      result.decisions++
      const note=log.notes.next().value
      const detail=note&&JSON.parse(note.detail)
      check(note?.hand===s.hand&&detail?.turn===s.turn_seq,'decision_index')
      check(['engine','book','ponder'].includes(detail.source)&&
        (detail.source==='book')===(decision.source==='book'),'policy_source')
      if(traceRow)Object.assign(traceRow,{phase:'decision',token:decision.action,source:detail.source,
        decisionMs:count(detail.decision_ms)?detail.decision_ms:null,
        call:s.legal.call,paid:s.bets[hero],firstBet:!s.bets.some(Boolean),allIn:decision.action==='c'?s.legal.call===s.stacks[hero]:
          s.legal.raise&&decision.action==='r'+s.legal.max})
      if(stopped) continue
      proposal={action:decision.action,source:detail.source,method:decision.method,hand:s.hand,turn:s.turn_seq}
      if(r.access==='preview')stopped=true
      else plan={phase:'choice',initial:seen,snap:s,decision,first:stamp?.startMs}
    }
    stage='summary';field='table'
    check(!plan&&!pending&&!r.unknown&&!r.error,'incomplete_recording')
    check(log.intents.next().done&&log.notes.next().done,'extra_journal_rows')
    check(result.confirmed===r.confirmed&&result.confirmed===r.attempts&&same(result.steps,r.steps),
      'wrong_step_totals')
    check(result.hands+r.incompleteHands===r.requested&&
      (r.complete===true?result.hands===r.requested:r.access!=='auto'&&r.stopped===r.access&&stopped),
      'bad_stop_boundary')
    if(proposal) check(Object.entries(proposal).every(([k,v])=>r.lastProposal?.[k]===v),'proposal_mismatch')
    else check(!r.lastProposal,'unexpected_proposal')
    result.policyMatches=result.confirmed+Number(r.access==='preview'&&!!proposal)
    result.timingVerified=timed&&result.confirmed>0
    result.ok=true
  } catch(e) {
    const source=stage==='recognition'?reader?.field:field
    result.failure={frame:at,code:e instanceof Refusal?e.message:stage,field:e.field??source??'table'}
    if(!frame&&current)chosen=current
  } finally {tracker?.close();publicReplay?.close();engine?.close();log?.close()}
  if(result.ok&&trace)for(const row of rows)await trace(row)
  if(overlay&&chosen){
    const path=resolve(overlay)
    check(path.endsWith('.svg'),'expected_svg')
    writeFileSync(path,overlaySvg(chosen,result.failure?.frame===chosen.n?result.failure:undefined),
      {flag:'wx',mode:0o600})
    result.overlay=path
    result.overlayFrame=chosen.n
  }
  return result
}

if(import.meta.main){
  try {
    const {values,positionals}=parseArgs({allowPositionals:true,options:{
      overlay:{type:'string'},frame:{type:'string'},book:{type:'string',multiple:true}
    }})
    if(positionals.length!==1)throw Error()
    const result=await replay(positionals[0],{...values,frame:values.frame===undefined?undefined:Number(values.frame)})
    console.log(JSON.stringify(result,null,2))
    if(!result.ok)process.exitCode=1
  } catch {
    console.error('Usage: node vision/replay.mjs <recording> [--overlay <new.svg>] [--frame N] [--book <file>]')
    process.exitCode=2
  }
}
