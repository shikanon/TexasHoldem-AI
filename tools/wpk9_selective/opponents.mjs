// Four position and commitment profiles held out of earlier panels. Each
// selects an existing legal action rule using only current public inputs.
export const profiles={
  steal:['tag','lag','guide_draw','fit'],
  patient:['nit','guide','trap','station'],
  defender:['guide_draw','pressure','passive','squeeze'],
  sticky:['passive','station','odd','maniac']
}

export function select(role,q,view){
  const choices=profiles[role]
  if(!choices)return role
  if(!view.board.length){
    const offset=(q.seat+9-q.button)%9
    return choices[[8,0,1].includes(offset)?1:0] // CO, button, small blind
  }
  const remaining=view.seats[view.actor].stack
  const call=view.legal.call
  return choices[remaining<=1.5*view.pot||call>=.30*(view.pot+call)?3:2]
}
export const onset=(block,member)=>201+(11*block+17*member)%47
