// Test-runner only. Never pass this object, its return values, or the
// reference arm to the screen reader, strategy worker or input driver.
import { isDeepStrictEqual as same } from 'node:util'
import { Tracker, Replay, digest, freeze } from '../tracker.mjs'
import { Engine } from '../engine.mjs'
import { options as policyOptions } from '../options.mjs'
import { policyFingerprint } from '../eval/aggregate.mjs'
import { createTable } from './index.mjs'
import { check, seats, sum } from './trainer.mjs'

const fields=['hand','street','actor','button','hole','board','pot','stacks','bets','folded',
  'call','canRaise','ante','bb','actions']
const token=x=>typeof x==='string'&&/^(?:f|c|x|r[1-9]\d{0,9})$/.test(x)
const sha=x=>typeof x==='string'&&/^[a-f0-9]{64}$/.test(x)
const latency=x=>Number.isFinite(x)&&x>=0
const count=(obj,k)=>{obj[k]=(obj[k]??0)+1}
const frac=(n,d)=>d?n/d:null
const location=(hand,index,reason,extra={})=>({hand,index,reason,...extra})
const prefix=(r,actions)=>digest([r.hand,r.button,r.ante,r.bb,actions])

// Keep the input channel one way. Unknown keys, image bytes, raw exception
// messages and free text never travel into the saved action trace.
function clean(i) {
  const intent={index:Number.isSafeInteger(i?.index)?i.index:null,
    action:token(i?.action)?i.action:null,
    source:['engine','book','ponder','script','manual','direct','prior','blueprint'].includes(i?.source)
      ?i.source:'unknown',latencyMs:latency(i?.latencyMs)?i.latencyMs:null}
  if (sha(i?.engine_sha256)) intent.engine_sha256=i.engine_sha256
  if (i?.options) {
    const {seed,iterations,budget_ms,continuation='research'}=i.options
    if ([seed,iterations,budget_ms].every(Number.isSafeInteger)&&
        ['research','prior','blueprint'].includes(continuation))
      intent.options={seed,iterations,budget_ms,continuation}
  }
  return intent
}
function distribution(ms) {
  const xs=ms.toSorted((a,b)=>a-b)
  const percentile=p=>xs[Math.ceil(xs.length*p)-1]??null
  return {n:xs.length,p50:percentile(.5),p95:percentile(.95),max:xs.at(-1)??null,
    atLeast3000:xs.filter(x=>x>=3000).length,over10000:xs.filter(x=>x>10000).length}
}
function changed(truth,{frame,actions}={}) {
  return fields.filter(k=>{
    if (k==='actions') return !same(actions,truth.actions)
    if (k==='bets') {
      const xs=frame?.bets
      // Trainer hides the wager of a folded player. Null is not a wildcard
      // for a live seat, a missing array entry or an unknown stack.
      return !Array.isArray(xs)||xs.length!==9||!seats.every(i=>
        xs[i]===truth.bets[i]||(xs[i]===null&&truth.folded[i]&&frame?.folded?.[i]===true))
    }
    return !same(frame?.[k],truth[k])
  })
}
const vector=xs=>Array.isArray(xs)&&xs.length===9&&seats.every(i=>Number.isSafeInteger(xs[i]))
function balanced(r,hero,prev) {
  return r?.hero===hero&&r.hand===(prev?.hand??0)+1&&sha(r.cards)&&sha(r.block)&&
    (!prev||prev.block===r.block&&!prev.insurance?.pending?.length)&&
    [r.opening,r.topups,r.paid,r.won,r.net,r.next_stack].every(vector)&&
    r.net[hero]===r.hero_net&&Number.isSafeInteger(r.fee)&&r.fee>=0&&
    sum(r.paid)===r.pot&&sum(r.won)+r.fee===r.pot&&sum(r.net)+r.fee===0&&
    seats.every(i=>r.next_stack[i]===r.opening[i]+r.net[i]&&r.next_stack[i]>=0&&
      r.won[i]-r.paid[i]===r.net[i]&&r.topups[i]>=0&&
      (prev?r.opening[i]===prev.next_stack[i]+r.topups[i]:r.topups[i]===0))&&
    r.hero_total===(!r.insurance?r.hero_net:r.insurance.net?.[hero]==null?null:
      r.hero_net+r.insurance.net[hero])&&
    Array.isArray(r.actions)&&Array.isArray(r.sources)&&r.sources.length===r.actions.length&&
    r.actions.every((a,i)=>Array.isArray(a)&&a.length===2&&seats.includes(a[0])&&token(a[1])&&
      r.sources[i]?.seat===a[0]&&(a[0]===hero?['play','timeout'].includes(r.sources[i].kind):
        r.sources[i].kind==='bot'))&&r.sources.filter(s=>s.kind==='timeout').length===r.timeouts
}

