// node tools/wpk9_recalibrated/forecast.mjs NAME
// Read-only, one public action stream per table. The trial's other arms,
// terminal payouts, hidden cards and scheduled roles never enter a predictor.
import {execFileSync} from 'node:child_process'
import {join} from 'node:path'
import {root,check,name,read,sha,hashFile,sum} from '../wpk9/config.mjs'
import {blockMean,critical} from '../wepoker9_rating.mjs'
import {countEvents} from '../wpk9_session/controller.mjs'
import {encode,categorical} from './filter.mjs'
import {RecalibratedBook} from './book.mjs'

const seats=Array.from({length:9},(_,s)=>s)
const roster=seats.map(i=>'local-member-'+i)
const arms=['active','hybrid','calibrated'],metrics=['paid','raise','joint']
const phases=['first20','next30','next50','remaining']
const referee=join(root,'build/wpk2_public'),memory=join(root,'build/wpk2_memory')
const center=[.35,.21]
const map=(xs,fn)=>Object.fromEntries(xs.map(x=>[x,fn(x)]))
const unit=x=>Number.isFinite(x)&&x>=0&&x<=1

function batch(binary,requests){
  const input=requests.map((q,i)=>JSON.stringify({...q,request_id:i+1})).join('\n')+'\n'
  const lines=execFileSync(binary,[],{input,env:{},encoding:'utf8',maxBuffer:32*1024**2,timeout:30000})
    .trim().split('\n')
  check(lines.length===requests.length,'partial public replay')
  return lines.map((s,i)=>{
    const r=JSON.parse(s)
    check(!r.error&&r.request_id===i+1,'bad public replay order')
    return r
  })
}

// Invert history::Counter::features() after both legacy table branches'
// sqrt(trust) attenuation. The resulting implied rates are diagnostics.
function implied(row,trust){
  check(unit(trust),'bad public trust')
  const k=Math.sqrt(trust)
  return center.map((mu,i)=>(13*mu+k*row[2*i+1])/(13+k*row[2*i]))
}

