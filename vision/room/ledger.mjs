// Validate the unmodified Trainer result on an unpublished Room.copy().
// A paid table commits the C++ net result in its place, never as a second
// deduction. Either the whole transition succeeds or no view changes.
import { insurance } from '../../tools/wepoker9_insurance.mjs'
import { baseRequest,bySeat,button,check,sum } from './trainer.mjs'

export async function settle(room,hand,mode,worker,hero,terms) {
  check(!room.active && room.game && room.hands===hand.hand,'not a closed hand')
  const {game}=room, seats=bySeat(room)
  const {opening,actions}=hand
  const paid=seats.map(s=>s.paid)
  const nativeWon=seats.map(s=>s.won)
  const live=seats.flatMap((s,i)=>s.folded?[]:[i])
  const pot=game.pot
  const result=room.history[0].result
  check(!!game.reveals===(live.length>1) && result.number===hand.hand && result.boards.length===1,
    'showdown mismatch')
  check(sum(nativeWon)===pot && sum(paid)===pot &&
    seats.every((s,i)=>s.stack===opening[i]-paid[i]+s.won),'native balance mismatch')
  let next_stack=seats.map(s=>s.stack), won=nativeWon, fee=0
  let extra={}
  let policy=null
  if (mode!=='native') {
    const request={...baseRequest(room,hand,mode),op:'settle',board:result.boards[0].join(''),
      show:seats.map(s=>game.reveals && !s.folded?s.hole.join(''):null)}
    const r=await worker.request(request)
    const expected=mode==='fixed100'?(pot>=100?100:0):
      mode==='flop_only' && !game.reveals && !game.street?0:Math.min(18,Math.floor(3*pot/100))
    check(r.fee===expected && r.pot===pot && r.street===game.street &&
      r.live.join(',')===live.join(',') && r.paid.every((v,i)=>v===paid[i]) &&
      sum(r.won)+r.fee===pot && sum(r.pots.map(p=>p.gross))===pot &&
      sum(r.pots.map(p=>p.fee))===r.fee && r.actions.length===actions.length &&
      r.actions.every(({seat,action},i)=>seat===actions[i][0] && action===actions[i][1]),
      'C++ replay mismatch')
    const gross=Array(9).fill(0)
    for (const p of r.pots) {
      const winners=p.winners.toSorted((a,b)=>
        ((a+8-button(room))%9)-((b+8-button(room))%9))
      check(winners.length>0 && sum(p.awards)===p.gross-p.fee,'unbalanced pot')
      winners.forEach((i,k)=>gross[i]+=Math.floor(p.gross/winners.length)+Number(k<p.gross%winners.length))
    }
    check(gross.every((v,i)=>v===nativeWon[i]),'gross settlement disagrees with Trainer')
    ;({next_stack,won,fee}=r)
    extra={pots:r.pots,returned:r.returned,events:r.actions}
    if (terms) {
      // Synthetic independent wallet. Missing payouts stay unknown.
      policy=insurance({pots:r.pots,live:r.live,street:r.street,
        quotes:terms.quotes,settlements:terms.settlements})
    }
    for (const [i,s] of seats.entries()) {
      check(next_stack[i]===opening[i]+r.net[i] && next_stack[i]===opening[i]-paid[i]+won[i],
        'invalid net balance')
      s.stack=next_stack[i]
      s.won=won[i]
      room.members[s.player].stack=s.stack
    }
    const winnings=game.seats.filter(s=>s.won).map(s=>room.members[s.player].name+' 赢得 '+s.won)
    result.summary=winnings.join(' · ') || '无派彩'
    result.log=[...result.log.slice(0,game.log.length),'抽水 '+fee,
      ...r.pots.flatMap((p,j)=>p.awards.flatMap((n,i)=>n?
        [(j?'边池 '+j:'主池')+' · '+seats[i].position+' 赢得 '+n]:[]))]
  }
  const net=next_stack.map((n,i)=>n-opening[i])
  check(sum(net)===-fee && next_stack.every(v=>Number.isSafeInteger(v)&&v>=0),'unbalanced hand')
  const total_net=net.map((n,i)=>!policy?n:policy.net[i]==null?null:n+policy.net[i])
  return {...hand,...extra,mode,hero,bb:6,sb:3,ante:room.cfg.ante,button:button(room),street:game.street,
    pot,live,saw_flop:game.street>0 || live.length>1,paid,won,net,next_stack,fee,insurance:policy,
    total_net,hero_net:net[hero],hero_total:total_net[hero],ui_only:mode==='native'}
}