export class Scorer {
  #hero
  #arm
  #hands=[]
  #seen=new Map()
  #opportunities=new Set()
  #observedOpportunities=new Set()
  #observed=new Set()
  #misread=new Set()
  #ms=[]
  #stats={frames:0,mismatches:0,fieldErrors:{},decisions:0,submitted:0,verified:0,timeouts:0,
    missingIntents:0,duplicates:0,wrongTurn:0,wrongAction:0,wrongAmount:0,unverifiedFrames:0,
    invalidReceipts:0,bySource:{},byAction:{},firstDivergence:null,slow:[]}
  constructor({hero=0,arm='vision'}={}) {
    check(seats.includes(hero)&&['vision','direct'].includes(arm),'invalid scorer')
    this.#hero=hero
    this.#arm=arm
  }
  // Constant-time stop signals for the privileged host. Full summaries
  // sort latencies and reconcile balances, so keep them off the frame path.
  get mismatches() {return this.#stats.mismatches}
  get failed() {return this.#stats.firstDivergence!==null}
  #first(event) {
    const prior=this.#stats.firstDivergence
    if (!prior||event.hand<prior.hand||(event.hand===prior.hand&&event.index!==null&&
        event.index<(prior.index??Infinity))) this.#stats.firstDivergence=event
  }
  // Host-only, before capture. Count a failed read or aborted hand even
  // when a frame never arrives. Rechecks and raise edits share this key.
  mark(truth) {
    if (truth.actor===this.#hero)
      this.#opportunities.add(truth.hand+'/'+truth.actions.length)
  }
  observe(truth,observation) {
    this.mark(truth)
    const s=this.#stats
    const errors=changed(truth,observation??{})
    const index=truth.actions.length
    s.frames++
    this.#observed.add(truth.hand)
    if (errors.length) {
      this.#misread.add(truth.hand)
      s.mismatches++
      for (const k of errors) count(s.fieldErrors,k)
      this.#first(location(truth.hand,index,errors[0]==='actions'?'history':'perception',{fields:errors}))
    }
    if (truth.actor===this.#hero) {
      const {pot,street,call,canRaise}=truth
      if (observation?.frame) this.#observedOpportunities.add(truth.hand+'/'+index)
      this.#seen.set(truth.hand+'/'+index,errors.length?null:{
        prefix:prefix(truth,truth.actions),pot,street,call,canRaise})
    }
  }
  record(receipt,intents=[]) {
    const s=this.#stats
    if (!balanced(receipt,this.#hero,this.#hands.at(-1))) {
      s.invalidReceipts++
      this.#first(location(this.#hands.length+1,null,'ledger'))
      return
    }
    const r=structuredClone(receipt)
    const issue=(index,reason)=>this.#first(location(r.hand,index,reason))
    r.intents=Array.isArray(intents)?Array.from(intents,clean):[]
    const grouped=new Map()
    for (const i of r.intents) {
      count(s.bySource,i.source)
      s.submitted++
      if (i.latencyMs!==null) {
        this.#ms.push(i.latencyMs)
        if (i.latencyMs>=3000) s.slow.push({hand:r.hand,index:i.index,latencyMs:i.latencyMs})
      }
      if (r.actions[i.index]?.[0]!==this.#hero) {
        s.wrongTurn++
        issue(i.index,'wrong_turn')
        continue
      }
      if (grouped.has(i.index)) {
        s.duplicates++
        issue(i.index,'duplicate')
        grouped.set(i.index,null)
      } else grouped.set(i.index,i)
    }
    for (const [j,[seat,action]] of r.actions.entries()) {
      if (seat!==this.#hero) continue
      this.#opportunities.add(r.hand+'/'+j)
      s.decisions++
      count(s.byAction,action[0])
      if (r.sources[j].kind==='timeout') {
        s.timeouts++
        issue(j,'server_timeout')
        continue
      }
      if (!grouped.has(j)) {
        s.missingIntents++
        issue(j,'unexpected_play')
        continue
      }
      const i=grouped.get(j)
      if (!i) continue
      if (i.action!==action) {
        const raise=action.startsWith('r')&&i.action?.startsWith('r')
        if (raise) s.wrongAmount++
        else s.wrongAction++
        issue(j,raise?'wrong_amount':'wrong_action')
        continue
      }
      const seen=this.#seen.get(r.hand+'/'+j),e=r.events?.[j]
      if (!seen||seen.prefix!==prefix(r,r.actions.slice(0,j))||
          e&&(e.pot!==seen.pot||e.street!==seen.street||e.call!==seen.call||e.can_raise!==seen.canRaise)) {
        s.unverifiedFrames++
        issue(j,'no_matching_frame')
        continue
      }
      s.verified++
    }
    this.#seen.clear()
    this.#hands.push(r)
  }
  summary() {
    const s=this.#stats, hs=this.#hands, n=hs.length
    const complete=!!n&&!s.invalidReceipts
    const pending=hs.filter(r=>r.insurance&&!r.insurance.complete).length
    const total=k=>complete?sum(hs.map(r=>r[k])):null
    const heroNet=total('hero_net')
    const uiOnly=hs.some(r=>r.ui_only)
    const fixtures=hs.filter(r=>r.fixture).length
    const insuranceHands=hs.filter(r=>r.insurance).length
    const insuranceReasons={}
    for (const r of hs)
      for (const d of r.insurance?.decisions??[]) count(insuranceReasons,d.reason)
    const topups=complete?seats.map(i=>sum(hs.map(r=>r.topups[i]))):null
    const fieldAccuracy=Object.fromEntries(fields.map(k=>[k,frac(s.frames-(s.fieldErrors[k]??0),s.frames)]))
    const observedHands=this.#observed.size,handsWithErrors=this.#misread.size
    const opportunities=this.#opportunities.size,observedOpportunities=this.#observedOpportunities.size
    return structuredClone({...s,arm:this.#arm,hands:n,hero:this.#hero,
      observedHands,handsWithErrors,handAccuracy:frac(observedHands-handsWithErrors,observedHands),
      fieldAccuracy,topups,insuranceReasons,
      opportunities,observedOpportunities,observedRate:frac(observedOpportunities,opportunities),
      accuracy:frac(s.frames-s.mismatches,s.frames),coverage:frac(s.verified,opportunities),
      latencyMs:distribution(this.#ms),uiOnly,fixtures,insuranceHands,pending,
      ledgerComplete:complete&&!pending,heroNet,fee:total('fee'),
      heroTotal:pending?null:total('hero_total'),
      heroInsurance:insuranceHands&&!pending&&complete?total('hero_total')-heroNet:null,
      bbPer100:complete&&!uiOnly&&!fixtures?100*heroNet/(n*hs[0].bb):null})
  }
  results() {
    return {summary:this.summary(),hands:structuredClone(this.#hands)}
  }
}

// Each arm follows its own decisions. Never overwrite later choices with
// oracle actions after a branch. Only complete matched blocks get a delta.
export function compareRuns(reference,candidate,metadata) {
  const a=reference.hands,b=candidate.hands
  const invalid=(reason,hand=null)=>({paired:false,reason,hand,heroNetDelta:null,heroTotalDelta:null})
  if (!a.length||a.length!==b.length||[reference,candidate].some(r=>
    r.requested!==undefined&&r.requested!==r.hands.length)) return invalid('incomplete_block')
  const refHash=policyFingerprint(metadata?.reference)
  const candidateHash=policyFingerprint(metadata?.candidate)
  if (refHash&&candidateHash&&refHash!==candidateHash)
    return invalid(metadata.reference.trainer===metadata.candidate.trainer?'different_policy':'different_table')
  const manifestSha256=refHash&&candidateHash?refHash:null
  const config=manifestSha256?metadata.reference:null
  let engineHash=config?.engine_sha256,frozen=metadata===undefined||!!config
  for (const run of [reference,candidate]) {
    const {summary:s,hands}=run
    if (!s.ledgerComplete||s.hands!==hands.length||s.heroNet!==sum(hands.map(r=>r.hero_net))||
        s.heroTotal!==sum(hands.map(r=>r.hero_total))) return invalid('incomplete_ledger')
    if (hands.some((r,i)=>!balanced(r,s.hero,hands[i-1]))) return invalid('invalid_ledger')
    if (!config&&(s.verified!==s.decisions||s.submitted!==s.decisions)) frozen=false
    for (const r of hands) {
      // A server timeout is an outcome, not an unlogged policy action.
      const expected=new Set(r.sources.flatMap((x,j)=>x.kind==='play'?[j]:[]))
      const attempted=new Set()
      for (const i of r.intents) {
        if (attempted.has(i.index)||!['engine','book','ponder'].includes(i.source)) frozen=false
        attempted.add(i.index)
        if (!expected.delete(i.index)&&r.sources[i.index]?.kind!=='timeout') frozen=false
        if (i.source==='book'&&(!config?.libraryHashes.length||i.options?.continuation!=='research'||
            r.sources[i.index]?.street!==0))
          frozen=false
        if (!i.options||!sha(i.engine_sha256)) {frozen=false;continue}
        engineHash??=i.engine_sha256
        if (engineHash!==i.engine_sha256) return invalid('different_policy',r.hand)
        // Arms may have diverged. Validate each against its own public
        // prefix length, not the other arm's next policy draw.
        if (config&&!same(i.options,policyOptions(config.policy,r.hand,i.index)))
          return invalid('different_policy',r.hand)
      }
      if (expected.size) frozen=false
    }
  }
  let firstDivergence=null,matchedActions=0,comparedDecisions=0
  for (const [k,x] of a.entries()) {
    const y=b[k],hand=x.hand
    if (x.cards!==y.cards) return invalid('different_deal',hand)
    if (x.block!==y.block||x.hero!==y.hero||x.button!==y.button||x.mode!==y.mode||
        x.ante!==y.ante||x.bb!==y.bb||x.lineup!==y.lineup) return invalid('different_table',hand)
    // The first difference is meaningful only before stacks or action paths
    // diverge. All subsequent hands still count in the paired block net.
    if (firstDivergence) continue
    if (!same(x.opening,y.opening)) return invalid('different_opening',hand)
    for (let i=0;i<Math.max(x.actions.length,y.actions.length);i++) {
      const left=x.actions[i],right=y.actions[i]
      if (left?.[0]===x.hero&&right?.[0]===x.hero) {
        if (x.sources[i].kind!==y.sources[i].kind) {
          firstDivergence=location(hand,i,'server_timeout')
          break
        }
        const p=x.intents.find(t=>t.index===i),q=y.intents.find(t=>t.index===i)
        comparedDecisions++
        if (!p?.options||!q?.options||!p.engine_sha256||!q.engine_sha256) frozen=false
        if ((p?.options&&q?.options&&!same(p.options,q.options))||
            (p?.engine_sha256&&q?.engine_sha256&&p.engine_sha256!==q.engine_sha256))
          return invalid('different_policy',hand)
      }
      if (!same(left,right)) {
        firstDivergence=location(hand,i,left?.[0]===x.hero?'hero_action':'opponent_action',
          {reference:left??null,candidate:right??null})
        break
      }
      matchedActions++
    }
    if (!firstDivergence&&(!same(x.next_stack,y.next_stack)||x.fee!==y.fee||
        x.hero_total!==y.hero_total)) return invalid('different_settlement',hand)
  }
  const r=reference.summary,c=candidate.summary
  return {paired:true,hands:a.length,matchedActions,comparedDecisions,engineSha256:engineHash??null,
    manifestSha256,
    firstReferenceError:r.firstDivergence,firstCandidateError:c.firstDivergence,
    frozenVerified:frozen&&(!!config||!firstDivergence&&comparedDecisions>0),firstDivergence,
    heroNetDelta:c.heroNet-r.heroNet,heroTotalDelta:c.heroTotal-r.heroTotal,feeDelta:c.fee-r.fee,
    bbPer100Delta:c.bbPer100===null||r.bbPer100===null?null:c.bbPer100-r.bbPer100}
}

function move(action) {
  if (action==='f') return {type:'fold'}
  if (action==='x'||action==='c') return {type:'call'}
  return {type:'raise',to:Number(action.slice(1))}
}

// Privileged, independent reference. Give the engine exactly the hero-visible
// decision state, backed by a full public action prefix. No opponent cards.
export async function direct(cfg,{hands,options,engineOptions={}}) {
  check(Number.isSafeInteger(hands)&&hands>0&&typeof options==='function','invalid direct settings')
  const {hero=0,ante=3,mode='native'}=cfg
  const table=await createTable(cfg),score=new Scorer({hero,arm:'direct'})
  let engine,replay
  try {
    engine=new Engine(engineOptions)
    replay=new Replay()
    for (let n=0;n<hands;n++) {
      await table.start()
      const tracker=new Tracker({hero,ante,mode:mode==='native'?'flop_only':mode,replay,
        startStack:table.truth().opening,session_id:'reference',room:'trainer'})
      const intents=[]
      try {
        for (;;) {
          const t=table.truth()
          if (t.actor===-1) break
          if (t.actor!==hero) {await table.bot();continue}
          const start=performance.now()
          const {hand,actions}=t
          const frame=Object.fromEntries(fields.filter(k=>k!=='actions').map(k=>[k,t[k]]))
          // Only the direct arm knows this exact projection. It does not
          // count as image recognition in a vision report.
          score.observe(t,{frame,actions})
          const snapshot=await tracker.observe(frame,{visibleActions:actions})
          check(same(snapshot.legal.raise?[snapshot.legal.min,snapshot.legal.max]:null,t.raiseTo),
            'direct raise limits disagree')
          const opts=freeze(structuredClone(options(freeze({hand,actions}))))
          const {action,source,engine_sha256}=await engine.decide(snapshot,opts)
          const {code,turn}=table.view()
          await table.play({op:'play',code,turn,move:move(action)})
          intents.push({index:actions.length,action,source,engine_sha256,options:opts,
            latencyMs:performance.now()-start})
        }
      } finally {tracker.close()}
      const receipt=table.receipt()
      score.record(receipt,intents)
      if (receipt.insurance&&!receipt.insurance.complete) break
    }
    return {...score.results(),engine:engine.stats,requested:hands}
  } finally {
    replay?.close()
    engine?.close()
    table.close()
  }
}
