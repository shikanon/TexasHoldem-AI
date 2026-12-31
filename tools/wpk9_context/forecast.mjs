// Side-by-side shadow scoring on *active's* receipts. A rigged switch time
// may only be used to group the errors after forecasts have been committed.
import {join} from 'node:path'
import {root,read,check,freeze,hashFile,name,sha,sum} from '../wpk9/config.mjs'
import {blocks} from '../wpk9/run.mjs'
import {Worker} from '../wepoker9_worker.mjs'
import {auditReceipt} from '../wpk9/play.mjs'
import {others} from '../wpk9/opponents.mjs'
import {blockMean,critical} from '../wepoker9_rating.mjs'
import {ContextModel} from './predict.mjs'
import {by,prepare} from './protocol.mjs'

const labels=['first','post','multi']
const bins=['all','stable','before','first20','next30','next100','long','return50']
function window(role,hand){
  if(typeof role==='string')return 'stable'
  if(hand<role.first)return hand>=role.first-50?'before':null
  if(hand>role.last)return hand<=role.last+50?'return50':null
  const offset=hand-role.first
  return offset<20?'first20':offset<50?'next30':offset<150?'next100':'long'
}
const row=()=>({n:0,shared:0,personal:0,sharedRaise:0,personalRaise:0,trust:0})
const fresh=()=>by(bins,()=>by(labels,row))
function add(to,f){
  to.n++
  to.trust+=f.trust
  for(const k of ['shared','personal']){
    to[k]-=Math.log(Math.max(1e-12,f[k][f.y]))
    to[k+'Raise']+=(f[k][2]-Number(f.y===2))**2
  }
}
function compare(rows){
  const totals=by(Object.keys(row()),k=>sum(rows.map(r=>r[k])))
  check(totals.n>0,'empty scoring slice')
  for(const k of Object.keys(totals))if(k!=='n')totals[k]/=totals.n
  const diff=rows.filter(r=>r.n).map(r=>(r.personal-r.shared)/r.n)
  return {...totals,nonemptyBlocks:diff.length,
    equalBlockLossDelta:blockMean(diff,diff.length>1?critical(diff.length-1,.025):null)}
}
async function replay(plan,dir){
  const reader=new Worker({binary:join(root,'build/wepoker9'),timeoutMs:2500})
  const data=[],digests=[]
  try{
    for(const b of blocks(dir,plan)){
      const stats=fresh()
      digests.push(sha(b))
      for(const p of b.panels){
        const r=p.results.active[0],hero=(r.rot+2)%9
        const model=new ContextModel({hero})
        const roles=plan.extension.schedules[p.label]
        for(const [i,h] of r.ledger.entries()){
          const a=await reader.request(h.request)
          auditReceipt(a,h.request)
          check(h.net.every((x,j)=>x===a.net[j])&&h.fee===a.fee,'wrong settlement')
          const t=i+1
          const released={sequence:t,button:h.request.button,actions:a.actions}
          const forecasts=[]
          model.observe(released,undefined,f=>forecasts.push(f))
          let live=9,heroLive=true,j=0
          for(const event of released.actions){
            const {seat,street,action}=event
            if(seat!==hero){
              const f=forecasts[j++]
              check(f.seat===seat&&f.street===street,'misaligned label')
              const role=roles[(others.indexOf((seat+9-r.rot)%9)+b.index)%8]
              const bucket=window(role,t)
              const keys=!street?(f.acted?[]:['first']):heroLive&&live>=3?['post','multi']:['post']
              if(event.call||event.can_raise)for(const k of keys){
                add(stats.all[k],f)
                if(bucket)add(stats[bucket][k],f)
              }
            }
            if(action==='f'){live--;if(seat===hero)heroLive=false}
          }
          check(forecasts.length===j,'unscored forecast')
        }
      }
      data.push(stats)
    }
  }finally{reader.close()}
  return {planHash:sha(plan),controlsHash:sha(digests),script:hashFile(import.meta.filename),
    design:'Forecast V1 and V2 on identical eligible decisions from active only. First = preflop first action. Post = all postflop. Multi = postflop with hero and at least two others live before that action. Group using each opponent’s own shift only after scoring. Before = 50 hands before first shift. Return = first 50 after reversal. Bins descriptive. Negative loss delta favors V2.',
    blocks:data.length,scores:by(bins,w=>by(labels,k=>compare(data.map(r=>r[w][k]))))}
}

const [mode,folder,seed='FullExam1']=process.argv.slice(2)
check(['run','verify'].includes(mode)&&name(folder)&&name(seed),'run|verify NAME')
const dir=join(root,'.local/wpk2',folder),base=join(dir,'controls')
const snapshot=read(join(root,'.local/wpk2',seed,'seed.json'))
const plan=read(join(base,'plan.json'))
check(sha(prepare(snapshot))===sha(plan)&&sha(prepare(snapshot,false,true))===sha(read(join(dir,'plan.json'))),
  'incorrect control or forecast version')
const out=await replay(plan,base)
const file=join(dir,'forecast.json')
if(mode==='run')freeze(file,out)
check(sha(read(file))===sha(out),'forecast mismatch')
console.log('PASS forecast',out.blocks,sha(out))
