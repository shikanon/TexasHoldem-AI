// Node 24. Offline paired, continuous-stack smoke test, with no insurance.
// node tools/wepoker9_match.mjs TRAINER_DIR '{"seed":17,"hands":2,"depth_bb":100}'
// A rotation reuses the same deck block. Treat rotations as correlated,
// never as additional independent evidence for a confidence interval.
import { createHash } from 'node:crypto'
import { resolve } from 'node:path'
import { pathToFileURL } from 'node:url'
import { openTrainerHand } from './wepoker9_trainer.mjs'
import { SessionStore } from './wepoker9_session.mjs'
import { Worker } from './wepoker9_worker.mjs'

function check(ok, message) { if (!ok) throw Error('WPK9 pair: '+message) }
const base = {seed:17,hands:2,rotations:1,ante:3,mode:'fixed100',iterations:64,budget_ms:80,depth_bb:100,continuation:'rollout'}
const bb = 6
const sum = xs => xs.reduce((a,b)=>a+b,0)
const round = x => Math.round(x*1000)/1000
const seats = Array.from({length:9},(_,i)=>i)
function describe(times, reasons, limited, enumerations) {
  const sorted = times.slice().sort((a,b)=>a-b)
  const p = q => sorted.length ? round(sorted[Math.ceil(q*sorted.length)-1]) : null
  const fallbacks = sum(Object.values(reasons))
  const adopted = times.length-fallbacks
  return {decisions:times.length,adopted,adoption_rate:times.length?adopted/times.length:null,
    river_enumerations:enumerations,limited,fallbacks,reasons,timeouts:reasons.timeout??0,
    decision_ms:{p50:p(.5),p95:p(.95),p99:p(.99),max:p(1),
      at_least_3000:times.filter(t=>t>=3000).length,over_10000:times.filter(t=>t>10000).length}}
}

