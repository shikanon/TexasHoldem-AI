// Use the same fourteen completed synthetic hands, positions, legal menus,
// stacks and random stream as the static and one-pass displays.
import {readFileSync} from 'node:fs'
import {join,resolve} from 'node:path'
import {execFileSync} from 'node:child_process'
import {pathToFileURL} from 'node:url'
import {root,read,hashFile,freeze,check,sha,sum} from '../wpk9/config.mjs'
import {rules} from '../wpk9_v2/engine.mjs'
import {Worker} from '../wepoker9_worker.mjs'
import {engineFusion,anchors,policies} from './controller.mjs'
import {currentMode,player} from './runtime.mjs'
import {selectedResponse,dir} from './pilot.mjs'
const v=join(dir,'..')
const history=join(v,'examples/session.jsonl')
const priors=join(v,'evidence/grids.json')
const path=join(dir,'grid.json')
const config=mode=>({mode,history:hashFile(history),static:hashFile(priors),
  fixed:hashFile(join(v,'combined/ranges.json')),source:hashFile(import.meta.filename),
  states:hashFile(join(root,'tools/wpk9_v2/probe.py'))})
const examples=()=>JSON.parse(execFileSync('python3',['-B','-c',
  'from probe import request,combos,SPOTS;import json;print(json.dumps([list(combos()),{k:request(k,0) for k in SPOTS}]))'],
  {encoding:'utf8',cwd:join(root,'tools/wpk9_v2')}))
function summarize(hands,details,cards){
  let call=0,raise=0,weight=0,limited=0,moved=0
  for(const [key,,n] of cards){
    const p=hands[key],f=details[key],mass=n/1326
    call+=mass*(p.c??0)
    raise+=mass*sum(Object.keys(p).filter(a=>a.startsWith('r')).map(a=>p[a]))
    weight+=mass*f.weight
    limited+=mass*Number(f.protected)
    moved+=mass*f.tv
  }
  return {call,raise,weight,limited,moved}
}
async function run(mode){
  const historyRows=readFileSync(history,'utf8').trim().split('\n').map(JSON.parse).slice(1,-1)
  const [cards,states]=examples()
  const reader=new Worker({binary:join(root,'build/wpk2_public')})
  const solver=engineFusion(),people=Array.from({length:9},(_,i)=>player(i,mode,solver))
  const panel={}
  try{
    for(const [index,{hand,...q}] of historyRows.entries()){
      check(q.op==='complete'&&hand===index+1,'different public line')
      const entry={...await reader.request(q),sequence:hand}
      for(const a of people)a.observe(entry)
    }
    for(const [name,q] of Object.entries(states)){
      const hands={},details={}
      for(const [key,hole] of cards){
        const r=await people[q.seat].analyze({...rules[0],...q,hole})
        check(!r.limited&&r.fusion.observed===14,'incomplete grid')
        const {reference,response,weight,tv,confidence,protected:capped}=r.fusion
        hands[key]=Object.fromEntries(r.actions.map((move,k)=>[move,r.prob[k]]))
        details[key]={route:r.route,weight,tv,confidence,protected:capped,reference,response}
      }
      panel[name]={hands,details,...summarize(hands,details,cards)}
    }
  }finally{reader.close();solver.close();people.forEach(p=>p.close())}
  return {format:'wpk2-protected-grid-1',source:config(mode),prior:historyRows.length,panel}
}
export function verifyGrid(r=read(path),mode=selectedResponse()){
  const [cards,states]=examples()
  const prior=read(priors)[0].data
  check(r.format==='wpk2-protected-grid-1'&&r.prior===14&&sha(r.source)===sha(config(mode))&&
    cards.length===169&&Object.keys(states).length===14,'changed scenario data')
  let tested=0
  const routes={}
  for(const name of Object.keys(states)){
    const {hands,details,...rest}=r.panel[name]
    check(sha(rest)===sha(summarize(hands,details,cards)),'changed aggregate')
    for(const [key] of cards){
      const base=prior[name].hands[key],mix=hands[key],f=details[key]
      const r=Object.values(mix),b=Object.values(base)
      check(sha(Object.keys(base))===sha(Object.keys(mix))&&sha(b)===sha(f.reference)&&
        r.every(x=>x>=0&&x<=1)&&Math.abs(sum(r)-1)<1e-6&&f.confidence>=0&&f.confidence<=1&&
        f.weight>=0&&f.weight<=(1-anchors[policies.indexOf(mode)])*f.confidence+1e-6&&
        f.tv<=f.weight+1e-6&&Math.abs(f.tv-.5*sum(r.map((x,i)=>Math.abs(x-b[i]))))<1e-6&&
        r.every((x,i)=>Math.abs(x-(1-f.weight)*b[i]-f.weight*f.response[i])<1e-6),
        'incorrect guarded probabilities in '+name+' '+key)
      routes[f.route]=(routes[f.route]??0)+1
      ++tested
    }
  }
  check(tested===2366&&routes.heads>0&&routes.multi>0&&!!routes.table===(mode!=='search'),'missing routes')
  console.log('PASS protected range display',tested,mode,routes)
  return r.panel
}
if(process.argv[1]&&pathToFileURL(resolve(process.argv[1])).href===import.meta.url){
  const [op,out]=process.argv.slice(2)
  if(op==='verify')verifyGrid()
  else if(op==='run'||op==='smoke'&&out){
    const mode=op==='smoke'?'balanced':selectedResponse()
    if(op==='run')check(mode===currentMode(),'wrong policy')
    const x=await run(mode)
    verifyGrid(x,mode)
    freeze(out?resolve(out):path,x)
  }else throw Error('grid.mjs run [OUT] | verify | smoke OUT')
}
