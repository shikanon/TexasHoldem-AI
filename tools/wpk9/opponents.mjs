// Independent rule players. No probability, value or range comes from the hero.
// 169 classes, weighted by physical combo count. These are teaching ranges,
// not copied solver matrices. Fractional boundaries mix the last included hand.
import {positionOf} from '../wepoker9_stats.mjs'

const ranks='23456789TJQKA'
const limit=(x,a=0,b=1)=>Math.max(a,Math.min(b,x))
const positions=['UTG','UTG+1','MP','LJ','HJ','CO','BTN','SB','BB']
const rfi=[.10,.115,.13,.15,.18,.22,.425,.35,0]
const classes=[]
for(let hi=14;hi>=2;hi--) for(let lo=hi;lo>=2;lo--) {
  for(const suited of hi===lo?[false]:[true,false]) {
    const pair=hi===lo
    const key=ranks[hi-2]+ranks[lo-2]+(pair?'':suited?'s':'o')
    const strength=pair?22+hi*2.8:2*hi+lo+(suited?3:0)+(hi===14?2:0)+
      (lo>=10?1:0)-Math.min(5,hi-lo-1)+(hi===14&&lo<=5&&suited?2:0)
    classes.push({key,weight:pair?6:suited?4:12,strength})
  }
}
let total=0
for(const c of classes.sort((a,b)=>b.strength-a.strength)) {
  c.start=total
  total+=c.weight
}
const byName=Object.fromEntries(classes.map(c=>[c.key,c]))
const mass=(c,t)=>limit((t*1326-c.start)/c.weight)
export function chart() {
  return Object.fromEntries(positions.map((pos,i)=>[pos,classes.map(c=>({
    hand:c.key,combos:c.weight,open:mass(c,rfi[i]),
    complete:pos==='SB'?mass(c,.53)-mass(c,.35):0
  }))]))
}
export function handClass(h) {
  const [a,b]=[h[0],h[2]].sort((x,y)=>ranks.indexOf(y)-ranks.indexOf(x))
  return a+b+(a===b?'':h[1]===h[3]?'s':'o')
}

// Width multiplier, initiative, showdown persistence, sizing, bluff frequency.
// Each seat has its own strategy even when another player at the table changes.
export const styles={
  guide:[1,1,1,.52,.03], guide_draw:[1,1.1,1,.70,.10],
  nit:[.58,.77,.63,.67,.012], tag:[1.06,1.26,.9,.65,.065],
  lag:[1.48,1.43,1.1,.85,.18], station:[2.6,.26,1.75,.42,.008],
  maniac:[2.1,1.65,1.42,1.38,.36], passive:[1.52,.32,1.35,.35,.015],
  fit:[1.84,.58,.51,.58,.022], short:[.84,1.2,.97,.75,.025],
  squeeze:[1.14,1.35,1.05,.86,.085], odd:[1.22,1.18,1.13,1.12,.095],
  // Held out of the standard development lineups.
  trap:[.85,.61,1.18,1.15,.03], pressure:[1.23,1.4,.93,1.29,.16]
}
export function spot(q) {
  const raises=q.actions.filter(x=>x[1][0]==='r')
  const opener=raises.length?positions.indexOf(positionOf(raises[0][0],q.button)):-1
  const flats=q.actions.slice(q.actions.findLastIndex(x=>x[1][0]==='r')+1).filter(x=>x[1]==='c').length
  const pos=positions.indexOf(positionOf(q.seat,q.button))
  const path=raises.length>=3?'4bet+':raises.length===2?'3bet':raises.length?
    (flats?'squeeze':'open'):(flats?'limp':'unopened')
  return {pos,opener,flats,raises:raises.length,path}
}

function postStrength(view,evaluate) {
  const {hole,board}=view
  const score=evaluate([...hole,...board])
  const klass=Math.floor(score/15**5)
  const onBoard=board.length===5 && score===evaluate(board)
  const hit=hole.some(h=>board.some(b=>b[0]===h[0]))
  const top=Math.max(...board.map(c=>ranks.indexOf(c[0])))
  const bigPair=hole.some(h=>ranks.indexOf(h[0])===top) ||
    (hole[0][0]===hole[1][0] && ranks.indexOf(hole[0][0])>top)
  const strong=klass>=3 || (klass===2 && hit)
  const made=onBoard?.095:strong?.91:bigPair?.66:hit||hole[0][0]===hole[1][0]?.42:
    hole.some(h=>h[0]==='A')?.17:.075
  const cards=[...board,...hole]
  const flush=hole.some(h=>cards.filter(c=>c[1]===h[1]).length===4)
  const values=new Set(cards.map(c=>ranks.indexOf(c[0])+2))
  if(values.has(14)) values.add(1)
  let straight=false
  for(let j=1;j<=10;j++) {
    const line=[j,j+1,j+2,j+3,j+4]
    if(line.filter(x=>values.has(x)).length===4 && hole.some(h=>{
      const r=ranks.indexOf(h[0])+2
      return !board.some(b=>h[0]===b[0])&&(line.includes(r)||(j===1&&r===14))
    })) straight=true
  }
  return {made,draw:board.length<5&&(flush||straight)}
}