// A caller may supply a separate replay domain and a policy consuming only
// Trainer's actor-scoped DecisionView. The caller owns the sequential worker.
export async function openMatches(trainerDir, input, worker, {domain,opponent,planner,bench,depths,balance='carry'}={}) {
  check(input && typeof input==='object' && !Array.isArray(input) &&
    Object.keys(input).every(k=>Object.hasOwn(base,k)), 'unknown option')
  check((domain === undefined && opponent === undefined) ||
    (typeof domain==='string' && domain.length && (typeof opponent==='function' || !!bench)), 'invalid replay domain')
  const config = {...base,...input}
  const {seed,hands,rotations,ante,mode,iterations,budget_ms,depth_bb,continuation} = config
  const initial = depth_bb*bb
  check(['carry','reset','no_rebuy'].includes(balance),'invalid balance policy')
  check(depths===undefined || (Array.isArray(depths) && depths.length===9 &&
    Array.from(depths).every(d=>Number.isSafeInteger(d)&&d>=2&&d<=2000)),'invalid per-player depths')
  check([seed,hands,rotations,ante,iterations,budget_ms,depth_bb].every(Number.isSafeInteger) &&
    ['checkdown','rollout','multiway','research','blueprint','prior'].includes(continuation) && seed>=0 && hands>0 && rotations>=1 && rotations<=9 && [3,6].includes(ante) &&
    ['fixed100','flop_only','every_hand'].includes(mode) && iterations>0 && iterations<=1000000 &&
    budget_ms>0 && budget_ms<=2400 && depth_bb>=2 && initial*9<=2147483647 &&
    Number.isSafeInteger(hands*rotations*2147483647), 'invalid configuration')

  const root = pathToFileURL(resolve(trainerDir) + '/')
  const { begin } = await import(new URL('server/friends/hand.ts',root))
  const { defaults } = await import(new URL('src/friends/model.ts',root))
  const { act, legal } = await import(new URL('src/play/engine.ts',root))
  const { decisionView } = await import(new URL('src/play/decision.ts',root))
  const { ruleAction, localDecision } = await import(new URL('src/play/rules.ts',root))
  const { deck } = await import(new URL('src/poker.ts',root))
  const cfg = {...defaults,mode:'holdem',capacity:9,blind:bb,ante,depth:depth_bb,straddle:false,twice:false}
  const fees = {mode,rounding:'floor',allocation:'proportional'}
  // Counter-addressed random words keep one player's extra actions and engine
  // search draws from shifting anybody else's random numbers in a paired arm.
  function words(...key) {
    const prefix = JSON.stringify([domain ?? 'wpk9.paired.v1',seed,...key])
    let block = 0, bytes, offset = 32
    return () => {
      if (offset===32) {
        bytes = createHash('sha256').update(prefix).update(String(block++)).digest()
        offset = 0
      }
      const x = bytes.readUInt32LE(offset)
      offset += 4
      return x
    }
  }
  function deal(sequence) {
    const cards = deck()
    const next = words('deck',sequence)
    for (let n=cards.length; n>1; n--) {
      const end = 2**32 - (2**32 % n)
      let x
      do { x = next() } while (x>=end)
      const j = x%n, tmp = cards[n-1]
      cards[n-1] = cards[j]
      cards[j] = tmp
    }
    return cards
  }

  const allTimes = [], allReasons = {}
  async function run(rotation, ai) {
    // Rotate people, not cards. Player 2 starts UTG, and remains the only
    // changed policy. Match opponents keep their styles by synthetic ID.
    check(ai===false || ['rollout','checkdown','multiway','research','blueprint','prior'].includes(ai),'invalid arm')
    check(Number.isInteger(rotation) && rotation>=0 && rotation<9,'invalid rotation')
    const cardsHash = domain && createHash('sha256')
    const playHash = domain && createHash('sha256')
    const byStreet = [0,0,0,0], multiway = [0,0,0,0], multiwayAdopted = [0,0,0,0]
    const members = seats.map(id=>({id,seat:(id+rotation)%9}))
    const players = members.map(({id,seat})=>({user_id:'synthetic-'+id,seat}))
    const hero = members[2].seat
    const started = performance.now()
    const db = bench ? null : new SessionStore(':memory:')
    const times = [], reasons = {}
    let limited = 0, enumerations = 0
    const result = {hero_net_chips:0,table_fee_chips:0,topups:0,topup_chips:0,hero_topup_chips:0}
    const start = seats.map(s=>depths ? depths[(s+9-rotation)%9]*bb : initial)
    let stack = [...start], removed = 0, heroRemoved = 0
    try {
      for (let sequence=1; sequence<=hands; sequence++) {
        const sb = (sequence-1)%9
        const order = seats.map(i=>(i+sb)%9)
        if (balance==='reset' && sequence>1) {
          removed += sum(stack)-sum(start)
          heroRemoved += stack[hero]-start[hero]
          stack = [...start]
        }
        const adjustments = seats.map(s => {
          const forced = ante+(s===sb ? bb/2 : s===order[1] ? bb : 0)
          return stack[s]<forced ? start[s]-stack[s] : 0
        })
        if (balance==='no_rebuy' && adjustments.some(Boolean)) {
          result.ended_after=sequence-1
          break
        }
        result.topups += adjustments.filter(Boolean).length
        result.topup_chips += sum(adjustments)
        result.hero_topup_chips += adjustments[hero]
        const lineup = order.map(s=>({id:(s+9-rotation)%9,stack:stack[s]+adjustments[s]}))
        let {game} = begin(cfg,lineup,sequence,bb)
        // Replace all private and public cards before any decision. The reserve
        // is unreachable with one run. Both arms see the same physical deal.
        const cards = deal(sequence)
        cardsHash?.update(cards.slice(0,23).join(''))
        game.seats.forEach((s,i)=>{s.hole = cards.slice(2*order[i],2*order[i]+2)})
        game.board = cards.slice(18,23)
        const hand = openTrainerHand({game,cfg,members,fees,legal,
          ...(planner && ai ? {observer:hero,preview:act} : {}),
          act:(current,move)=>(game=act(current,move))})
        const ordinals = seats.map(()=>[0,0,0,0])
        const params = key => ({iterations,budget_ms,continuation:ai,seed:words('search',...key)()&0x7fffffff})
        while (!hand.closed) {
          const seat = order[game.actor], street = game.street
          const key = [sequence,seat,street,ordinals[seat][street]++]
          if (ai && seat===hero) {
            const t = performance.now()
            byStreet[street]++
            const crowded = game.seats.filter(s=>!s.folded).length>2
            if (crowded) multiway[street]++
            const q = hand.decide(params(key))
            const reply = bench ? await bench.decide({q,legal:hand.legal(),players,hero,sequence}) :
              planner ? await planner.decide(hand,q) : await worker.decide(q,hand.legal())
            hand.apply(q,reply)
            const ms = performance.now()-t
            times.push(ms)
            allTimes.push(ms)
            if (crowded && !reply.fallback && Array.isArray(reply.prob)) multiwayAdopted[street]++
            if (reply.limited) limited++
            if (Number.isFinite(reply.call_minus_fold)) enumerations++
            if (reply.fallback) {
              const k = reply.fallback
              reasons[k] = (reasons[k]??0)+1
              allReasons[k] = (allReasons[k]??0)+1
            }
          } else {
            if (ai && planner) {
              const options=params([sequence,hero,street,ordinals[hero][street]])
              await planner.beforeOpponent(hand,options)
            }
            const next = words('rules',...key)
            const random = ()=>next()/2**32
            // For Arena participants the physical actor gets exactly the
            // same Trainer projection as the hero, with only their own hand.
            const move = bench ? await bench.opponent(hand.decide({...params(key),continuation:'blueprint'}),
              decisionView(game),random) :
              opponent ? opponent(decisionView(game), localDecision, random) : ruleAction(game,random)
            hand.play(move.type==='raise' ? 'r'+move.to : move.type==='fold' ? 'f' :
              hand.legal().call ? 'c' : 'x')
          }
        }
        planner?.cancel()
        const request = hand.settle()
        const receipt = bench ? await bench.settle({request,players,hero,sequence,adjustments}) : await db.commit(worker,{source:'synthetic',session_id:'pair-'+rotation+'-'+(ai || 'rules'),
          hand_id:String(sequence),sequence,hero,players,adjustments,request})
        stack = hand.balances(receipt)
        playHash?.update(JSON.stringify([request.actions,receipt.total_net,receipt.fee]))
        result.hero_net_chips += receipt.total_net[hero]
        result.table_fee_chips += receipt.fee
        check(sum(stack)+removed+result.table_fee_chips===sum(start)+result.topup_chips &&
          stack[hero]+heroRemoved===start[hero]+result.hero_net_chips+result.hero_topup_chips,'carry mismatch')
      }
      if (domain) result.audit = {cards:cardsHash.digest('hex'), actions:playHash.digest('hex'),
        byStreet, multiway, multiwayAdopted}
      if (ai) result.search = describe(times,reasons,limited,enumerations)
      return {...result,elapsed_ms:round(performance.now()-started)}
    } finally {
      planner?.cancel()
      db?.close()
    }
  }

  return {config,fees,run,allTimes,allReasons}
}

