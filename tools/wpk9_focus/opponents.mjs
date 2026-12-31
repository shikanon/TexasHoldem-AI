// New conditional policies. All branches ultimately execute existing legal
// rule primitives. The selection depends only on the current public path.
export const profiles={
  counter:['squeeze','pressure','trap','nit'],
  looseTrap:['station','passive','squeeze','trap'],
  barrel:['lag','maniac','pressure','guide_draw'],
  concede:['fit','odd','short','passive']
}

export function select(role,q,view){
  const choices=profiles[role]
  if(!choices)return role
  let raises=0,flats=0
  for(const [,move] of q.actions){
    if(move[0]==='r'){raises++;flats=0}
    else if(move==='c')flats++
  }
  const live=view.seats.filter(s=>!s.folded).length
  const price=view.legal.call/(view.pot+view.legal.call)
  // The public line carries initiative across streets. A large price,
  // multiple callers or repeated pressure changes the response family.
  if(price>=.32||raises>=3)return choices[3]
  if((raises&&flats>0)||live>=4&&view.board.length>0)return choices[2]
  if(raises||price>0)return choices[1]
  return choices[0]
}
export const onset=(block,member)=>201+(7*block+13*member)%41
