// One public, already settled full-ring receipt. The caller binds these rows
// to the roster for THIS hand; no identity or earlier seat is inferred here.
import {observations,positionOf} from '../wepoker9_stats.mjs'

const metrics = {
  vpip:'vpip', pfr:'pfr', three_bet:'threeBet', wtsd:'wtsd',
  fold_to_cbet:'foldCbet', fold_to_three_bet:'fold3bet'
}
function streetCounts(){
  return {facing:[0,0],raise:[0,0],large:[0,0]}
}
function add(pair,hit){
  pair[0]++
  pair[1]+=Number(hit)
}

// All counters have the form [eligible opportunities, hits]. An unobserved
// opportunity is [0,0], not a negative outcome. Street 0 is preflop.
export function handEvents({button,bb,actions,live,saw_flop}){
  if(!Array.isArray(actions)||actions.length>2048)throw Error('invalid public action stream')
  const events=Array.from(actions,({seat,street,action,pot,bet,call,to_call,can_raise})=>
    ({seat,street,action,pot,bet,call,to_call,can_raise}))
  const rows=observations({button,bb,actions:events,live,saw_flop})
  const seats=Array.from({length:9},(_,seat)=>({
    pos:positionOf(seat,button),
    counts:{vpip:[0,0],pfr:[0,0],threeBet:[0,0],wtsd:[0,0],foldCbet:[0,0],fold3bet:[0,0],af:[0,0]},
    gap:[0,0],
    byStreet:Array.from({length:4},streetCounts)
  }))
  // The common replay accounts for legal short raises, whether betting
  // reopened, the preflop aggressor, direct c-bet responses and all-in runs.
  for(const {seat,metric,hit} of rows){
    if(Object.hasOwn(metrics,metric))add(seats[seat].counts[metrics[metric]],hit)
  }
  for(const {counts:{vpip,pfr},gap} of seats){
    // Compare VPIP and PFR on the SAME eligible hands. A call facing a
    // covering shove counts toward VPIP, but is not evidence of a passive
    // preference when raising was never an option. Do not fit gap as an
    // additional independent observation alongside its components.
    if(vpip[0]&&pfr[0])add(gap,vpip[1]-pfr[1])
  }
  for(const {seat,street,call,can_raise,action,to_call,pot} of events){
    const row=seats[seat],part=row.byStreet[street]
    const raised=action[0]==='r'
    if(call)add(part.facing,action==='f')
    if(can_raise)add(part.raise,raised)
    // The action is a target amount. Compare the raise increment to the
    // pot after matching the outstanding wager, not to the old pot.
    // Match feature 9 in the existing history model (97% of pot).
    if(raised)add(part.large,(Number(action.slice(1))-to_call)/(pot+call)>=.97)
    // Aggression factor is odds, not a probability. With a beta posterior
    // on this pair, the smoothed odds are alpha / beta. Checks and folds
    // provide no AF observations. A later bet and call can both count.
    if(street>0&&(raised||action==='c'))add(row.counts.af,raised)
  }
  return seats
}
