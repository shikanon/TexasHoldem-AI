// Synthetic deviations from a shared nine-seat distribution. No player IDs,
// histories, hidden hands or future cards enter this transformation.
export const profiles = Object.freeze(['nit','station','maniac','fit_or_fold','reg'])

const ranks = '23456789TJQKA'
const rank = c => ranks.indexOf(c[0])+2
const boards = new Map([['翻前',0],['翻牌',3],['转牌',4],['河牌',5]])
const chips = n => Number.isInteger(n) && n>=0 && n<=2147483647
function check(valid, message) { if (!valid) throw Error('WPK9 population: '+message) }

// A rough measure of how well the actor connects. On a paired board the
// public pair alone does not count as a hit. Count draws only before river.
// This is a behavioral feature, not an estimate of equity or clean outs.
function connection(hole, board) {
  const [a,b]=hole.map(rank)
  const pocket=a===b
  if (!board.length) {
    const high=Math.max(a,b),low=Math.min(a,b)
    if (pocket && high>=10 || high===14 && low>=13) return 'strong'
    if (pocket && high>=7 || high===14 && low>=10 ||
        high>=12 && low>=10 && hole[0][1]===hole[1][1]) return 'pair'
    return 'miss'
  }
  const visible=board.map(rank)
  const top=Math.max(...visible)
  const hits=visible.filter(v=>v===a || v===b)
  if (pocket && hits.length || !pocket && hits.length>=2) return 'strong'
  let draw=false
  for (const suit of new Set(hole.map(c=>c[1]))) {
    const shared=board.filter(c=>c[1]===suit).map(rank)
    const own=hole.filter(c=>c[1]===suit).map(rank)
    const count=shared.length+own.length
    if (count>=5 && (shared.length<5 || Math.max(...own)>Math.min(...shared))) return 'strong'
    if (board.length<5 && count===4) draw=true
  }
  const mask=rs=>rs.reduce((m,r)=>m | (1<<r) | (r===14 ? 2 : 0),0)
  const common=mask(visible), all=common | mask([a,b])
  for (let hi=14;hi>=5;hi--) {
    const run=31<<(hi-4)
    // Do not treat an already made public straight as a private hit.
    if ((common & run)===run) break
    if (!(run & (all^common))) continue
    const missing=run & ~all
    if (!missing) return 'strong'
    if (board.length<5 && !(missing & (missing-1))) draw=true
  }
  if (pocket && a>top || hits.includes(top)) return 'strong'
  if (pocket || hits.length) return 'pair'
  return draw ? 'draw' : 'miss'
}

