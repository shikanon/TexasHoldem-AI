// At a hand boundary, estimate resemblance to a table of self-play
// apprentices. No labels, private cards, chips won, or current actions enter.
import {countEvents} from '../wpk9_session/controller.mjs'
const check=(v,m)=>{if(!v)throw Error(m)}
const prior=[.30,.16,.22,.56,.09,.22,.29,.44,.09,.28,.34,.36]
export const rates=Object.freeze([.90,.976])
const empty=()=>Array.from({length:9},()=>Array(24).fill(0))
function stats(rows,seat){
  const x=[]
  for(let j=0;j<12;j++){
    const data=[]
    for(let i=0;i<9;i++)if(i!==seat){
      const n=rows[i][2*j],hits=rows[i][2*j+1]
      check(Number.isFinite(hits)&&Number.isFinite(n)&&hits>=0&&hits<=n+1e-7,'bad public events')
      data.push((hits+5*prior[j])/(n+5))
    }
    // Canonical order removes sensitivity to a permutation of the seats.
    data.sort((a,b)=>a-b)
    const m=data.reduce((a,b)=>a+b,0)/8
    x.push(m,Math.sqrt(data.reduce((a,b)=>a+(b-m)**2,0)/8))
  }
  return x
}
export function publicFeatures(seat){
  check(Number.isInteger(seat)&&seat>=0&&seat<9,'invalid seat')
  const tables=rates.map(empty)
  let n=0
  return {observe(receipt){
    check(receipt.sequence===n+1,'wrong hand at table')
    const event=countEvents(receipt)
    for(let i=0;i<9;i++)if(i!==seat)for(let k=0;k<rates.length;k++){
      const v=tables[k][i]
      for(let j=0;j<24;j++)v[j]=rates[k]*v[j]+event[i][j]
    }
    n++
  },get count(){return n},vector(){return tables.map(rows=>stats(rows,seat))}}
}
export function estimate({mean,scale,coef},x){
  let u=coef[0]
  for(let j=0;j<x.length;j++)u+=coef[j+1]*(x[j]-mean[j])/scale[j]
  check(Number.isFinite(u),'invalid style forecast')
  return 1/(1+Math.exp(-u))
}
export function selector(){
  let on=false,streak=0,switches=0
  return function update(hands,short,long){
    check(Number.isSafeInteger(hands)&&hands>=0&&[short,long].every(x=>x>=0&&x<=1),'bad history')
    const score=(short+long)/2
    const evidence=on?(score<=.35||short<=.15):(score>=.70&&short>=.55)
    streak=hands>=10&&evidence?streak+1:0
    if(streak>=2){on=!on;streak=0;switches++}
    return {hands,short,long,score,streak,switches,expert:on?'memory1':'origin'}
  }
}
export function reader(seat,models){
  const table=publicFeatures(seat),choose=selector()
  let state=choose(0,0,0)
  return {get state(){return {...state}},observe(receipt){
    table.observe(receipt)
    const v=table.vector()
    state=choose(table.count,...models.map((m,i)=>estimate(m,v[i])))
  }}
}
