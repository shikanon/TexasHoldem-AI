// Public, after-the-fact replay of an entire pre-selected 100-hand interval.
// The dealer reconstructs the test deck, then passes exactly the hero view
// (never another seat's hand, never a later board) to the decision worker.
import {createHash} from 'node:crypto'
import {execFileSync} from 'node:child_process'
import {join,resolve} from 'node:path'
import {readFileSync,writeFileSync} from 'node:fs'
import {root,check,read,freeze,sha,sum,hashFile} from '../wpk9/config.mjs'
import {blocks} from '../wpk9/run.mjs'
import {adjust} from '../wpk9/play.mjs'
import {positionOf} from '../wepoker9_stats.mjs'
import {Worker} from '../wepoker9_worker.mjs'
import {loadRoom,NinePlayer,rules} from './engine.mjs'
import {pack} from './runouts.mjs'
import {verify} from './checks.mjs'

const index=Array.from({length:9},(_,i)=>i)
function seed(c,block,seq,seat,street,n){
  const stream=JSON.stringify(['wpk9.v1',c.phase,block])
  const address=JSON.stringify([stream,c.seed,'search',seq,seat,street,n])
  return createHash('sha256').update(address).update('0').digest().readUInt32LE(0)&0x7fffffff
}
const rounded=x=>Number(x.toFixed(6))
async function hand(c,room,block,seq,hero,deck,entry,dealer,player,trace){
  const {request:q,adjustments,turns}=entry
  const r=await dealer.request(q)
  const hole=deck.slice(4*hero,4*hero+4)
  check(r.fee===entry.fee&&sha(r.net)===sha(entry.net)&&deck.slice(36).startsWith(q.board)&&
    q.show.every((v,k)=>v===null||v===deck.slice(4*k,4*k+4)),'mismatched deal')
  const ante=room<3?3:6
  const paid=index.map(i=>ante+(i===(q.button+1)%9?3:i===(q.button+2)%9?6:0))
  const frames=[]
  const ord=[0,0,0,0]
  let at=0
  for(const [j,event] of r.actions.entries()){
    const {action,bet,call,pot,seat,street}=event
    const price=action[0]==='r'?Number(action.slice(1))-bet:action==='c'?call:0
    check(pot===sum(paid)&&paid[seat]+price<=q.stack[seat],'unexpected pot')
    const frame={seat,action,street,pot,call,price}
    if(seat===hero){
      const actual=turns[at++]
      check(actual.action===action,'hero action missing')
      if(trace){
        const s=seed(c,block,seq,hero,street,ord[street]++)
        const response=await player.analyze({...rules[room],op:'decide',seat:hero,button:q.button,
          stack:q.stack,actions:q.actions.slice(0,j),board:q.board.slice(0,street?2*(street+2):0),
          hole,seed:s,budget_ms:c.budget_ms,iterations:c.iterations})
        check(!actual.fallback&&!response.limited&&response.call===call&&response.pot===pot&&
          actual.method===response.method&&adjust(response,undefined,s/2**31)===action,
          'recomputed action differs at hand '+seq+' decision '+at)
        frame.policy={moves:response.actions,prob:response.prob.map(rounded),
          scores:response.score_chips.map(rounded),raw:response.ev_chips.map(rounded),
          search:response.experiment.trigger,trials:response.iterations,changed:response.experiment.changed,
          weight:response.search?.weight??0,exact:response.search?.enumeration??false,
          sim:response.search?.payoff_chips?.map(rounded)}
      }
    }
    paid[seat]+=price
    frames.push(frame)
  }
  check(at===turns.length&&index.every(i=>paid[i]===r.paid[i]+r.returned[i]&&
    q.stack[i]+r.net[i]===r.next_stack[i]),'end balance mismatch')
  return {stack:q.stack,topup:adjustments[hero],frames,pot:r.pot,fee:r.fee,
    board:q.board,show:q.show,net:r.net,returned:r.returned,pots:r.pots.map(
      t=>({winners:t.winners,gross:t.gross,fee:t.fee})),live:r.live}
}

