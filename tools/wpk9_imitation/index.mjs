import {readFileSync,statSync} from 'node:fs'
import {positionOf} from '../wepoker9_stats.mjs'
import {parseModel,predict,check,chips} from './frequencies.mjs'
import {strengthDraw} from './strength.mjs'

function draw(values,u) {
  let last=0
  for (let i=0;i<values.length;i++) if (values[i]) {
    last=i
    if (u<values[i]) return [i,u/values[i]]
    u-=values[i]
  }
  return [last,1-Number.EPSILON]
}
export function loadClone(file) {
  check(statSync(file).size<=2*1024*1024,'oversized model')
  let model
  try { model=JSON.parse(readFileSync(file,'utf8')) } catch { throw Error('invalid imitation model') }
  const counts=parseModel(model)
  const rank=strengthDraw()
  return (q,view,u)=>{
    const {call,raise,min,max}=view.legal
    const {pot,bet}=view
    check(chips(q.seat) && q.seat<9 && chips(q.button) && q.button<9 &&
      typeof q.board==='string' && Array.isArray(q.actions) &&
      (!raise || chips(min) && chips(max) && min>bet && min<=max) &&
      Number.isFinite(u) && u>=0 && u<1,'invalid decision')
    const row={position:positionOf(q.seat,q.button),street:[0,6,8,10].indexOf(q.board.length),
      live:9-q.actions.filter(x=>x[1]==='f').length,can_raise:raise,call,pot,to_call:bet}
    const {support,probs,sizes}=predict(counts,row)
    if (!support) return {action:call?'f':'x',fallback:'unseen_legal_pattern'}
    const [choice,within]=draw(probs,rank(q.hole,q.board,u))
    if (choice===0) return {action:'f'}
    if (choice===1) return {action:call?'c':'x'}
    check(raise,'raise locked')
    const [bucket]=draw(sizes,within)
    const size=bet+Math.round([1/3,2/3,1,1.5][bucket]*(pot+call))
    return {action:'r'+Math.max(min,Math.min(max,size))}
  }
}
