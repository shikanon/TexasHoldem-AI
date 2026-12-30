// F/C/R uses C for a legal check when call=0. Each path starts in
// exactly one legal action space. The model never learns from cards.
export const positions=['BTN','SB','BB','UTG','UTG+1','MP','LJ','HJ','CO']
export const chips=n=>Number.isSafeInteger(n) && n>=0 && n<=2147483647
export function check(ok,reason) { if (!ok) throw Error('WPK9 imitation: '+reason) }
export const total=a=>a.reduce((s,x)=>s+x,0)
export const empty=()=>Array(7).fill(0)
export const version='wpk9.public-frequencies.v1'
const columns=['period','player','position','street','call','pot','to_call','can_raise','live','action']
const levels=[4,4,4,3,9]
function validSpot({position,street,call,pot,to_call,can_raise,live}) {
  check(positions.includes(position) && chips(street) && street<=3 &&
    chips(call) && chips(pot) && pot>0 && chips(to_call) && to_call<=pot && call<=to_call &&
    typeof can_raise==='boolean' && chips(live) && live>=2 && live<=9,'invalid public context')
}
export function validate(row) {
  check(row && typeof row==='object' && Object.keys(row).length===columns.length &&
    columns.every(k=>Object.hasOwn(row,k)),'public columns only')
  const {player,period,action,call,to_call,can_raise}=row
  check(typeof player==='string' && /^p[0-9]{1,6}$/.test(player) && chips(period),'invalid anonymous groups')
  validSpot(row)
  check(typeof action==='string' && /^(f|c|x|r[1-9][0-9]{0,9})$/.test(action) &&
    (action[0]==='r'?can_raise && chips(+action.slice(1)) && +action.slice(1)>to_call:
      call>0?action==='c' || action==='f':action==='x'),'invalid public action')
}
export function path(row) {
  validSpot(row)
  const {street,call,pot,can_raise,live,position}=row
  const price=!call?0:8*call<=pot?1:3*call<=pot?2:3
  const groups=[Number(!!call)*2+Number(can_raise),street,price,live<=2?0:live<=4?1:2,
    positions.indexOf(position)]
  return groups.map((_,i)=>groups.slice(0,i+1).join('/'))
}
export const target=row=>row.action==='f'?0:row.action[0]==='r'?2:1
const size=row=>{
  const delta=Number(row.action.slice(1))-row.to_call
  const pot=row.pot+row.call
  return 3*delta<=pot?0:3*delta<=2*pot?1:delta<=pot?2:3
}
function feed(table,row) {
  const action=target(row)
  for (const key of path(row)) {
    if (!table.has(key)) table.set(key,empty())
    const bucket=table.get(key)
    bucket[action]++
    if (action===2) bucket[3+size(row)]++
  }
}
function blend(counts,prior,weight) {
  const n=total(counts)+weight
  return counts.map((v,i)=>(v+prior[i]*weight)/n)
}
export function predict(table,row) {
  const keys=path(row)
  let probs=row.call?(row.can_raise?[.45,.40,.15]:[.5,.5,0]):(row.can_raise?[0,.75,.25]:[0,1,0])
  let sizes=[.25,.35,.25,.15],baseline=probs,support=0
  for (const [i,key] of keys.entries()) {
    const bucket=table.get(key)
    if (!bucket) break
    probs=blend(bucket.slice(0,3),probs,i===0?6:24)
    sizes=blend(bucket.slice(3),sizes,16)
    if (!i) baseline=probs
    support=total(bucket.slice(0,3))
  }
  return {probs,sizes,baseline,support}
}
function evaluate(table,rows) {
  const stats=()=>({brier:0,log_loss:0,distribution:[0,0,0],
    bins:Array.from({length:5},()=>({n:0,hits:0,confidence:0}))})
  const baseline=stats(),conditional=stats()
  const observed=[0,0,0],n=rows.length
  for (const row of rows) {
    const {probs,baseline:prior}=predict(table,row)
    const y=target(row)
    observed[y]++
    for (const [m,p] of [[baseline,prior],[conditional,probs]]) {
      m.brier+=total(p.map((v,i)=>(v-Number(i===y))**2))
      m.log_loss-=Math.log(Math.max(1e-15,p[y]))
      p.forEach((v,i)=>m.distribution[i]+=v)
      const best=Math.max(...p)
      const bin=m.bins[Math.min(4,Math.floor(5*best))]
      bin.n++
      bin.confidence+=best
      bin.hits+=Number(p.indexOf(best)===y)
    }
  }
  function normalized(m) {
    return {brier:m.brier/n,log_loss:m.log_loss/n,mean_prediction:m.distribution.map(x=>x/n),
      ece:total(m.bins.map(b=>Math.abs(b.confidence-b.hits)))/n,
      bins:m.bins.map(b=>({n:b.n,confidence:b.n?b.confidence/b.n:null,accuracy:b.n?b.hits/b.n:null}))}
  }
  return {n,observed,baseline:normalized(baseline),conditional:normalized(conditional)}
}

export function fit(rows) {
  check(Array.isArray(rows),'input must be public rows')
  const playerIds=new Set(),periods=new Set()
  for (const row of rows) {
    validate(row)
    playerIds.add(row.player)
    periods.add(row.period)
  }
  check(playerIds.size>=2 && periods.size>=2,'need at least two players and periods')
  // Split using group IDs alone. Never shuffle individual decisions. Every
  // repeated rotation of the same synthetic deal stays on one side of time.
  const holdout=new Set([...playerIds].sort().slice(-Math.ceil(playerIds.size/5)))
  const cut=[...periods].sort((a,b)=>a-b)[Math.floor(periods.size*.8)]
  const training=[],temporal=[],unseen=[]
  let excluded=0
  for (const row of rows) {
    const held=holdout.has(row.player)
    if (row.period<cut && held) excluded++
    else (row.period<cut?training:held?unseen:temporal).push(row)
  }
  check(training.length && temporal.length && unseen.length,'empty split; add public observations')
  const table=new Map()
  for (const row of training) feed(table,row)
  const report={split:{players:playerIds.size,held_players:holdout.size,periods:periods.size,
    training_periods:Math.floor(periods.size*.8),training:training.length,excluded},
    temporal:evaluate(table,temporal),unseen:evaluate(table,unseen)}
  const model={version,counts:Object.fromEntries([...table].sort(([a],[b])=>a.localeCompare(b,'en')))}
  return {model,report}
}

export function parseModel(model) {
  check(model?.version===version && Object.keys(model).length===2 && model.counts &&
    typeof model.counts==='object' && !Array.isArray(model.counts),'unknown model format')
  const table=new Map(Object.entries(model.counts))
  check(table.size>0,'empty model')
  const children=new Map()
  for (const [key,row] of table) {
    const parts=key.split('/')
    check(parts.length<=5 && parts.every((x,i)=>/^[0-9]$/.test(x) && +x<levels[i]) &&
      Array.isArray(row) && row.length===7 && row.every(chips) && total(row)>0 &&
      total(row.slice(3))===row[2] && (+parts[0]>=2 || row[0]===0) && (+parts[0]%2 || row[2]===0),
      'invalid count table')
    if (parts.length>1) {
      const parent=parts.slice(0,-1).join('/')
      check(table.has(parent),'orphan counts')
      const counts=children.get(parent)??empty()
      row.forEach((v,i)=>counts[i]+=v)
      children.set(parent,counts)
    }
  }
  for (const [key,row] of table) if (key.split('/').length<5)
    check(row.every((n,i)=>n===children.get(key)?.[i]),'inconsistent counts')
  return table
}