function empty(){
  return {n:0,hits:[0,0,0],arms:map(arms,()=>({p:0,r:0,paid:0,raise:0,joint:0,projected:0}))}
}
function record(stats,category,predictions){
  stats.n++
  stats.hits[category]++
  for(const id of arms){
    const [p,r]=predictions[id],a=stats.arms[id]
    check(unit(p)&&unit(r),'invalid paid/raise rate')
    a.p+=p
    a.r+=r
    a.paid+=(p-Number(category>0))**2
    a.raise+=(r-Number(category===2))**2
    // Paid already includes raises. Recover the exclusive distribution
    // for THIS opponent and action before computing the multiclass score.
    // For incoherent legacy marginals, use the nearest ordered pair for
    // this score only, and report how often projection was needed.
    if(r>p)a.projected++
    const mid=(p+r)/2
    const prob=r<=p?[1-p,p-r,r]:[1-mid,0,mid]
    for(let k=0;k<3;k++)a.joint+=(prob[k]-Number(category===k))**2
  }
}
function targets(panel,rot,hero){
  const role=s=>panel.roster.byId[(s+9-rot)%9]
  const symbols={Swaps:['switch'],Reverse:['equity_tight'],Wave:['equity_tight','equity_loose'],Transfer:['equity_tight']}
  const who=seats.filter(s=>s!==hero&&(panel.label==='R'||symbols[panel.label].includes(role(s))))
  check(who.length===(panel.label==='R'?8:4)&&
    (panel.label!=='Wave'||who.filter(s=>role(s)==='equity_tight').length===2),'wrong target seats')
  return who.map(s=>({s,startsTight:role(s)==='equity_tight'}))
}
function replay(panel,c,mode){
  const [row]=panel.results.active,hero=(2+row.rot)%9
  const subjects=targets(panel,row.rot,hero)
  const bins=map(['R','Transfer'].includes(panel.label)?['all','post',...phases]:['post',...phases],empty)
  const wave=panel.label==='Wave'?map(['up','down'],()=>map(['post','first20','next30'],empty)):null
  const hands=batch(referee,row.ledger.map(({request:{op,sb,bb,button,stack,actions}})=>{
    check(op==='settle'&&sb===3&&bb===6,'unexpected settlement')
    return {op:'complete',button,stack,actions}
  }))
  const events=hands.map(h=>{
    const z=countEvents(h)
    z[hero]=null
    return z
  })
  // Process in order. Native reply i is the state AFTER hand i. Only
  // the previous reply may be used for scoring this hand.
  const active=batch(memory,events.slice(0,-1).map((e,first)=>({op:'update',seat:hero,events:[e],first})))
  const book=new RecalibratedBook(mode)
  for(const [i,h] of hands.entries()){
    const view=book.begin({hand:i+1,roster}),age=i-c.switch_at
    if(age>=0||bins.all){
      const previous=active[i-1]
      // RecalibratedBook returns the unchanged HybridBook('initiative')
      // counts and trust alongside the new forecast on the same history.
      const q=view.project({seat:hero,button:h.button,board:''})
      check((i===0||previous.completed===i&&previous.seat===hero)&&q.completed===i,'stale forecast')
      const symbols=encode(h)
      for(const {s,startsTight} of subjects){
        const z=events[i][s],category=categorical(symbols[s])
        check(z[0]===z[2]&&category===(z[0]?z[1]+z[3]:-1),'inconsistent public label')
        if(category===-1)continue
        const [paid,raise,uncertainty]=q.forecast[s]
        check(unit(uncertainty)&&raise<=paid&&(q.trust[s]>0?raise>0:!paid&&!raise&&!uncertainty),
          'invalid calibrated forecast')
        const preds={active:i?implied(previous.counts[s],previous.strength[s]):center,
          hybrid:implied(q.counts[s],q.trust[s]),calibrated:q.trust[s]? [paid,raise]:center}
        if(bins.all)record(bins.all,category,preds)
        if(age<0)continue
        record(bins.post,category,preds)
        record(bins[age<20?'first20':age<50?'next30':age<100?'next50':'remaining'],category,preds)
        if(wave){
          const up=startsTight===(Math.floor(age/50)%2===0)
          const aligned=wave[up?'up':'down']
          record(aligned.post,category,preds)
          record(aligned[age%50<20?'first20':'next30'],category,preds)
        }
      }
    }
    // All predictions are fixed before any observation reaches the book.
    view.commit(h)
  }
  check(bins.post.n===sum(phases.map(k=>bins[k].n))&&
    (!wave||bins.post.n===wave.up.post.n+wave.down.post.n),'window mismatch')
  return {bins,wave}
}

// Sum opportunities over all selected lineups BEFORE dividing within
// each independent deal block. No seat, hand or Wave cycle is a replicate.
function summarize(rows){
  const n=sum(rows.flat().map(r=>r.n)),classes=[0,1,2].map(i=>sum(rows.flat().map(r=>r.hits[i])))
  check(sum(classes)===n&&rows.every(b=>b.some(r=>r.n>0)),'no eligible observations')
  const total=(row,id,k)=>sum(row.map(r=>r.arms[id][k]))
  const forecast=map(arms,id=>({paid:total(rows.flat(),id,'p')/n,raise:total(rows.flat(),id,'r')/n,
    projected:total(rows.flat(),id,'projected')}))
  const t=critical(rows.length-1,.025)
  const brier=map(metrics,k=>{
    const values=map(arms,id=>rows.map(b=>total(b,id,k)/sum(b.map(r=>r.n))))
    const gain=id=>blockMean(values[id].map((x,i)=>x-values.calibrated[i]),t)
    return {...map(arms,id=>sum(values[id])/rows.length),gainVsActive:gain('active'),gainVsHybrid:gain('hybrid')}
  })
  return {n,classes,observed:{paid:(classes[1]+classes[2])/n,raise:classes[2]/n},forecast,brier}
}

