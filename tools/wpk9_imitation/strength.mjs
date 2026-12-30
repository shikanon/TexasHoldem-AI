import {check} from './frequencies.mjs'

const ranks='23456789TJQKA', suits='cdhs'
const deck=Array.from(ranks,(r,i)=>Array.from(suits,s=>({rank:i+2,suit:s,card:r+s}))).flat()
const card=new Map(deck.map(c=>[c.card,c]))
function straight(ranks) {
  let previous=0,run=0
  for (const r of ranks) {
    run=r===previous-1?run+1:1
    if (run===5) return r+4
    previous=r
  }
  return previous===2 && run===4 && ranks[0]===14?5:0
}
function pack(type,ranks) {
  let value=type
  for (let i=0;i<5;i++) value=15*value+(ranks[i]??0)
  return value
}

// This ordinal rule is independent of all training examples. It compares
// made hands only after the flop, without future cards or opponent ranges.
export function ordinal(a,b,board) {
  const hi=Math.max(a.rank,b.rank),lo=Math.min(a.rank,b.rank)
  if (!board.length) return hi===lo?52+4*hi:
    4*hi+2*lo+(a.suit===b.suit?6:0)+(hi===14?4:0)-Math.min(9,hi-lo-1)
  const counts=new Uint8Array(15)
  const cards=[a,b,...board]
  const suitCounts={c:0,d:0,h:0,s:0}
  let flush
  for (const c of cards) {
    counts[c.rank]++
    if (++suitCounts[c.suit]===5) flush=c.suit
  }
  const all=[],groups=[[],[],[],[],[]]
  for (let r=14;r>1;r--) if (counts[r]) {
    all.push(r)
    groups[counts[r]].push(r)
  }
  if (flush) {
    const suited=cards.filter(c=>c.suit===flush).map(c=>c.rank).sort((x,y)=>y-x)
    const top=straight(suited)
    // In no more than seven cards, a flush and a full house or quads
    // cannot coexist. Five suited cards necessarily have distinct ranks.
    return top?pack(8,[top]):pack(5,suited)
  }
  const [,singles,pairs,trips,quads]=groups
  if (quads.length) return pack(7,[quads[0],all.find(r=>r!==quads[0])])
  if (trips.length && (pairs.length || trips.length>1))
    return pack(6,[trips[0],Math.max(pairs[0]??0,trips[1]??0)])
  const top=straight(all)
  if (top) return pack(4,[top])
  if (trips.length) return pack(3,[trips[0],...singles.slice(0,2)])
  if (pairs.length>=2) return pack(2,[pairs[0],pairs[1],all.find(r=>r!==pairs[0] && r!==pairs[1])])
  if (pairs.length) return pack(1,[pairs[0],...singles.slice(0,3)])
  return pack(0,all)
}

export function strengthDraw() {
  let previous,quantiles
  return function draw(hole,board,u) {
    check(typeof hole==='string' && hole.length===4 && typeof board==='string' &&
      [0,6,8,10].includes(board.length) && /^(?:[2-9TJQKA][cdhs])+$/.test(hole+board) &&
      new Set((hole+board).match(/../g)).size===2+board.length/2,'invalid visible cards')
    // A uniform component avoids deterministically folding every weak hand.
    if (u>=.65) return (u-.65)/.35
    const shown=(board.match(/../g)??[]).map(c=>card.get(c))
    if (board!==previous) {
      const available=deck.filter(c=>!shown.includes(c))
      const mass=new Map()
      let n=0
      for (let i=0;i<available.length;i++) for (let j=0;j<i;j++) {
        const k=ordinal(available[i],available[j],shown)
        mass.set(k,(mass.get(k)??0)+1)
        n++
      }
      quantiles=new Map()
      let seen=0
      for (const [k,count] of [...mass].sort(([a],[b])=>a-b)) {
        quantiles.set(k,[seen/n,count/n])
        seen+=count
      }
      previous=board
    }
    const k=ordinal(card.get(hole.slice(0,2)),card.get(hole.slice(2)),shown)
    const [lo,mass]=quantiles.get(k)
    return Math.min(1-Number.EPSILON,lo+mass*(u/.65))
  }
}