export async function extract(path,report){
  const plan=read(join(path,'plan.json')),c=plan.config
  const [room]=c.room_ids
  const v=loadRoom(room)
  check(report.plan===sha(plan)&&c.history==='ledger'&&c.room_ids.length===1&&c.hands===100&&
    c.arms.champion.kind==='blueprint'&&c.balance==='carry'&&c.arms.champion.weights&&
    hashFile(join(root,c.arms.champion.weights))===v.spec.sha256&&
    plan.inputs.sources[c.arms.champion.weights]===v.spec.sha256,'unmatched trial')
  const commits=[]
  let first
  for(const b of blocks(path,plan)){
    commits.push(sha(b))
    first??=b
  }
  check(sha(commits)===report.records&&first.index===0,'records differ')
  const dealer=new Worker()
  const player=new NinePlayer(room)
  const panels=[]
  const deals=Array.from({length:c.hands},(_,i)=>pack(c,0,i))
  const digest=createHash('sha256').update(deals.join('')).digest('hex')
  let decisions=0
  try{
    for(const p of first.panels){
      const left=p.results[c.baseline][0],right=p.results.champion[0]
      check(left.rot===0&&right.rot===0&&left.cards===digest&&right.cards===digest,'missing first rotation')
      const hands=[]
      const hero=2
      for(const [i,deck] of deals.entries()){
        const prior=left.ledger[i],next=right.ledger[i],button=next.request.button
        check(button===prior.request.button,'button mismatch')
        const before=await hand(c,room,0,i+1,hero,deck,prior,dealer,player,false)
        const after=await hand(c,room,0,i+1,hero,deck,next,dealer,player,true)
        decisions+=after.frames.filter(t=>t.policy).length
        hands.push({seq:i+1,button,hole:deck.slice(hero*4,hero*4+4),
          positions:index.map(i=>positionOf(i,button)),before,after})
      }
      check(sum(hands.map(h=>h.before.net[hero]))===left.chips&&
        sum(hands.map(h=>h.after.net[hero]))===right.chips,'session totals differ')
      panels.push({label:p.label,seats:index.map(i=>i===hero?'hero':p.roster.byId[i]),hands})
    }
  }finally{
    player.close()
    dealer.close()
  }
  return {room,hero:2,model:v.spec.file,baseline:c.baseline,phase:c.phase,panels,decisions,
    plan:report.plan,records:report.records,replayed:report.replayed}
}
function demo(dir,room){
  const spec=loadRoom(room).spec
  const c={phase:'pilot',engine:'build/wpk9_search',seed:54132012+room,room_ids:[room],
    blocks:1,hands:100,rotations:1,primary:'B',lineups:['B','R','E'],history:'ledger',
    baseline:'current',arms:{current:{kind:'blueprint'},champion:{kind:'blueprint',
      binary:'build/'+spec.engine,weights:'versions/wpk9-v2/models/'+spec.file}}}
  freeze(join(dir,'demo.json'),c)
  const lab=(...args)=>execFileSync(process.execPath,['tools/wpk9.mjs',...args],{cwd:root,stdio:'inherit'})
  lab('run',dir,join(dir,'demo.json'))
  lab('verify',dir,'--ledger','--inputs')
  return read(join(dir,'results.json'))
}
const [op,base,file,id]=process.argv.slice(2)
check(['sample','study'].includes(op)&&base&&file,'replay.mjs sample NEW_DIR NEW.html [ROOM] or study FINAL_DIR NEW.html [ID]')
const dir=resolve(base)
const result=op==='sample'?demo(dir,Number(id??0)):verify(dir,{only:id??'main',full:false})[0]
const data=await extract(op==='sample'?dir:join(dir,result.key),result)
const template=readFileSync(join(import.meta.dirname,'hands.html'),'utf8')
const encoded=JSON.stringify(data).replaceAll('<','\\u003c').replaceAll('>','\\u003e').replaceAll('&','\\u0026')
writeFileSync(file,template.replace('__HANDS__',()=>encoded),{flag:'wx'})
console.log('PASS',data.panels.length*100,'paired hands,',data.decisions,'v2 decisions reproduced',result.records)

