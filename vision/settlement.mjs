const sum=xs=>xs.reduce((a,b)=>a+b,0)

// The renderer switches directly from the last actor to a settlement screen.
// In a one-step local room an opening bet or a raise needs another response.
// The possible closing actions are therefore fold/call or a final check.
// Public replay gives the post-refund stacks, eligible pots and live seats.
// We never make up hidden cards or claim to verify a showdown ranking.
export async function closeHand(replay,last,seen,mode,submitted) {
  const fee=sum(last.q.stack)-sum(seen.stacks)
  const pct=Math.min(18,Math.floor(seen.pot*3/100))
  const choices=submitted?[submitted]:last.legal.call?['f','c']:['x']
  const matching=[]
  for(const move of choices) {
    const actions=[...last.q.actions,[last.actor,move]]
    const s=await replay.inspect({...last.q,actions})
    if(!s.closed||s.pot!==seen.pot)continue
    const sawFlop=s.street>0||s.live.length>1
    const charge=mode==='native'?0:mode==='fixed100'?(s.pot>=100?100:0):
      mode==='every_hand'||sawFlop?pct:0
    if(fee!==charge)continue
    const gains=seen.stacks.map((n,i)=>n-s.stack[i])
    if(sum(gains)!==s.pot-fee||gains.some((n,i)=>n<0||n>sum(
      s.pots.filter(p=>p.eligible.includes(i)).map(p=>p.chips))))continue
    matching.push(move)
  }
  return matching.length===1?{fee,move:matching[0]}:null
}