async function main() {
  check(process.argv[2] && process.argv.length<=4,'expected TRAINER_DIR [configJSON]')
  const input = JSON.parse(process.argv[3] ?? '{}')
  const worker = new Worker()
  const {config,fees,run,allTimes,allReasons} = await openMatches(process.argv[2],input,worker)
  const {continuation,rotations,hands} = config
  const pairs = []
  const start = performance.now()
  try {
    for (let i=0; i<rotations; i++) {
      const ai = await run(i,continuation)
      const rule = await run(i,false)
      pairs.push({rotation:i,hero_seat:(i+2)%9,ai,rule,delta_chips:ai.hero_net_chips-rule.hero_net_chips})
    }
  } finally {
    worker.close()
  }
  function totals(arm) {
    const keys = ['hero_net_chips','table_fee_chips','topups','topup_chips','hero_topup_chips']
    return Object.fromEntries(keys.map(k=>[k,sum(pairs.map(p=>p[arm][k]))]))
  }
  const delta = sum(pairs.map(p=>p.delta_chips))
  const search = describe(allTimes,allReasons,sum(pairs.map(p=>p.ai.search.limited)),
    sum(pairs.map(p=>p.ai.search.river_enumerations)))
  console.log(JSON.stringify({
    schema:'wpk9-paired-smoke-v1',config,blinds:[3,6],fees,insurance:'excluded',
    protocol:'One engine vs eight rule bots, paired against all rule bots. Same cards and rule streams. Top up only below required posts.',
    scope:'合成小样本流程检查。轮换复用同一牌序，耗时上限可能截断搜索，结果不能证明棋力或长期盈利。',
    hands_per_arm:hands*rotations,ai:totals('ai'),rule:totals('rule'),delta_chips:delta,
    delta_bb_per_100:round(delta*100/(hands*rotations*bb)),search,pairs,elapsed_ms:round(performance.now()-start),
  },null,2))
}

if (import.meta.main) await main()
