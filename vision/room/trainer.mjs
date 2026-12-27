// Server-only binding. Trainer's TypeScript Room uses constructor parameter
// properties. Node 24's default type stripping cannot load these, so transform
// this one local module in memory during import. Never rewrite its checkout.
import { readFileSync } from 'node:fs'
import { registerHooks, stripTypeScriptTypes } from 'node:module'
import { isAbsolute, resolve } from 'node:path'
import { pathToFileURL } from 'node:url'
import { createHash } from 'node:crypto'

export function check(value, reason) {
  if (!value) throw Error('vision room: '+reason)
}
export const seats=Object.freeze(Array.from({length:9},(_,i)=>i))
export const sum=a=>a.reduce((s,x)=>s+x,0)
export const seatOf=(room,id)=>room.members[id].seat
export const bySeat=room=>room.game.seats.toSorted((a,b)=>seatOf(room,a.player)-seatOf(room,b.player))
export const button=room=>seatOf(room,room.game.seats[8].player)

// Freeze the server side of a paired block. Same deal alone does not mean
// same game: a different lineup, script, initial stack or fee invalidates it.
export function scenario(dir,settings,binary) {
  const h=createHash('sha256')
  h.update(JSON.stringify(['vision-room-v1',process.version,settings]))
  for (const path of ['server/friends/room.ts','server/friends/hand.ts','src/friends/model.ts',
    'src/poker.ts','src/play/engine.ts','src/play/rules.ts','src/play/decision.ts']) {
    h.update(readFileSync(resolve(dir,path)))
  }
  for (const path of ['index.mjs','trainer.mjs','ledger.mjs','../../tools/wepoker9_worker.mjs',
    '../../tools/wepoker9_population.mjs','../../tools/wepoker9_insurance.mjs']) {
    h.update(readFileSync(new URL(path,import.meta.url)))
  }
  if (binary) h.update(readFileSync(binary))
  return h.digest('hex')
}

const loaded=new Map()
export function loadTrainer(trainerDir) {
  check(typeof trainerDir==='string' && isAbsolute(trainerDir),'expected absolute trainerDir')
  const root=pathToFileURL(resolve(trainerDir)+'/')
  if (!loaded.has(root.href)) loaded.set(root.href,importTrainer(root))
  return loaded.get(root.href)
}
async function importTrainer(root) {
  const source=new URL('server/friends/room.ts',root)
  const hook=registerHooks({
    load(url,context,next) {
      if (url!==source.href) return next(url,context)
      return {format:'module',shortCircuit:true,source:stripTypeScriptTypes(
        readFileSync(source,'utf8'),{mode:'transform',sourceUrl:url})}
    }
  })
  let Room
  try {({Room}=await import(source))} finally {hook.deregister()}
  const {defaults}=await import(new URL('src/friends/model.ts',root))
  const {localDecision}=await import(new URL('src/play/rules.ts',root))
  const {decisionView}=await import(new URL('src/play/decision.ts',root))
  const {boardSize,legal}=await import(new URL('src/play/engine.ts',root))
  const {deck}=await import(new URL('src/poker.ts',root))
  return {Room,defaults,localDecision,decisionView,boardSize,legal,deck}
}

// Separate random domains for decks and the nth action of one seat on one
// street. Hero policy changes cannot shift future decks or other seats' draws.
export function words(...key) {
  const prefix=JSON.stringify(['vision-room-v1',...key])
  let i=32,counter=0,bytes
  return ()=>{
    if (i===32) {
      bytes=createHash('sha256').update(prefix).update(String(counter++)).digest()
      i=0
    }
    const x=bytes.readUInt32LE(i)
    i+=4
    return x
  }
}

// All cards are replaced before any observer receives a view. A physical
// seat always gets the same pair regardless of who is in the chair.
export function deal(room,deck,seed,fixture={}) {
  const cards=deck()
  const next=words('deck',seed,room.hands)
  for (let n=cards.length;n>1;n--) {
    const bound=2**32 - 2**32%n
    let x
    do { x=next() } while (x>=bound)
    const j=x%n
    ;[cards[n-1],cards[j]]=[cards[j],cards[n-1]]
  }
  // Optional synthetic fixtures pin selected hole pairs or a board. Keep
  // all unpinned cards uniformly sampled without replacement.
  const pinned=[]
  function pin(text,size,offset) {
    check(typeof text==='string' && text.length===size*2,'bad fixture length')
    for (let j=0;j<size;j++) pinned.push([offset+j,text.slice(2*j,2*j+2)])
  }
  const holes=fixture.holes??{}
  check(holes && typeof holes==='object','bad fixture holes')
  for (const [seat,hole] of Object.entries(holes)) {
    check(/^[0-8]$/.test(seat),'invalid physical seat')
    if (hole!==null) pin(hole,2,+seat*2)
  }
  if (fixture.board!==undefined) pin(fixture.board,5,18)
  const reserved=new Set(pinned.map(p=>p[1]))
  check(reserved.size===pinned.length && pinned.every(p=>cards.includes(p[1])),'duplicate or invalid card')
  const available=cards.filter(c=>!reserved.has(c))
  const full=Array(52)
  for (const [i,v] of pinned) full[i]=v
  let pos=0
  for (let i=0;i<52;i++) full[i]??=available[pos++]
  for (const [seat,s] of bySeat(room).entries()) s.hole=full.slice(2*seat,2*seat+2)
  room.game.board=full.slice(18,23)
  room.reserve=full.slice(23,28)
  return createHash('sha256').update(full.join('')).digest('hex')
}

export function baseRequest(room,hand,mode) {
  const {ante}=room.cfg
  return {profile:ante===3?'wpk9-each-1sb':'wpk9-each-1bb',sb:3,bb:6,button:button(room),
    mode,rounding:'floor',allocation:'proportional',stack:hand.opening,actions:hand.actions}
}
