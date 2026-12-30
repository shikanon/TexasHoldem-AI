// One post-hoc example to show what changes when fewer past hands are
// available. The example never enters any return estimate or promotion.
import {join} from 'node:path'
import {writeFileSync,readFileSync} from 'node:fs'
import {root,read,check,sha} from '../wpk9/config.mjs'
import {Worker} from '../wepoker9_worker.mjs'
import {Session} from './cli.mjs'
import {countEvents} from './controller.mjs'
import {NinePlayer} from '../wpk9_v2/engine.mjs'
import {windows} from './windows.mjs'
const version=join(root,'versions/wpk9-v2')
const source=join(version,'examples/session.jsonl')
const here=join(version,'session')

async function example(){
  const data=readFileSync(source,'utf8').trim().split('\n').map(JSON.parse)
  const start=data.shift(), q=data.pop(),{hand,...decision}=q
  const reader=new Worker({binary:join(root,'build/wpk2_public')})
  const base=new NinePlayer(0)
  try{
    const {pot,actions:menu,prob:before,action}=await base.analyze(decision)
    const playing=Array.from({length:9},(_,i)=>i).filter(i=>i!==start.seat&&
      !q.actions.some(([j,a])=>i===j&&a==='f'))
    check(playing.length===1,'expected two active seats')
    const rival=playing[0],past=[]
    for(const {hand,...item} of data){
      const summary=await reader.request(item)
      past.push({hand,counts:countEvents(summary)[rival],
        moves:summary.actions.filter(x=>x.seat===rival).map(({action,street})=>[street,action])})
    }
    const states=[]
    for(let n=0;n<=data.length;n++){
      const model=new Session(start.seat)
      try{
        for(const [i,s] of data.slice(data.length-n).entries())await model.accept({...s,hand:i+1})
        const r=await model.accept({...q,hand:n+1})
        check(!r.fallback&&!r.limited&&sha(r.actions)===sha(menu)&&r.baseAction===action&&
          sha(r.baseProb)===sha(before),'example replay mismatch')
        if(n<10)check(!r.adapted,'premature adjustment')
        states.push({n,prob:r.prob,move:r.action,adapted:r.adapted})
      }finally{model.close()}
    }
    check(states.at(-1).adapted&&states.at(-1).move!==action,'choose a changed example')
    return {pot,menu,before,action,rival,past,states,seat:start.seat,hole:q.hole,board:q.board,
            hand,button:q.button,stack:q.stack[start.seat],seed:q.seed,actions:q.actions}
  }finally{reader.close();base.close()}
}
function scores(){
  const s=read(join(here,'session.json'))
  const c=read(join(here,'controls.json'))
  const u=read(join(here,'session.runouts.json'))
  check(s.records===u.records&&s.replayed===1728000&&c.verified===c.replayed&&c.replayed===864000,
        'expected both studies')
  const panels=s.panels.map((p,i)=>{
    const {plain:x,champion:y}=p.arms
    const z=u.panels[i]
    check(p.label===z.label,'missing conditional comparison')
    return {k:p.label,base:x.bb100,net:y.bb100,delta:y.delta,ordinary:y.delta95,
      profit:y.profit100,tail:Math.max(y.tailChange.upper,y.bootstrap.upper),time:y.latencyMs,
      sample:y.hands,decisions:y.search.decisions,failed:y.search.fallbacks,limited:y.search.limited,
      applied:y.profiles.history.adjusted,changed:y.profiles.history.changed,
      runouts:z.arms.champion.delta95}
  })
  const controls=c.panels.map(({label,pairs})=>({label,pairs}))
  const timeline=Object.fromEntries(['session','plain','heads','sessions'].map(k=>[k,windows(k)]))
  const checks=Object.entries(s.decision.checks).filter(([,v])=>v!==true)
  return {panels,controls,timeline,checks,decision:s.decision.result,blocks:s.config.blocks,
    replayed:s.replayed,records:s.records,controlBlocks:c.config.blocks,controlHands:c.replayed}
}
const [file,mode]=process.argv.slice(2)
check(file&&(!mode||mode==='--demo'),'report.mjs NEW_HTML [--demo]')
const data=await example()
if(!mode)data.scores=scores()
const template=readFileSync(join(import.meta.dirname,'session.html'),'utf8')
writeFileSync(file,template.replace('__SESSION_EXAMPLE__',()=>JSON.stringify(data)
  .replaceAll('<','\\u003c').replaceAll('>','\\u003e').replaceAll('&','\\u0026')),{flag:'wx'})
console.log('PASS',data.states.map(q=>q.move).join(' '),file)
