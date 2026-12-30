// Two independently dealt 100-hand sessions. Every resumed variant gets
// the same public starting archive from the live seat in the first session.
import {existsSync} from 'node:fs'
import {join,resolve} from 'node:path'
import {pathToFileURL} from 'node:url'
import {root,check,normalize,provenance,read,hashFile,sha,freeze,sum} from '../wpk9/config.mjs'
import {runtime,play,roster} from '../wpk9/play.mjs'
import {blocks,verifyLedger,validateBlock,blockPath,loadBlock,lock} from '../wpk9/run.mjs'
import {score} from '../wpk9/metrics.mjs'
import {critical,blockMean,rate} from '../wepoker9_rating.mjs'
import {compact} from '../wpk9_v2/evidence.mjs'
import {settings} from '../wpk9_pool/controller.mjs'
import {rel,v,nominee,hashes} from '../wpk9_finalist/design.mjs'
import {lane,first,later} from './controller.mjs'

const trainer=resolve(process.env.TRAINER_DIR??join(root,'../TexasHoldem-Trainer'))
const file=k=>join(v,'transfer',k+'.json')
const names=['Same','Move','Change'],keys=['prior','resume']
const deck={prior:1477807997,resume:1477980491}
const variants={prior:first,resume:later}
const plans=['memory1','river1','memory2','river2']
const limits=[10,25,50,100]
const tests={prior:[['live','blind']],resume:[['aligned','empty'],['aligned','mismatch'],
  ['aligned','frozen'],['mismatch','stale'],['mismatch','empty']]}
const family=(names.length+1)*(tests.prior.length+tests.resume.length)
const offset=k=>k==='Move'?3:0
const same=['lag','nit','trap','station','pressure','fit','passive','maniac']
const late=['clone','squeeze','tag','maniac','station','fit','nit','guide_draw']
const start=['nit','station','tag','trap','pressure','fit','guide_draw','lag']
const abrupt=['maniac','nit','tag','trap','passive','fit','guide_draw','station']

function config(stage,id,smoke=false){
  const prior=stage==='prior'
  const candidate={kind:'adaptive_hu',weights:rel+settings(id).model,binary:'build/wpk2_retry_fusion'}
  const move=prior?late:late.map((_,i)=>late[(i+offset('Move'))%8])
  return normalize({phase:'pilot',seed:deck[stage]-(smoke?50:0),jobs:smoke?1:3,
    hands:100,blocks:smoke?1:80,rotations:smoke?1:9,room_ids:[0],history:'ledger',
    engine:'build/wpk9_search',lineups:names,custom:{Same:same,Move:move,Change:prior?start:abrupt},
    clone:rel+'phh/model.json',primary:'Same',baseline:variants[stage][0],
    arms:Object.fromEntries(variants[stage].map(k=>[k,{...candidate}]))})
}
const cfg=(id,smoke)=>Object.fromEntries(keys.map(k=>[k,config(k,id,smoke)]))
function plan(){
  return {format:'wpk9-paired-resume-1',tests,limits,family,rotation:3,mismatch:5,
    variants:plans.map(id=>cfg(id,false)),source:hashes(['tools/wpk9_transfer/controller.mjs',
      'tools/wpk9_transfer/trial.mjs','tools/wpk9_pool/controller.mjs','tools/wpk9_play/notebook.mjs',
      rel+'finalist/design.json',rel+'phh/model.json','tools/wpk9/metrics.mjs','tools/wpk9/ledger.mjs',
      'tools/wepoker9_rating.mjs','tools/wpk9_v2/evidence.mjs'])}
}
const bins=['build/wpk2_memory','build/wpk2_public','build/wpk2_balance','build/wpk2_retry_fusion']
function binding(smoke,id,binary=hashes(bins)){
  if(smoke)return {smoke:true,id,binary}
  check(sha(read(file('design')))===sha(plan()),'changed continuation experiment')
  const entry=nominee()
  check(entry.id===id&&sha(Object.keys(binary))===sha(bins)&&
    Object.values(binary).every(k=>/^[a-f0-9]{64}$/.test(k)),'unexpected response')
  return {id,design:hashFile(file('design')),entry,binary}
}
function checkRoster(before,after,group){
  const ids=[3,4,5,6,7,8,0,1]
  const changed=ids.filter((s,i)=>after.byId[s]!==before.byId[ids[(i+offset(group))%8]])
  check(changed.length===(group==='Change'?4:0),'uncontrolled population change')
  if(group==='Move')check(ids.every(s=>after.byId[s]!==before.byId[s]),'incomplete move')
}
function history(row){
  // Do not pass the original ledger object to the player.
  return row.ledger.map(({request:{button,stack,actions}})=>({button,stack:[...stack],actions:actions.map(a=>[...a])}))
}
async function simulate(out,stage,id,smoke,previous){
  const path=join(out,stage),free=lock(path),lanes=[]
  const c=config(stage,id,smoke),ids=variants[stage]
  try{
    for(let i=0;i<c.jobs;i++)lanes.push({rt:await runtime(c,trainer),hero:lane(id)})
    const prepare=()=>({version:'wpk9-1.1',config:c,inputs:provenance(c,trainer),
      external:null,projection:null,extension:binding(smoke,id),previous:previous?.raw.records??null})
    const spec=prepare()
    freeze(join(path,'plan.json'),spec)
    for(let b=0;b<c.blocks;b++){
      const f=blockPath(path,b)
      if(existsSync(f)){loadBlock(path,spec,b);continue}
      const old=previous?loadBlock(join(out,'prior'),previous.spec,b):null
      const block={index:b,plan:sha(spec),panels:[]}
      for(const [g,label] of names.entries()){
        const results=Object.fromEntries(ids.map(k=>[k,[]])),layout=roster(c,label,b)
        const past=old?.panels[g]
        if(past)checkRoster(past.roster,layout,label)
        const queue=Array.from({length:c.rotations},(_,j)=>j)
        await Promise.all(lanes.map(async({rt,hero})=>{
          while(queue.length){
            const j=queue.shift(),rot=(j+b)%9,seat=(2+rot)%9
            const oldSession=past?.results.live[j]
            if(oldSession)check(oldSession.rot===rot,'mismatched prior rotation')
            const archive=oldSession?await hero.history(history(oldSession)):[]
            for(let k=0;k<ids.length;k++){
              const name=ids[(b+j+k)%ids.length]
              const rt2={...rt,worker:p=>p===c.arms[name]?hero.primary:rt.worker(p),
                api:{createAgent(o){
                  check(o.seat===seat&&o.kind==='adaptive_hu','unexpected agent')
                  return hero.session(name,seat,archive,offset(label))
                }}}
              const row=await play(rt2,c,trainer,b,0,label,rot,name)
              if(oldSession)check(row.cards!==oldSession.cards,'reused first deck')
              results[name][j]=row
            }
          }
        }))
        block.panels.push({room:0,label,roster:layout,results})
      }
      validateBlock(spec,b,block)
      freeze(f,{hash:sha(block),data:block})
      console.log(new Date().toISOString(),'transfer-'+stage,(b+1+(previous?c.blocks:0))+'/'+(c.blocks*2))
    }
    check(sha(prepare())===sha(spec),'different inputs at end')
    return {spec,path}
  }finally{
    for(const {rt,hero} of lanes){hero.close();rt.close()}
    free()
  }
}