// The input size is a street total, in integer chips excluding the ante.
export function rule(kind,q,view,u,evaluate) {
  const {pot,bet,legal,board,actor,seats}=view
  const {call,raise,min,max}=legal
  const [width,initiative,sticky,size,bluff]=styles[kind]
  const check=call?'c':'x'
  const to=x=>'r'+limit(Math.round(x),min,max)
  const live=seats.filter(s=>!s.folded).length
  const price=view.minimumEquity??call/(pot+call)
  if(!board.length) {
    const {pos,raises,flats,opener}=spot(q)
    const c=byName[handClass(q.hole)]
    const short=kind==='short'&&seats[actor].stack<=24*q.bb
    const guide=kind==='guide'||kind==='guide_draw'
    const flatFirst=kind==='station'||kind==='passive'||kind==='fit'
    const depth=seats[actor].stack/q.bb
    let play,attack
    if(!raises) {
      const range=(rfi[pos]||.33)*width
      play=mass(c,Math.min(.95, Math.max(pos===7?.53*width:0,range+(flats?.10:0))))
      attack=mass(c,range*(flats?.84:1)*(guide?1:initiative))
      if(flatFirst) attack*=.5
      if(kind==='trap') attack*=.4
    } else {
      const blind=pos>=7
      const late=opener>=5
      const pct=raises>=3?.022:raises===2?.068:late?.22:.125
      const adjust=limit(1.2-1.7*price,.45,1.22)*limit((depth+5)/36,.70,1)
      play=mass(c,pct*width*(blind?1.35:1)*adjust+(.012*flats))
      attack=mass(c,(raises>=3?.011:raises===2?.025:late?.105:.058)*
        initiative*(kind==='squeeze'&&flats?2.3:1)*adjust)
      if(kind==='trap'&&raises>1) attack=mass(c,.06)
      if(kind==='maniac') attack=Math.max(attack,.22)
    }
    if(raise && u<attack) {
      if(short||raises>=3&&depth<45) return to(max)
      if(kind==='odd') return to(u<.33?min:bet+1.45*(pot+call))
      return to(raises?bet*(pos>=7?3.6:2.75)+flats*bet:
        q.bb*((kind==='maniac'?5:kind==='lag'?2.25:3)+flats))
    }
    return !call||u<Math.max(play,attack)?check:'f'
  }
  const {made,draw}=postStrength(view,evaluate)
  const strength=limit(made+(draw?.21:0)-Math.min(.17,(live-2)*.032))
  const weak=made<.3
  const risk=limit(price*1.55+.25*call/Math.max(1,seats[actor].stack))
  let aggressive=limit(initiative*(made>.85?.8:made>.59?.45:.09)*(call?.45:1))
  if(weak) aggressive=(bluff+(draw&&kind!=='guide'?.19:0))*(call?.52:1)/(1+.2*(live-2))
  if(kind==='trap'&&board.length<5&&made>.78) aggressive*=.13
  if(raise&&u<aggressive) {
    const frac=kind==='odd'?([.17,.83,1.68][(board.length+actor)%3]):size
    return to(bet+frac*(pot+call))
  }
  const defend=kind==='fit'&&weak&&!draw?.05:limit(sticky*(strength+.45-risk))
  return !call || u<aggressive+(1-aggressive)*defend?check:'f'
}

// Synthetic IDs below are in clockwise order, starting immediately left of
// candidate ID 2. Rotation changes physical cards, not these neighbours.
export const others=[3,4,5,6,7,8,0,1]
const mixed=['gtopen','cfr_wide','guide_draw','cfr_narrow','guide','gtopen_draw','lag','station']
const replace=(a,i,s)=>a.map((x,j)=>i===j?s:x)
export const tables={
  A:Array(8).fill('blueprint'),
  B:mixed,
  P:mixed.map(x=>x.replace('gtopen','gtopen_project')),
  I:replace(mixed,7,'clone'),Fbase:replace(mixed,7,'nit'),
  Fadapt:replace(mixed,7,'adaptive'),
  J:['equity_tight','equity_loose','cfr_wide','guide_draw','equity_tight','cfr_narrow','equity_loose','guide'],
  Efull:['odd','short','squeeze','cfr_wide','odd','short','squeeze','cfr_narrow'],
  C:[...mixed.slice(0,6),'cfr_wide','cfr_wide'],
  C1:replace(mixed,6,'cfr_wide'),C2:replace(mixed,7,'cfr_wide'),
  D:[...mixed].reverse(),
  E:['odd','short','squeeze','cfr_wide','odd','short','squeeze','cfr_narrow'],
  F:replace(mixed,7,'switch'), G:replace(mixed,7,'llm'),
  H:['trap','pressure','cfr_wide','gtopen_draw','pressure','cfr_narrow','trap','guide_draw'],
  R:['tag','guide_draw','fit','nit','maniac','squeeze','passive','station'],
  T:['lag','pressure','trap','odd','short','tag','nit','passive']
}
export function layout(line,block,mirror=false) {
  const order=mirror?[...line].reverse():line
  const a=order.map((_,i)=>order[(i+block)%8])
  return mirror?a.reverse():a
}
