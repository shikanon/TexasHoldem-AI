// Experimental prior for near misses. Only the index discards raise sizes.
// Never replace a live action, stack, pot or legal limit with a template value.
import { createHash } from 'node:crypto'
import { readFileSync } from 'node:fs'
import { decisionInput } from '../wepoker9_worker.mjs'

const settings = Object.freeze({
  version:'gtopen-projection-v1', minDepthBB:30, maxDepthBB:300, openMinBB:2, openMaxBB:6,
  multiplierMin:1.8, multiplierMax:5.4, maxCommitment:0.60, minConfidence:0.35
})
const shape = path => path.replace(/r[0-9]+/g,'r')
const relative = (seat,button) => (seat-button+15)%9
const cost = ratio => Math.abs(Math.log2(ratio))
const miss = reason => ({source:'rule',projection:false,stack_projection:false,reason,confidence:0})
function valid(a,legal) {
  if (a==='f' || a==='c') return legal.call>0
  if (a==='x') return legal.call===0
  const to=Number(a?.slice(1))
  return /^r[1-9][0-9]*$/.test(a) && legal.raise===true && to>=legal.min && to<=legal.max
}

function readIndex(asset) {
  const bytes=readFileSync(asset.path)
  if (createHash('sha256').update(bytes).digest('hex')!==asset.sha256) throw Error('GTOpen source changed')
  const table=JSON.parse(bytes)
  if (table.tree!=='no-squeeze-no-cold4-v1') throw Error('unsupported projection tree')
  const byPath=new Map()
  for (const [path,[actor,actions,cdf]] of Object.entries(table.rows)) {
    const key=shape(path)
    if (byPath.has(key)) throw Error('ambiguous GTOpen bet menu')
    const priorRaises=Array.from(path.matchAll(/r([0-9]+)\./g),m=>Number(m[1]))
    byPath.set(key,{path,actor,actions,cdf,priorRaises})
  }
  return byPath
}

function distribution(row,hole) {
  if (!/^(?:[23456789TJQKA][cdhs]){2}$/.test(hole) || hole.slice(0,2)===hole.slice(2)) throw Error('invalid cards')
  const ranks='23456789TJQKA'
  const a=ranks.indexOf(hole[0]), b=ranks.indexOf(hole[2])
  const hi=Math.max(a,b), lo=Math.min(a,b)
  const k=hole[1]===hole[3]?hi*13+lo:lo*13+hi
  const n=row.actions.length-1
  const cdf=[0,...row.cdf.slice(k*n,(k+1)*n),65535]
  const prob=row.actions.map((_,i)=>(cdf[i+1]-cdf[i])/65535)
  if (!prob.every(p=>Number.isFinite(p)&&p>=0&&p<=1)) throw Error('invalid GTOpen probability')
  return {prob,hand_class:k}
}

function pick(actions,prob,u) {
  let last
  for (let i=0; i<actions.length; ++i) {
    if (!prob[i]) continue
    if (u<prob[i]) return actions[i]
    u-=prob[i]
    last=actions[i]
  }
  return last
}

