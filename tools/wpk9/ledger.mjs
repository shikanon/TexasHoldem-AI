// Verify recorded decisions and settlement evidence. No policy is re-run and
// the archive cannot choose a program for the verifier to execute.
import {createHash} from 'node:crypto'
import {isDeepStrictEqual as equal} from 'node:util'
import {Worker} from '../wepoker9_worker.mjs'
import {positionOf} from '../wepoker9_stats.mjs'
import {check,normalize,rooms,sum} from './config.mjs'
import {auditReceipt,context} from './play.mjs'
import {blocks} from './run.mjs'

const seats=Array.from({length:9},(_,i)=>i)
const streets=['pre','flop','turn','river']
const deck=[...'23456789TJQKA'].flatMap(r=>[...'shdc'].map(s=>r+s))
const bb=6

// Recreate Trainer's physical deck independently of the running simulator.
// Each address starts a fresh little-endian counter stream. Rejection removes
// modulo bias from each swap. Player rotations never rotate this deck.
function deal(domain,seed,sequence) {
  const prefix=JSON.stringify([domain,seed,'deck',sequence])
  const cards=deck.slice()
  let bytes,counter=0,offset=32
  for(let n=cards.length;n>1;n--) {
    const end=2**32-(2**32%n)
    let word
    do {
      if(offset===32) {
        bytes=createHash('sha256').update(prefix).update(String(counter++)).digest()
        offset=0
      }
      word=bytes.readUInt32LE(offset)
      offset+=4
    } while(word>=end)
    const j=word%n, last=cards[n-1]
    cards[n-1]=cards[j]
    cards[j]=last
  }
  return cards.slice(0,23).join('')
}

function funding(stack,start,ante,sb) {
  return seats.map(s=>{
    const blind=s===sb?bb/2:s===(sb+1)%9?bb:0
    return stack[s]<ante+blind?start[s]-stack[s]:0
  })
}

function grossShare(receipt,button,hero) {
  let total=0
  for(const pot of receipt.pots) {
    const winners=seats.map(i=>(i+button+1)%9).filter(s=>pot.winners.includes(s))
    const index=winners.indexOf(hero)
    if(index>=0)total+=Math.floor(pot.gross/winners.length)+Number(index<pot.gross%winners.length)
  }
  return total
}

function checkTurns(receipt,q,hero,turns,counters) {
  let live=9, index=0
  const actions=[]
  for(const {seat,action,street} of receipt.actions) {
    if(seat===hero) {
      const turn=turns[index++]
      const board=q.board.slice(0,street?2*(street+2):0)
      const path=context({button:q.button,board,actions})
      check(turn && turn.action===action && turn.street===streets[street] &&
        turn.live===live && turn.path===path,'hero action or context mismatch')
      check(typeof turn.limited==='boolean' && typeof turn.method==='string' &&
        (turn.fallback===null || (typeof turn.fallback==='string' && turn.fallback.length>0)),
        'invalid hero decision metadata')
      counters.decisions++
      if(turn.limited)counters.limited++
      if(turn.fallback)counters.reasons[turn.fallback]=(counters.reasons[turn.fallback]??0)+1
    }
    if(action==='f')live--
    actions.push([seat,action])
  }
  check(index===turns.length && equal(actions,q.actions),'action trace mismatch')
  return actions
}

