// Train on the old development stream only. Only active's observed
// actions are used. Wave shares a long prefix with Swaps and is omitted.
import {join} from 'node:path'
import {execFileSync} from 'node:child_process'
import {check,read,root,hashFile,sha,freeze,name} from '../wpk9/config.mjs'
import {loadBlock} from '../wpk9/run.mjs'
import {Filter,model,symbols,normalize,encode,categorical} from './filter.mjs'
const file=join(import.meta.dirname,'fit.json')
const binary=join(root,'build/wpk2_public')
const indices=n=>Array.from({length:n},(_,i)=>i)
function extract(row){
  const input=row.ledger.map(({request:{button,stack,actions}},i)=>
    JSON.stringify({op:'complete',button,stack,actions,request_id:i+1})).join('\n')
  const lines=execFileSync(binary,[],{input:input+'\n',env:{},encoding:'utf8',maxBuffer:32*1024**2})
    .trim().split('\n')
  check(lines.length===row.history.length,'incomplete replay')
  const stream=lines.map((x,i)=>{
    const r=JSON.parse(x)
    check(r.request_id===i+1&&r.bb===6&&!r.error,'bad public hand')
    return encode(r)
  })
  return indices(9).filter(s=>s!==(row.rot+2)%9).map(s=>stream.map(v=>v[s]))
}
function data(folder){
  check(name(folder),'expected previous pilot folder')
  const dir=join(root,'.local/wpk2',folder),plan=read(join(dir,'plan.json'))
  const preserved=read(join(root,'reports/wpk9-hybrid-match.json')).dev
  check(sha(plan)===preserved.planHash&&plan.config.phase==='pilot'&&
    plan.config.blocks===9&&plan.config.hands===200,'unrecognized development data')
  const blocks=[]
  for(let b=0;b<9;b++){
    const rec=loadBlock(dir,plan,b)
    check(sha(rec)===preserved.digests[b],'different development ledger')
    blocks.push(rec.panels.filter(p=>p.label!=='Wave').flatMap(p=>extract(p.results.active[0])))
  }
  return {train:blocks.slice(0,6).flat(),valid:blocks.slice(6).flat(),records:sha(preserved.digests)}
}
// Baum-Welch with known transition hazard, uniform restart state and
// population smoothing. The backward recursion uses normalized messages.
function fit(rows,k,hazard){
  const prior=indices(k).map(()=>1/k)
  const freq=indices(symbols).map(()=>1)
  for(const row of rows)for(const y of row)if(y>=0)freq[y]++
  const base=normalize(freq)
  const ranked=rows.slice().sort((a,b)=>activity(a)-activity(b))
  function activity(row){return row.reduce((v,y)=>v+(y>0)+(y>=4),0)}
  let mat=indices(k).map(i=>{
    const counts=base.map(v=>v*8)
    for(let j=i;j<ranked.length;j+=k){
      const obs=ranked[Math.floor(i*ranked.length/k)+Math.floor(j/k)]
      if(obs)for(const y of obs)if(y>=0)counts[y]++
    }
    return normalize(counts)
  })
  const buf=new Float64Array(rows[0].length*k),right=new Float64Array(k)
  const weights=new Float64Array(k)
  for(let iteration=0;iteration<24;iteration++){
    const total=indices(k).map(()=>base.map(x=>x*8))
    for(const row of rows){
      for(let t=0;t<row.length;t++){
        const y=row[t],offset=t*k
        let mass=0
        for(let j=0;j<k;j++){
          const p=t===0?prior[j]:(1-hazard)*buf[offset-k+j]+hazard/k
          mass+=buf[offset+j]=p*(y<0?1:mat[j][y])
        }
        for(let j=0;j<k;j++)buf[offset+j]/=mass
      }
      right.fill(1)
      for(let t=row.length-1;t>=0;t--){
        const y=row[t],offset=t*k
        let norm=0,pool=0
        for(let j=0;j<k;j++){
          norm+=weights[j]=right[j]*buf[offset+j]
          if(y>=0)right[j]*=mat[j][y]
          pool+=right[j]
        }
        for(let j=0;j<k;j++){
          if(y>=0)total[j][y]+=weights[j]/norm
          right[j]=(1-hazard)*right[j]/pool+hazard/k
        }
      }
    }
    mat=total.map(normalize)
  }
  return {hazard,prior,emission:mat}
}
function loss(rows,params){
  const spec=model(params)
  let logLoss=0,n=0,raiseBrier=0,paidBrier=0
  for(const row of rows){
    const learner=new Filter(spec)
    for(const [i,y] of row.entries())if(y>=0){
      const {paid,raise}=learner.forecast(i+1)
      const action=categorical(y)
      logLoss-=Math.log([1-paid,paid-raise,raise][action])
      paidBrier+=(paid-Number(action>0))**2
      raiseBrier+=(raise-Number(action===2))**2
      n++
      learner.update(i+1,y)
    }
  }
  return {n,logLoss:logLoss/n,raiseBrier:raiseBrier/n,paidBrier:paidBrier/n}
}
const [op,folder]=process.argv.slice(2)
const code=Object.fromEntries(['filter.mjs','fit.mjs'].map(f=>[f,hashFile(join(import.meta.dirname,f))]))
if(op==='fit'){
  const {train,valid,records}=data(folder)
  const grid=[]
  for(const k of [4,6,8])for(const hazard of [.003,.01,.03,.08]){
    const params=fit(train,k,hazard)
    grid.push({k,hazard,...loss(valid,params)})
  }
  const best=grid.reduce((a,b)=>a.logLoss<=b.logLoss?a:b)
  const params=fit([...train,...valid],best.k,best.hazard)
  freeze(file,{version:1,records,code,publicReplay:hashFile(binary),
    trainingSessions:train.length,validationSessions:valid.length,
    rule:'minimum one-step fold/check vs flat vs raise log loss, then refit on all pilot sessions',
    grid,best,params})
  console.log(best,model(params).moments)
}else if(op==='check'){
  const x=read(file)
  check(sha(code)===sha(x.code)&&x.best.logLoss===Math.min(...x.grid.map(r=>r.logLoss))&&
    x.params.hazard===x.best.hazard&&model(x.params).moments.length===x.best.k&&
    x.records===sha(read(join(root,'reports/wpk9-hybrid-match.json')).dev.digests),'invalid calibration')
  console.log('PASS frozen public action model',x.best)
}else throw Error('fit HybridDev2 | check')