function summarize(report,stage){
  const c=report.config
  const weighted=xs=>sum(xs)/xs.length
  const t=c.blocks>1?critical(c.blocks-1,.025):null
  const joint=c.blocks>1?critical(c.blocks-1,.025/family):null
  const describe=xs=>({ordinary:blockMean(xs,t),corrected:blockMean(xs,joint)})
  return tests[stage].map(([id,base])=>{
    const paired=report.panels.map(p=>p.scores.map(s=>(sum(s[id])-sum(s[base]))/(6*c.rotations)))
    const rows=Object.fromEntries(names.map((name,g)=>[name,describe(paired[g])]))
    const combined=Array.from({length:c.blocks},(_,i)=>weighted(paired.map(t=>t[i])))
    return {id,base,all:describe(combined),tables:rows}
  })
}
async function capture(out,stage,id,smoke,previous){
  const {spec,path}=await simulate(out,stage,id,smoke,previous)
  const verified=await verifyLedger(path,spec),s=score(path,spec),r=compact(s),digest=[]
  const c=r.config,ids=variants[stage]
  const source=Array.from(blocks(path,spec),b=>{
    digest.push(sha(b))
    return b.panels.map(panel=>{
      const stats=Object.fromEntries(ids.map(k=>[k,{scores:[],sections:limits.map(()=>0)}]))
      for(let j=0;j<c.rotations;j++){
        const rows=panel.results
        const firstDeal=(k,n)=>sha(rows[k][j].ledger.slice(0,n).map(x=>[x.request,x.net]))
        if(stage==='prior')check(firstDeal('blind',10)===firstDeal('live',10),'early adjustment')
        else for(const [a,b] of [['aligned','frozen'],['mismatch','stale']])
          check(firstDeal(a,1)===firstDeal(b,1),'different initial history')
        for(const k of ids){
          const row=rows[k][j],seat=(row.rot+2)%9
          check(row.ledger.length===100&&row.ledger[0].request.stack.every(x=>x===600),
            'unexpected starting stack')
          stats[k].scores.push(row.chips)
          for(const [i,line] of row.ledger.entries())
            stats[k].sections[limits.findIndex(n=>n>i)]+=line.net[seat]
        }
      }
      return stats
    })
  })
  check(sha(digest)===r.records&&verified===r.replayed,'different prior receipts')
  for(const [g,p] of r.panels.entries()){
    for(const [name,a] of Object.entries(p.arms))
      a.profiles.observation=s.panels[g].arms[name].profiles.adapters['hero/combined']
    for(const kind of ['scores','sections'])
      p[kind]=source.map(block=>Object.fromEntries(ids.map(k=>[k,block[g][k][kind]])))
  }
  const raw={...r,verified,prior:spec.previous,receipt:'OK '+verified+' 手已复算结算 '+r.records}
  raw.effects=summarize(raw,stage)
  freeze(join(path,'result.json'),raw)
  return {spec,raw}
}