async function verifyRow(worker,c,p,row,deals) {
  const {ante,mode}=rooms[p.room]
  const {rot,ledger,history,search}=row
  const hero=(2+rot)%9
  const start=seats.map(s=>(p.roster.depths?.[(s+9-rot)%9]??c.depth_bb)*bb)
  let stack=start, topups=0, fees=0, chips=0
  const counters={decisions:0,limited:0,reasons:Object.create(null)}
  const cardsHash=createHash('sha256'), actionHash=createHash('sha256')
  for(const [i,entry] of ledger.entries()) {
    try {
      const {request:q,net,fee,adjustments,turns}=entry
      const sb=i%9, button=(sb+8)%9
      if(c.balance==='reset')stack=start
      const adds=funding(stack,start,ante,sb)
      check(c.balance!=='no_rebuy'||!adds.some(Boolean),'play continued past a required rebuy')
      check(equal(adjustments,adds),'top-up mismatch')
      topups+=adds.filter(Boolean).length
      const balances=stack.map((v,s)=>v+adds[s])
      check(equal(q.stack,balances),'starting balance mismatch')
      check(q.op==='settle' && q.profile===(ante===3?'wpk9-each-1sb':'wpk9-each-1bb') &&
        q.sb===3 && q.bb===bb && q.button===button && q.mode===mode &&
        q.rounding==='floor' && q.allocation==='proportional','room or button mismatch')

      const cards=deals[i]
      cardsHash.update(cards)
      check(typeof q.board==='string' && [0,6,8,10].includes(q.board.length) &&
        q.board===cards.slice(36,36+q.board.length),'public cards do not match seed')
      check(Array.isArray(q.show) && q.show.length===9 &&
        q.show.every((hand,s)=>hand===null || hand===cards.slice(4*s,4*s+4)),'showdown cards do not match seed')
      // The C++ dealer validates actor order, every raise, fold/runout card
      // visibility, side pots, ranking, odd chips and actual final balances.
      const receipt=await worker.request(q)
      auditReceipt(receipt,q)
      const {saw_flop,pot,live,pots}=receipt
      const expectedFee=mode==='fixed100'?(pot>=100?100:0):
        (mode==='flop_only'&&!saw_flop?0:Math.min(18,Math.floor(3*pot/100)))
      check(fee===expectedFee && fee===receipt.fee && equal(net,receipt.net),'fee or net mismatch')
      const actions=checkTurns(receipt,q,hero,turns,counters)
      actionHash.update(JSON.stringify([actions,receipt.net,receipt.fee]))
      const contested=live.includes(hero)&&live.length>1
      const outcome=!contested?0:pots.some(p=>p.winners.includes(hero)&&p.winners.length>1)?2:
        pots.some(p=>p.winners.includes(hero))?1:-1
      const shadow=grossShare(receipt,button,hero)-receipt.won[hero]
      const summary=[net[hero],fee,shadow,pot,positionOf(hero,button),turns[0]?.path??'forced',
        turns.find(t=>t.street!=='pre')?.live??0,outcome,adds[hero],pots.length,balances[hero],
        Number(turns.some(t=>t.fallback))]
      check(equal(history[i],summary),'history mismatch')
      check(sum(receipt.next_stack)===sum(balances)-fee,'chip inventory mismatch')
      stack=receipt.next_stack
      fees+=fee
      chips+=net[hero]
    } catch(error) {
      throw Error('hand '+(i+1)+' '+error.message,{cause:error})
    }
  }
  if(ledger.length<c.hands) {
    check(c.balance==='no_rebuy' && funding(stack,start,ante,ledger.length%9).some(Boolean),
      'unjustified early termination')
  }
  check(row.cards===cardsHash.digest('hex'),'seeded deal hash mismatch')
  check(row.actions===actionHash.digest('hex'),'action hash mismatch')
  check(topups===row.topups && fees===row.fees && chips===row.chips,'session totals mismatch')
  check(search.decisions===counters.decisions && search.limited===counters.limited &&
    equal(search.reasons,{...counters.reasons}) && search.fallbacks===sum(Object.values(counters.reasons)) &&
    search.timeouts===(counters.reasons.timeout??0),'search counters mismatch')
  return ledger.length
}

// Accept a stream of structurally validated blocks, so verification needs
// only one block of evidence in memory even for a long match.
export async function verifyLedger(dir,plan) {
  check(['wpk9-1.0','wpk9-1.1'].includes(plan.version),'unknown ledger version')
  check(plan.config.history==='ledger','full replay requires history=ledger')
  const c=normalize(plan.config)
  const worker=new Worker({env:{WPK9_PREFLOP_FILE:undefined,WPK9_CONTINUATION:undefined,WPK9_SEARCH_SCOPE:undefined}})
  let verified=0
  try {
    for(const block of blocks(dir,plan)) {
      const domain=JSON.stringify(['wpk9.v1',c.phase,block.index])
      const deals=Array.from({length:c.hands},(_,i)=>deal(domain,c.seed,i+1))
      for(const p of block.panels)for(const [arm,rows] of Object.entries(p.results))for(const row of rows) {
        try {
          verified+=await verifyRow(worker,c,p,row,deals)
        } catch(error) {
          const where=['block',block.index,'room',p.room,p.label,arm,'rotation',row.rot].join(' ')
          throw Error(where+' '+error.message,{cause:error})
        }
      }
    }
    check(verified>0,'empty ledger')
    return verified
  } finally {worker.close()}
}
