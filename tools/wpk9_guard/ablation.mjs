// Offline synthetic probe only. Never import an evaluator or policy from
// the V4 exam. Reprice the recorded fixed distributions on fresh action EVs.
import {spawnSync} from 'node:child_process'
import {join,resolve} from 'node:path'
import {check,hashFile,freeze,read,root,sha,sum} from '../wpk9/config.mjs'
import {blockMean,critical} from '../wepoker9_rating.mjs'

const file=join(root,'reports/wpk9-guard-ablation.json')
const paths=[
  'tools/wpk9_guard/ablation.cpp','tools/wpk9_guard/ablation.mjs',
  'tools/wpk9_context/continuation.hpp','tools/wepoker9_rating.mjs',
  'include/wpk9_v2/resolve.hpp','include/wpk9_v2/belief.hpp','include/wpk9_v2/policy.hpp',
  'include/wpk9_history/style.hpp','include/wpk9_field/search.hpp','include/wpk9_fusion/protect.hpp',
  'src/multi_betting.cpp','src/multi_settlement.cpp','src/game.cpp',
  'versions/wpk9-v2/models/t7pd.wpk','versions/wpk9-v2/history/history.wph'
]
const by=(keys,f)=>Object.fromEntries(keys.map(k=>[k,f(k)]))
const provenance=()=>by(paths,k=>hashFile(join(root,k)))
const design={
  format:'wpk9-synthetic-flop-1',eligibleForPromotion:false,synthetic:true,
  policyOrder:['field','mixture','stress'],validationOrder:['nominal','raise'],
  sample:'Row 0 at each table size is a regression fixture excluded from estimation. The same 24 synthetic hole/flop pairs are used in each size.',
  comparison:'Incremental BB at one decision relative to folding. All three policies are frozen before validation. Each value averages over all actions weighted by their normalized probability.',
  interval:'Ordinary paired Student t over 24 synthetic cases per table size. Combined contrasts first average both table sizes within each case. Descriptive only, no adjustment for multiplicity.'
}
const contrasts={mixtureMinusField:[1,0],stressMinusMixture:[2,1],stressMinusField:[2,0]}
const unit=x=>Number.isFinite(x)&&x>=0&&x<=1
const policy=p=>Array.isArray(p)&&p.length===6&&p.every(unit)&&Math.abs(sum(p)-1)<1e-6
const norm=p=>p.map(v=>v/sum(p))
const mean=a=>sum(a)/a.length
const tv=(a,b)=>sum(a.map((v,k)=>Math.abs(v-b[k])))/2
const coarse=p=>[p[0],sum(p.slice(1,5)),p[5]]
const value=(chips,prob,samples)=>sum(chips.map((v,i)=>v*prob[i]))/(samples*6)
const paired=xs=>({...blockMean(xs,critical(xs.length-1,.025)),wins:xs.filter(x=>x>0).length,
  losses:xs.filter(x=>x<0).length,ties:xs.filter(x=>x===0).length})