// Split action family mass before weighting individual sizes. Adding more
// threshold sizes to the same group must not itself make a bot raise more.
export function populationPolicy(style, view, base) {
  check(profiles.includes(style),'unknown profile')
  const {hole,board,pot,bet,bigBlind,legal,seats,actor}=view
  const {call,raise,min,max}=legal
  check(chips(actor) && seats.length===9 && actor<9 && chips(seats[actor].stack) &&
    seats[actor].stack>0 && chips(pot) && pot>0 && chips(bet) && chips(bigBlind) && bigBlind>0 &&
    chips(call) && call<=seats[actor].stack && typeof raise==='boolean' &&
    (!raise || chips(min) && chips(max) && min>bet && min<=max),'bad public state')
  check(Array.isArray(hole) && Array.isArray(board) &&
    (view.street===undefined || boards.get(view.street)===board.length),'wrong street or board')
  const cards=[...hole,...board]
  check(hole.length===2 && [0,3,4,5].includes(board.length) &&
    cards.every(c=>typeof c==='string' && /^[2-9TJQKA][cdhs]$/.test(c)) &&
    new Set(cards).size===cards.length,'bad visible cards')
  check(Array.isArray(base.actions) && Array.isArray(base.prob) &&
    base.actions.length>0 && base.actions.length===base.prob.length,'bad base')
  const actions=[...base.actions], prob=[...base.prob]
  check(new Set(actions).size===actions.length && prob.every(p=>Number.isFinite(p) && p>=0 && p<=1) &&
    Math.abs(prob.reduce((a,b)=>a+b,0)-1)<1e-8,'bad distribution')
  const fold=actions.indexOf('f'), passive=actions.indexOf(call ? 'c' : 'x')
  const raises=[]
  let aggressive=0
  for (let i=0;i<actions.length;i++) {
    if (i===passive || i===fold && call>0) continue
    const move=actions[i]
    check(raise && typeof move==='string' && /^r[1-9][0-9]{0,9}$/.test(move) &&
      +move.slice(1)>=min && +move.slice(1)<=max,'illegal base action')
    raises.push(i)
    aggressive+=prob[i]
  }
  if (style==='reg' || actions.length===1) return {actions,prob}

  const pre=!board.length
  const fit=connection(hole,board)
  const strong=fit==='strong', miss=fit==='miss'
  const late=['CO','BTN','BB'].includes(seats[actor].position)
  const price=view.minimumEquity ?? call/(pot+call)
  check(Number.isFinite(price) && price>=0 && price<=1,'bad price')
  const pressure=Math.min(1,1.55*price+.4*call/seats[actor].stack)
  // Move a fraction of the source mass only if the destination exists.
  // In particular, never add a dominated call omitted by the base menu.
  const mass=[prob[fold]??0,prob[passive]??0,aggressive]
  const present=[fold>=0,passive>=0,raises.length>0]
  const shift=(from,to,part)=>{
    if (!present[to]) return
    const amount=mass[from]*part
    mass[from]-=amount
    mass[to]+=amount
  }
  const F=0,C=1,R=2
  switch (style) {
    case 'nit': {
      const retreat=strong ? 0 : Math.min(.98,
        (miss ? .77 : fit==='draw' ? .28 : .38)+.20*pressure-(pre && late ? .09 : 0))
      shift(C,F,retreat)
      shift(R,F,retreat)
      if (!strong) shift(R,C,miss ? .75 : .42)
      break
    }
    case 'station':
      shift(F,C,(pre ? .76 : miss ? .56 : .83)*(1-.58*pressure))
      shift(R,C,strong ? .53 : .86)
      break
    case 'maniac':
      shift(F,R,(pre ? .51 : .58)*(1-.36*pressure))
      shift(C,R,(pre ? .58 : call ? .62 : .72)*(1-.32*pressure))
      shift(F,C,.30*(1-.55*pressure))
      break
    case 'fit_or_fold':
      if (pre) {
        shift(F,C,(late ? .61 : .49)*(1-.80*pressure))
        if (!strong) shift(R,C,.36)
      } else {
        const retreat=miss ? .88+.10*pressure : strong ? 0 :
          fit==='draw' ? .12+.39*pressure : .32+.38*pressure
        shift(C,F,retreat)
        shift(R,F,retreat)
        if (miss) shift(R,C,.94)
        if (strong) shift(F,C,.44)
      }
      break
  }
  if (fold>=0) prob[fold]=mass[F]
  if (passive>=0) prob[passive]=mass[C]
  if (raises.length) {
    // The maniac can induce an attack even at a pure check/fold row. Move
    // that new mass to an eligible size near a pot-sized raise. Tilt the
    // existing mass gently so deep jams are not a default substitute.
    const target=style==='maniac' ? (pre ? .85 : 1) : style==='station' ? .35 : .55
    let closest=raises[0], best=Infinity, total=0
    for (const i of raises) {
      const to=Number(actions[i].slice(1))
      const fraction=(to-bet)/(pot+call)
      const gap=Math.abs(fraction-target)
      if (gap<best || gap===best && to<Number(actions[closest].slice(1))) {
        best=gap
        closest=i
      }
      const weight=1/(1+3*gap*gap)
      prob[i]*=weight
      total+=prob[i]
    }
    const old=Math.min(mass[R],aggressive)
    for (const i of raises) prob[i]=total ? old*prob[i]/total : 0
    prob[closest]+=mass[R]-old
  }
  return {actions,prob}
}

// Consume exactly one draw, even on forced actions, for paired simulations.
export function populationAction(style, view, base, random) {
  const {actions,prob}=populationPolicy(style,view,base)
  let u=random()
  check(Number.isFinite(u) && u>=0 && u<1,'invalid random draw')
  let action
  for (let i=0;i<actions.length;i++) {
    if (!prob[i]) continue
    action=actions[i]
    if (u<prob[i]) break
    u-=prob[i]
  }
  if (action==='f') return {type:'fold'}
  if (action==='c' || action==='x') return {type:'call'}
  return {type:'raise',to:Number(action.slice(1))}
}