function approximate(index,q,legal,u,ante) {
  const rel=seat=>relative(seat,q.button)
  const key=q.actions.map(([s,a])=>rel(s)+a+'.').join('')
  const row=index.get(shape(key))
  if (!row || row.actor!==rel(q.seat)) return miss('uncovered_sequence')
  const involved=new Set([q.seat]), folded=new Set()
  const paid=Array(9).fill(0)
  paid[(q.button+1)%9]=q.sb
  paid[(q.button+2)%9]=q.bb
  const ratios=[]
  let bet=q.bb, increment=q.bb
  for (const [seat,token] of q.actions) {
    if (token==='f') { folded.add(seat); continue }
    involved.add(seat)
    if (token.startsWith('r')) {
      const target=Number(token.slice(1))
      const i=ratios.length, multiple=target/bet
      if (target<bet+increment || (i===0 ?
          multiple<settings.openMinBB || multiple>settings.openMaxBB :
          multiple<settings.multiplierMin || multiple>settings.multiplierMax)) return miss('size_limit')
      ratios.push(multiple/(row.priorRaises[i]/(row.priorRaises[i-1]??q.bb)))
      increment=target-bet
      bet=target
    }
    paid[seat]=bet
    if (bet>(q.stack[seat]-ante)*settings.maxCommitment) return miss('commitment_limit')
  }
  if (legal.call!==bet-paid[q.seat] || bet>(q.stack[q.seat]-ante)*settings.maxCommitment)
    return miss('commitment_limit')
  const depths=[...involved].map(i=>q.stack[i]/q.bb)
  if (depths.some(x=>x<settings.minDepthBB||x>settings.maxDepthBB)) return miss('depth_limit')
  const others=q.stack.filter((stack,i)=>!involved.has(i) && !folded.has(i) &&
    (stack<50*q.bb || stack>200*q.bb)).length
  const refBet=row.priorRaises.at(-1)??q.bb
  // Use the reference raise multiplier at the REAL price. Reject the whole
  // proposal when a legal mapping is unavailable. Do not turn it into a jam.
  const actions=row.actions.map(a=>a[0]==='r'?'r'+Math.round(bet*Number(a.slice(1))/refBet):a)
  if (!actions.every(a=>valid(a,legal)) || new Set(actions).size!==actions.length) return miss('illegal_menu')
  if (actions.some(a=>a[0]==='r' && Number(a.slice(1))>(q.stack[q.seat]-ante)*settings.maxCommitment))
    return miss('commitment_limit')
  const sizeError=ratios.reduce((s,x)=>s+cost(x),0)
  const depthError=Math.max(...depths.map(x=>cost(x/100)))
  const confidence=.95*Math.exp(-.32*depthError-.4*sizeError-.06*others)
  if (confidence<settings.minConfidence) return miss('low_confidence')
  const {hand_class,prob}=distribution(row,q.hole)
  const shifted=q.stack.some(s=>s!==600)
  return {action:pick(actions,prob,u),actions,prob,actor:q.seat,hand_class,method:'gtopen_projection',
    source:'projection',projection:true,stack_projection:shifted,approximate:true,
    infoset:row.path,actual_path:key,confidence,depths,ratios,other_extreme_stacks:others,
    reason:sizeError>0?(shifted?'size_and_stack_context':'size_context'):'stack_context'}
}

// The caller owns external and closes it. One instance per match worker.
export function createProjection(external) {
  const cache=new Map()
  async function propose(input,legal,u) {
    const q=decisionInput(input)
    const result=await external.decide('gtopen',q,legal,u)
    if (result) return {...result,source:'direct',projection:false,confidence:1}
    const ante=q.profile==='wpk9-each-1sb'?3:q.profile==='wpk9-each-1bb'?6:null
    if (q.board || !ante || q.sb!==3 || q.bb!==6 || q.rounding!=='floor' ||
        q.allocation!=='proportional' || !['flop_only','every_hand'].includes(q.mode)) return miss('unsupported')
    if (external.identity.strictStacks && q.stack.some(s=>s!==600)) return miss('strict_stacks')
    const key=ante+'-'+q.mode
    if (!cache.has(key)) cache.set(key,readIndex(external.identity.gtopen[key]))
    return approximate(cache.get(key),q,legal,u,ante)
  }
  async function decide(q,legal,u) {
    const r=await propose(q,legal,u)
    return r.source==='rule'?null:r
  }
  async function resolve(q,legal,u,rule) {
    const r=await propose(q,legal,u)
    if (r.source==='direct') return r
    if (u<r.confidence) {
      // Conditional uniforms must cover [0,1) on BOTH branches.
      return {...r,action:pick(r.actions,r.prob,u/r.confidence)}
    }
    const action=await rule(Math.min(1-Number.EPSILON/2,(u-r.confidence)/(1-r.confidence)))
    if (!valid(action,legal)) throw Error('illegal projection fallback')
    const reason=r.projection?'confidence_gate':r.reason
    return {action,source:'rule',projection:false,stack_projection:false,reason,
      confidence:r.confidence,fallback:'gtopen_'+reason}
  }
  return {identity:settings,decide,resolve}
}
