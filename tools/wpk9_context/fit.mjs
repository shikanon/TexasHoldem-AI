// Only PokerStars, 2009-07-01 to 2009-07-09. No simulation sessions,
// player IDs, private cards, board values or returns enter this fit.
import {spawnSync} from 'node:child_process'
import {join} from 'node:path'
import {root,read,check,freeze,sha} from '../wpk9/config.mjs'
import {keys,pooled} from './predict.mjs'
const [op='verify',cache='.local/wpk2/phh']=process.argv.slice(2)
check(op==='verify'||op==='write','fit.mjs write|verify [cache]')
const python=String.raw`
import sys,json,subprocess
from pathlib import Path
sys.path.insert(0,"tools/wpk9_phh")
from extract import CATALOG,members,project,require
catalog=json.loads(CATALOG.read_bytes())
for key in ("ps2","ps4"):
    rows=[]
    for blob in members(catalog,Path(sys.argv[1]),key,False):
        for hand in blob.split(b"\n["):
            try:
                day,line=project(hand,key)
            except (KeyError,ValueError):
                continue
            if day<=9:
                rows.append((day,line.split(" ",1)[1]))
    stream="".join("0 0 0 "+s for day,s in rows)
    out=subprocess.run(["build/wpk2_public_study"], input=stream,text=True,
        stdout=subprocess.PIPE,check=True).stdout.splitlines()
    require(len(out)==len(rows),"incomplete validation")
    for (day,line),result in zip(rows,out):
        if result!="BAD":
            print(key,day,line,end="")
`
const child=spawnSync('python3',['-B','-c',python,cache],{cwd:root,encoding:'utf8',maxBuffer:64*1024*1024})
check(child.status===0,child.stderr||child.error?.message||'public replay failed')

// C++ has checked every action above. Reconstruct the price and options
// just before each action and cross-check *all* coarse counts with the
// independently generated C++ PHH pool for the same two development lots.
const groups=read(join(root,'versions/wpk9-v2/phh/counts.json')).groups
const coarse={ps2:{},ps4:{}},rows={},dev={},validation=[]
const stages=[0,0,0,0],lot={ps2:0,ps4:0}
let hands=0,first=0
for(const raw of child.stdout.trim().split('\n')){
  const [key,d,...digits]=raw.split(' '),day=+d
  check((key==='ps2'||key==='ps4')&&day>=1&&day<=9,'forbidden sample')
  const [sb,bb,...all]=digits.map(Number)
  const stack=all.slice(0,9),bets=[sb,bb,0,0,0,0,0,0,0],reopen=Array(9).fill(0)
  stack[0]-=sb;stack[1]-=bb
  let live=9,folded=0,target=bb,inc=bb,pot=sb+bb,street=0,seen=0,raises=0,calls=0
  for(let j=9;j<all.length;j+=2){
    const seat=all[j],amount=all[j+1]
    if(seat===-1){
      street++;seen=raises=calls=target=0;inc=bb;bets.fill(0);reopen.fill(0)
      continue
    }
    const call=Math.min(stack[seat],target-bets[seat])
    const can_raise=bets[seat]+stack[seat]>target&&target>=reopen[seat]&&
      stack.some((chips,i)=>i!==seat&&!(folded&(1<<i))&&chips+bets[i]>target)
    const acted=!!(seen&(1<<seat)),y=amount<0?0:amount>0?2:call?1:0
    const path=keys({seat,button:8,street,raises,calls,acted,call,pot,can_raise,live})
    for(const k of path){
      ;(rows[k]??=[0,0,0])[y]++
      if(day<=7)(dev[k]??=[0,0,0])[y]++
    }
    if(day>7)validation.push([path,y])
    stages[street]++
    if(!street&&!acted)first++
    const price=!call?0:8*call<=pot?1:3*call<=pot?2:3
    const code=[path[0],street,price,live<=2?0:live<=4?1:2,(seat+1)%9].join('/')
    const count=coarse[key][code]??=[0,0,0]
    count[amount<0?0:amount>0?2:1]++
    seen|=1<<seat
    if(amount<0){live--;folded|=1<<seat;continue}
    const paid=amount>0?amount-bets[seat]:call
    if(amount>0){raises++;inc=Math.max(inc,amount-target);target=amount}
    else if(call)calls++
    reopen[seat]=target+inc
    bets[seat]+=paid;stack[seat]-=paid;pot+=paid
  }
  hands++
  lot[key]++
}
for(const key of Object.keys(lot)){
  const g=groups[key+'_early']
  check(g.hands===lot[key]&&Object.keys(g.counts).length===Object.keys(coarse[key]).length,'wrong lot')
  for(const [code,v] of Object.entries(g.counts))
    check(v.slice(0,3).every((x,i)=>x===coarse[key][code]?.[i]),'public feature mismatch '+code)
}
check(hands===32552&&first===290154,'wrong training set')
const candidates=[8,32,128].map(strength=>{
  let sum=0
  for(const [path,y] of validation)sum-=Math.log(pooled(path,dev,strength)[y])
  return {strength,loss:+(sum/validation.length).toFixed(10)}
})
const strength=candidates.reduce((a,b)=>a.loss<b.loss?a:b).strength
const artifact={
  format:'wpk9-public-context-v1',source:'Juho Kim, HandHQ, doi:10.5281/zenodo.24632964, CC BY 4.0',
  training:'PS 200NL + 400NL, first 400 files each. July 1-7, 2009 development, 8-9 validation, 1-9 final fit.',
  hands,first,stages,validation:validation.length,candidates,strength,rows
}
const file=join(import.meta.dirname,'fit.json')
if(op==='write')freeze(file,artifact)
else check(sha(artifact)===sha(read(file)),'model mismatch')
console.log({hands,first,stages,candidates,strength,validation:validation.length,rows:Object.keys(rows).length,hash:sha(artifact)})
