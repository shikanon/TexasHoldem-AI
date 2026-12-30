// Independent public snapshots for preflop analysis. Counters are created
// anew for every seat. Never update them from a hypothetical decision.
import {join,resolve} from 'node:path'
import {execFileSync} from 'node:child_process'
import {readFileSync} from 'node:fs'
import {root,freeze,read,check,hashFile,sum,sha} from '../wpk9/config.mjs'
import {Worker} from '../wepoker9_worker.mjs'
import {engine,seatAgent,assets,selected} from './controller.mjs'

const v=join(root,'versions/wpk9-v2')
const output=join(v,'combined/ranges.json')
const example=join(v,'examples/session.jsonl')
const basic=join(v,'evidence/grids.json')
function inputs(mode){
  return {mode,model:assets(mode),example:hashFile(example),static:hashFile(basic),
    definition:hashFile(join(root,'tools/wpk9_v2/probe.py'))}
}
const spots=()=>JSON.parse(execFileSync('python3',['-B','-c',
  'from probe import request,combos,SPOTS;import json;print(json.dumps([list(combos()),{k:request(k,0) for k in SPOTS}]))'],
  {encoding:'utf8',cwd:join(root,'tools/wpk9_v2')}))
function metrics(hands,combos){
  let call=0,raise=0,total=0
  check(Object.keys(hands).length===169,'incomplete hand grid')
  for(const [label,hole,mass] of combos){
    const actions=hands[label]
    check(Object.values(actions).every(x=>Number.isFinite(x)&&x>=0&&x<=1)&&
      Math.abs(sum(Object.values(actions))-1)<1e-6,'invalid preflop distribution')
    call+=(actions.c??0)*mass/1326
    for(const [token,p] of Object.entries(actions))if(token.startsWith('r')){
      raise+=p*mass/1326
      total+=Number(token.slice(1))*p*mass/1326
    }
  }
  return {call,raise,avg_to:total/Math.max(raise,1e-9)}
}
async function observe(){
  const events=readFileSync(example,'utf8').trim().split('\n').map(JSON.parse).slice(1,-1)
  const reader=new Worker({binary:join(root,'build/wpk2_public'),
    env:Object.fromEntries(Object.keys(process.env).map(k=>[k,undefined]))})
  const known=[]
  try{
    for(const {hand,...q} of events){
      check(q.op==='complete'&&hand===known.length+1,'invalid example history')
      known.push({...await reader.request(q),sequence:hand})
    }
  }finally{reader.close()}
  return known
}
async function generate(mode){
  const [combos,states]=spots()
  const history=await observe()
  const record={format:'wpk2-observed-ranges-1',source:inputs(mode),prior:history.length,grids:{}}
  for(const [name,which] of [['heads','heads'],['observed',mode]]){
    const net=engine(which),agents=Array.from({length:9},(_,i)=>seatAgent(i,net))
    try{
      for(const a of agents)for(const h of history)a.observe(h)
      const panel=record.grids[name]={}
      for(const [key,q] of Object.entries(states)){
        const hands={},paths={}
        for(const [label,hole] of combos){
          const r=await agents[q.seat].analyze({...q,hole})
          check(!r.limited,'incomplete decision')
          hands[label]=Object.fromEntries(r.actions.map((a,i)=>[a,r.prob[i]]))
          paths[r.route]=(paths[r.route]??0)+1
        }
        panel[key]={...metrics(hands,combos),paths,hands}
      }
    }finally{for(const a of agents)a.close();net.close()}
  }
  return record
}
function verify(r,mode){
  const [combos,states]=spots()
  const fixed=read(basic)[0].data
  check(r.prior===14&&r.format==='wpk2-observed-ranges-1'&&sha(r.source)===sha(inputs(mode)),
    'different observation fixture')
  let count=0
  const total={}
  for(const name of ['heads','observed'])for(const [spot,q] of Object.entries(states)){
    const {paths,hands,...stats}=r.grids[name][spot]
    check(sha(metrics(hands,combos))===sha(stats)&&sum(Object.values(paths))===169,
      'observed grid totals changed')
    const live=9-q.actions.filter(([,x])=>x==='f').length
    for(const k of ['heads','multi','table'])total[k]=(total[k]??0)+(paths[k]??0)
    for(const [key] of combos){
      const old=fixed[spot].hands[key]
      check(sha(Object.keys(old))===sha(Object.keys(hands[key])),'changed action menu')
      if(name==='heads'&&live!==2)check(sha(old)===sha(hands[key]),'unexpected multiway intervention')
      if(name==='observed'&&live===2)check(sha(r.grids.heads[spot].hands[key])===sha(hands[key]),
        'changed single-opponent decision')
      ++count
    }
  }
  check(count===2*14*169&&total.multi>0&&total.heads>0&&!!total.table===(mode==='full'),
    'missing profile coverage')
  console.log('PASS observation grids',count,total)
}
const [op,dir]=process.argv.slice(2)
if(op==='verify')verify(read(output),selected())
else if(op==='run'||op==='smoke'&&dir){
  const mode=op==='smoke'?'full':selected()
  const r=await generate(mode)
  verify(r,mode)
  freeze(dir?resolve(dir):output,r)
}else throw Error('expected run [file], smoke file, or verify')
