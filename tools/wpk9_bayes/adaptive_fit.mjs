// Estimate cross-player dispersion on the original development split only.
// No evaluation labels, cards, payoffs or identifying information are saved.
import {writeFileSync} from 'node:fs'
import {join} from 'node:path'
import {createHash} from 'node:crypto'
import {root,read,sha,check} from '../wpk9/config.mjs'
import {Worker} from '../wepoker9_worker.mjs'
import {countEvents} from '../wpk9_session/controller.mjs'
import {handEvents} from './events.mjs'

const base=read(join(root,'reports/wpk9-bayes-priors.json'))
const {source,overall}=base
const load=name=>read(join(root,source.directory,name+'.json'))
const out=join(import.meta.dirname,'adaptive_priors.json')
const keys=Object.keys(overall.metrics)
const digest=createHash('sha256')
const bins=Array.from({length:keys.length+11},()=>[])
const plan=load('plan')
check(sha(plan)===source.planSha256&&plan.config.phase==='pilot'&&source.arm==='plain','wrong split')
const worker=new Worker({binary:join(root,'build/wpk2_public')})
try{
  for(let b=0;b<16;b++){
    const {hash,data}=load('block-'+b)
    check(sha(data)===hash&&data.index===b&&data.plan===source.planSha256,'bad development block')
    for(const panel of data.panels){
      const rows=Array.from({length:9},()=>bins.map(()=>[0,0]))
      const ledger=panel.results.plain.find(x=>x.rot===0).ledger
      check(ledger.length===100,'incomplete session')
      for(const {request:{button,stack,actions}} of ledger){
        const q={op:'complete',button,stack,actions}
        digest.update(JSON.stringify(q)+'\n')
        const r=await worker.request(q)
        const events=handEvents(r),features=countEvents(r)
        for(const i of source.opponents){
          const e=events[i],v=features[i]
          for(let k=0;k<bins.length;k++){
            const j=k-keys.length
            const [n,y]=j<0?(keys[k]==='gap'?e.gap:e.counts[keys[k]]):[v[2*j],v[2*j+1]]
            if(n){rows[i][k][0]++;rows[i][k][1]+=y/n}
          }
        }
      }
      for(const i of source.opponents)bins.forEach((bin,k)=>bin.push(rows[i][k]))
    }
  }
}finally{worker.close()}
check(bins.every(x=>x.length===640)&&digest.digest('hex')===source.publicLinesSha256,'development data mismatch')

// Beta-binomial log marginal, omitting terms independent of concentration.
// For correlated actions on a single hand use one fractional observation.
function lg(x){
  let c=0
  while(x<12)c-=Math.log(x++)
  const u=1/(x*x)
  return c+(x-.5)*Math.log(x)-x+.5*Math.log(2*Math.PI)+
    (1/12+u*(-1/360+u*(1/1260+u*(-1/1680+u/1188))))/x
}
function fit(rows,mean){
  const marginal=logS=>{
    const s=Math.exp(logS),a=mean*s,b=s-a,offset=lg(s)-lg(a)-lg(b)
    return rows.reduce((v,[n,y])=>n?v+lg(a+y)+lg(b+n-y)-lg(s+n)+offset:v,0)
  }
  let left=Math.log(.1),right=Math.log(1e4)
  for(let i=0;i<60;i++){
    const l=(2*left+right)/3,r=(left+2*right)/3
    if(marginal(l)>marginal(r))right=r
    else left=l
  }
  return {mean:+mean.toFixed(6),strength:+Math.exp((left+right)/2).toFixed(3),
    opportunities:rows.reduce((a,[n])=>a+n,0),sessions:rows.filter(([n])=>n).length}
}
const metrics=Object.fromEntries(keys.map((k,i)=>[k,fit(bins[i],overall.metrics[k].mean)]))
const features=overall.legacy.slice(0,11).map(({key,mean},i)=>({key,...fit(bins[i+keys.length],mean)}))
const result={format:'wpk9-adaptive-priors-1',source:source.publicLinesSha256,hands:8000,playerSessions:640,metrics,features}
const mode=process.argv[2]
check(process.argv.length===3&&['--write','--check'].includes(mode),'expected --write or --check')
if(mode==='--write')writeFileSync(out,JSON.stringify(result,null,2)+'\n',{flag:'wx'})
check(sha(result)===sha(read(out)),'different fitted parameters')
console.log('PASS empirical Bayes dispersion',result.playerSessions,'development seat sessions')