export function verify(input,smoke=false){
  const {id,binary}=input.assets
  check(plans.includes(id)&&input.format==='wpk9-transfer-result-1'&&sha(input.assets)===sha(binding(smoke,id,binary))&&
    input.prior.prior===null&&input.resume.prior===input.prior.records&&input.prior.plan!==input.resume.plan&&
    input.resume.records!==input.prior.records,'broken continuation')
  for(const stage of keys){
    const r=input[stage],ids=variants[stage],c=config(stage,id,smoke),hands=c.hands*c.blocks*c.rotations
    check(sha(r.config)===sha(c)&&r.verified===r.replayed&&r.verified===hands*names.length*ids.length&&
      r.receipt==='OK '+r.verified+' 手已复算结算 '+r.records&&r.panels.length===names.length&&
      sha(summarize(r,stage))===sha(r.effects),'broken transfer totals')
    for(const [i,p] of r.panels.entries()){
      const rows=p.scores.map((scores,block)=>({block,scores}))
      const stats=smoke?null:rate(rows,{...c,comparisons:r.comparisons}).ratings
      check(p.label===names[i]&&p.room===0&&Object.keys(p.arms).join()===ids.join()&&
        rows.length===c.blocks&&p.sections.length===c.blocks,'different opponents')
      const count=c.rotations*c.blocks
      for(const k of ids){
        const a=p.arms[k],o=a.profiles.observation,z=o.signals.transfer
        const net=p.scores.map((x,b)=>{
          const u=p.sections[b][k]
          check(u.length===limits.length&&u.every(Number.isSafeInteger)&&x[k].length===c.rotations&&
            x[k].every(Number.isSafeInteger)&&sum(u)===sum(x[k]),'unbalanced window')
          return sum(x[k])
        })
        const b=net.map((x,i)=>x/(6*c.rotations)-sum(p.scores[i][c.baseline])/(6*c.rotations))
        check(a.hands===hands&&a.complete&&a.chips===sum(net)&&Math.abs(a.bb100-100*a.chips/(6*hands))<1e-7&&
          sha(b)===sha(a.pairedBlocks)&&sha(blockMean(b,smoke?null:critical(c.blocks-1,.025)))===sha(a.delta95)&&
          (!stats||stats[k].es5===a.es5)&&o.hands===hands&&o.decisions+o.fallbacks===a.search.decisions&&
          z.tables===count&&z.archived===(stage==='resume'&&k!=='empty'?hands:0)&&
          z.prior>=0&&z.prior<=count&&z.resetsLater>=0&&z.resetsPrior>=0,
          'bad resume counts '+k)
        if(smoke)check(!a.search.fallbacks&&!a.search.limited&&!o.signals.disabled&&
          !o.signals.balance?.failed,'failed smoke decision')
        if(k==='blind')check(!o.adjusted&&!o.signals.count,'history used by control')
        if(['frozen','stale'].includes(k))check(z.resetsLater===0,'moving snapshot')
        if(stage==='resume'&&k!=='empty'){
          const known=p.arms.aligned.profiles.observation.signals.transfer
          check(z.prior>0&&Math.abs(z.prior-known.prior)<1e-6&&z.resetsPrior===known.resetsPrior,
            'unmatched prior evidence')
        }
      }
    }
  }
  console.log('PASS repeat, move and change',id,input.prior.replayed+input.resume.replayed)
}
if(process.argv[1]&&pathToFileURL(resolve(process.argv[1])).href===import.meta.url){
  const [op,path,policy]=process.argv.slice(2)
  if(op==='plan')freeze(file('design'),plan())
  else if(op==='verify')verify(read(file('result')))
  else if(path&&['run','smoke'].includes(op)){
    const smoke=op==='smoke',out=resolve(path),id=smoke?policy:nominee().id
    check(plans.includes(id),'invalid transfer study')
    const assets=binding(smoke,id)
    const pre=await capture(out,'prior',id,smoke,null)
    const post=await capture(out,'resume',id,smoke,pre)
    const report={format:'wpk9-transfer-result-1',assets,prior:pre.raw,resume:post.raw}
    verify(report,smoke)
    freeze(join(out,'result.json'),report)
    if(!smoke)freeze(file('result'),report)
  }else throw Error('trial.mjs plan | smoke DIR POLICY | run DIR | verify')
}