const [folder,...extra]=process.argv.slice(2)
check(name(folder)&&!extra.length,'usage: forecast.mjs NAME under .local/wpk2')
const dir=join(root,'.local/wpk2',folder)
const plan=read(join(dir,'plan.json')),saved=read(join(dir,'result.json')),c=plan.config
const {stage,selection,code}=plan.extension
const mode=stage==='dev'?'direct':selection.mode
const transfer=stage==='transfer'
const changed=transfer?['Transfer']:['Swaps','Reverse','Wave'],labels=transfer?changed:[...changed,'R']
check(['dev','test','transfer'].includes(stage)&&c.history==='ledger'&&c.room_ids.join()==='0'&&
  c.rotations===1&&c.blocks>=2&&c.hands>c.switch_at+100&&c.arms.active&&c.arms.hybrid&&
  c.arms[stage==='dev'?'direct':'calibrated']&&labels.every(g=>c.lineups.includes(g))&&
  c.lineups.length===labels.length&&saved.planHash===sha(plan)&&saved.digests.length===c.blocks&&
  saved.verified===c.blocks*c.hands*labels.length*Object.keys(c.arms).length,'incomplete experiment')
for(const path of ['tools/wpk9_recalibrated/book.mjs','tools/wpk9_recalibrated/filter.mjs',
  'tools/wpk9_recalibrated/fit.json','tools/wpk9_recalibrated/trial.mjs','tools/wpk9_hybrid/belief.mjs',
  'tools/wpk9_bayes/events.mjs','tools/wpk9_bayes/model.mjs','tools/wpk9_bayes/adaptive.mjs',
  'tools/wpk9_bayes/adaptive_priors.json','tools/wpk9_session/controller.mjs','build/wpk2_memory'])
  check(hashFile(join(root,path))===code[path],'changed predictor '+path)

const blocks=[]
for(let i=0;i<c.blocks;i++){
  const {data,hash}=read(join(dir,'block-'+i+'.json'))
  check(hash===saved.digests[i]&&hash===sha(data)&&data.index===i&&data.plan===saved.planHash&&
    data.panels.map(p=>p.label).join()===c.lineups.join(),'changed block '+i)
  blocks.push(map(labels,g=>{
    const p=data.panels.find(p=>p.label===g),rows=p.results.active
    check(p.room===0&&rows.length===1&&rows[0].rot===i%9&&rows[0].ledger.length===c.hands,'wrong replay')
    return replay(p,c,mode)
  }))
}
const pooled=map(['post',...phases],k=>summarize(blocks.map(b=>changed.map(g=>b[g].bins[k]))))
const panels=map(labels,g=>map(Object.keys(blocks[0][g].bins),k=>summarize(blocks.map(b=>[b[g].bins[k]]))))
const waveByDirection=transfer?{}:map(['up','down'],d=>map(['post','first20','next30'],
  k=>summarize(blocks.map(b=>[b.Wave.wave[d][k]]))))
console.log(JSON.stringify({
  format:'wpk9-recalibrated-forecast-1',stage,mode,source:'active',planHash:saved.planHash,
  records:sha(saved.digests),script:hashFile(import.meta.filename),referee:hashFile(referee),
  blocks:c.blocks,hands:c.hands,switchAfter:c.switch_at,
  method:{
    target:'First preflop action per seat. Skip seats without actions. Classes in order are fold/check, call, raise. Paid includes raises.',
    cohort:'Four switching opponents per changing table, all eight opponents in R. Each observer receives only earlier hands from the same active stream.',
    windows:transfer?'Supplementary. Four switching seats only. Post begins on hand 301 after all four have switched. First20, next30, next50, remaining split that period into 20, 30, 50, 100 hands.':
      'Pooled excludes R. Post begins after the first switch. First20, next30, next50, remaining correspond to hands 1-20, 21-50, 51-100 and 101 onward. R uses the same cut for comparison.',
    wave:transfer?null:'WaveByDirection resets the clock every 50 hands. Up is nit to maniac, down is maniac to nit. Includes the last partial cycle in dev.',
    forecast:'Diagnostic preflop inputs. Active and hybrid use (13*center + sqrt(trust)*hits)/(13 + sqrt(trust)*n). Calibrated uses direct means. Centers when trust is zero are 0.35 and 0.21.',
    scores:'Rates pool opportunities. Brier scores weight independent blocks equally. Gains subtract calibrated loss from comparator loss. Two-sided paired 95% t intervals are descriptive.',
    joint:'Sum of three squared errors per seat with probabilities [1-paid, paid-raise, raise]. Projected counts any legacy pair requiring equalization for this joint score alone.'
  },pooled,panels,waveByDirection
},null,2))