// Reproduce the native synthetic deck and evaluation stream identifiers.
const wrap=x=>BigInt.asUintN(64,x)
function hash64(x){
  x=wrap((x^(x>>30n))*0xbf58476d1ce4e5b9n)
  x=wrap((x^(x>>27n))*0x94d049bb133111ebn)
  return x^(x>>31n)
}
function checkRows({planning,validation,budgetMs,rows,boardSeed,evalSeed}){
  check(planning===448&&validation===1536&&budgetMs===2400&&boardSeed===0x712032a4&&
    evalSeed===0x5fe09342&&rows.length===50,'incorrect study budget')
  const sets=new Set(),seeds=new Set()
  let state=BigInt(boardSeed)
  for(let i=0;i<=24;i++){
    const cards=i===0?[12,24,38,19,0]:[]
    while(cards.length<5){
      state=wrap(state+0x9e3779b97f4a7c15n)
      const c=Math.floor(52*(Number(hash64(state)>>11n)/2**53))
      if(!cards.includes(c))cards.push(c)
    }
    sets.add(cards.toSorted((a,b)=>a-b).join())
    for(const n of [3,4]){
      const r=rows[i*2+n-3]
      check(r.index===i&&r.players===n&&r.pot===27+18*n+42&&
        sha(cards)===sha(r.cards)&&r.seed===String(hash64(BigInt(evalSeed+2*i+n-3))),'case mismatch')
      seeds.add(r.seed)
      const menu=n===3?['c','r92','r148','r207','r306','f']:['c','r97','r159','r225','r335','f']
      check(sha(r.legal)===sha(menu)&&policy(r.anchor)&&r.policies.length===3,'invalid root menu')
      check(r.planTrials>=planning&&r.validationTrials>=validation&&r.penalty>=0&&
        r.replies>=r.reraises&&r.reraises>=0&&r.raiseEvalReraises>0,'incomplete continuations')
      for(const {prob,response,weight} of r.policies){
        check(policy(prob)&&policy(response)&&unit(weight)&&weight<=.93&&
          prob.every((x,k)=>Math.abs(x-((1-weight)*r.anchor[k]+weight*response[k]))<1e-6),
          'invalid response mixture')
      }
      check(r.validationChips.length===2&&r.validationChips.every(x=>x.length===6&&x[5]===0&&
        x.every(v=>Number.isSafeInteger(v)&&v>=-600*validation&&v<=5400*validation)),
        'invalid evaluation payoff')
    }
  }
  check(sets.size===25&&seeds.size===50,'repeated hand or stream')
}
function summarize(raw){
  checkRows(raw)
  const valid=raw.rows.filter(r=>r.index!==0)
  const result=by(['three','four','both'],group=>{
    const rows=valid.filter(r=>group==='both'||r.players===(group==='three'?3:4))
    const width=group==='both'?2:1
    const blocks=Array.from({length:24},(_,i)=>rows.slice(i*width,(i+1)*width))
    const averages=f=>blocks.map(b=>mean(b.map(f)))
    const pay=(r,j,k)=>value(r.validationChips[j],norm(r.policies[k].prob),raw.validation)
    const differences=by(Object.keys(contrasts),name=>{
      const [candidate,baseline]=contrasts[name]
      const dist=(r,collapse=false)=>{
        const policy=k=>norm(r.policies[k].prob)
        const f=k=>collapse?coarse(policy(k)):policy(k)
        return tv(f(candidate),f(baseline))
      }
      const shift=mean(averages(r=>dist(r)))
      const actionClass=mean(averages(r=>dist(r,true)))
      const result={shift,actionClass,withinRaise:shift-actionClass}
      for(const [j,scenario] of design.validationOrder.entries())
        result[scenario]=paired(averages(r=>pay(r,j,candidate)-pay(r,j,baseline)))
      return result
    })
    const values=by(design.validationOrder,scenario=>by(design.policyOrder,key=>
      mean(averages(r=>pay(r,design.validationOrder.indexOf(scenario),design.policyOrder.indexOf(key))))))
    return {blocks:blocks.length,nodes:rows.length,reraises:sum(rows.map(r=>r.reraises)),values,differences}
  })
  return result
}
export function validate(record){
  check(sha(record.design)===sha(design)&&sha(record.sources)===sha(provenance()),'study version drift')
  check(record.hash===sha(record.raw)&&sha(record.summary)===sha(summarize(record.raw)),
    'stale ablation summary')
}
function prepare(){
  const child=spawnSync('build/wpk2_guard_ablation',[],{cwd:root,encoding:'utf8',timeout:240000})
  check(child.status===0,child.stderr||child.error?.message||'native probe failed')
  const raw=JSON.parse(child.stdout)
  return {design,sources:provenance(),raw,hash:sha(raw),summary:summarize(raw)}
}
if(process.argv[1]&&resolve(process.argv[1])===import.meta.filename){
  const [op,...extra]=process.argv.slice(2)
  check(!extra.length&&['check','write','verify'].includes(op),'check | write | verify')
  const result=op==='check'?read(file):prepare()
  validate(result)
  if(op==='write')freeze(file,result)
  check(sha(read(file))===sha(result),'native ablation replay differs')
  console.log('PASS V2 / V3 continuation ablation, 24 paired flop cases, two sizes, two evaluation laws',sha(result))
}
