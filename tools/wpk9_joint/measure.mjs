// Independent transfer and hidden-hand tests. The bundled net must match
// the selected training epoch and the original decision schedule exactly.
import {join,resolve} from 'node:path'
import {mkdirSync,existsSync} from 'node:fs'
import {execFileSync} from 'node:child_process'
import {root,read,hashFile,check,sha,freeze,sum} from '../wpk9/config.mjs'
import {blockMean,critical} from '../wepoker9_rating.mjs'

const v=join(root,'versions/wpk9-v2')
const joint=join(v,'joint'),cfg=read(join(v,'config/joint.json'))
const {transfer,range}=cfg
const priors=transfer.policies.map(k=>join('versions','wpk9-v2','sparring',k+'.wpk'))
const fit=read(join(joint,'fit.json'))
const shaSet=()=>Object.fromEntries([...priors,'versions/wpk9-v2/config/joint.json',
  'versions/wpk9-v2/joint/fit.json','tools/wpk9_history/sessions.cpp',
  'tools/wpk9_joint/train.py','tools/wpk9_joint/params.py',
  'tools/wpk9_joint/audit.cpp','tools/wpk9_joint/measure.mjs'].map(k=>[k,hashFile(join(root,k))]))
const use=(bin,args)=>JSON.parse(execFileSync(join(root,'build',bin),args.map(String),
  {cwd:root,maxBuffer:8*1024*1024,encoding:'utf8',stdio:['ignore','pipe','inherit']}))
const measure=(type,input)=>use('wpk2_joint_audit',[type,
  join(v,'models/t7pd.wpk'),join(v,'history/history.wph'),
  join(joint,'joint.wpk'),join(joint,'history.wph'),input])
const names=['static','history','joint']
const estimate=xs=>blockMean(xs,critical(xs.length-1,.025))
function evaluate({shards,hidden}){
  const groups=Object.keys(shards[0].scores.history)
  const losses=Object.fromEntries(groups.map(g=>{
    const mean=k=>estimate(shards.map(a=>a.scores[k][g].nll))
    const change=(k,l)=>estimate(shards.map(a=>a.scores[k][g].nll-a.scores[l][g].nll))
    return [g,{static:mean('static'),history:mean('history'),jointStatic:mean('jointStatic'),
              joint:mean('joint'),gain:change('history','joint'),gainOverStatic:change('static','joint')}]
  }))
  const coverage=hidden.street.map(rows=>{
    const readback=field=>Object.fromEntries(names.map(id=>[id,estimate(rows.map(b=>b[id][field]))]))
    return {n:sum(rows.map(b=>b.n)),heads:sum(rows.map(b=>b.heads)),shift:sum(rows.map(b=>b.shift)),
      bits:readback('bits'),top10:readback('top10'),region:readback('coverage50'),
      gain:estimate(rows.map(b=>b.joint.bits-b.history.bits)),
      gainOverStatic:estimate(rows.map(b=>b.joint.bits-b.static.bits))}
  })
  return {losses,coverage}
}
function verify(data){
  check(data.format==='wpk2-joint-transfer-1'&&sha(data.source)===sha(shaSet())&&
    data.generator.hands===transfer.parts*transfer.episodes*transfer.hands&&
    data.shards.length===transfer.parts&&data.generator.rows===sum(data.shards.map(s=>s.scores.static.all.n))&&
    data.hidden.street.length===4&&data.hidden.episodes===sum(data.hidden.street.flat().map(b=>b.episodes))&&
    data.hidden.street.every(st=>st.length===range.per_street/100&&st.every(b=>b.n===100&&
      b.episodes>=100&&b.shift>=0&&b.shift<=100&&b.heads>=0&&b.heads<=100&&
      names.every(k=>b[k].n===100&&b[k].top10>=0&&b[k].top10<=1&&
        b[k].coverage50>=0&&b[k].coverage50<=1&&Number.isFinite(b[k].bits))))&&
    sha(evaluate(data))===sha(data.estimated),'changed joint assessment')
  for(const {scores} of data.shards){
    for(const k of [...names,'jointStatic']){
      const x=scores[k]
      check(x.all.n===x.heads.n+x.multi.n&&x.all.n===x.cold.n+x.warm.n&&
        x.all.n===x.pre.n+x.flop.n+x.turn.n+x.river.n&&x.all.n===scores.static.all.n&&
        Object.values(x).every(q=>q.nll>0&&q.brier>0&&q.brier<1),'transfer stratification')
    }
    check(scores.static.cold.nll===scores.history.cold.nll&&scores.jointStatic.cold.nll===scores.joint.cold.nll,
      'cold history changed inference')
  }
  for(const [mode,key] of [['joint','test'],['history','original']]){
    const x=data.cpu[mode],m=fit[key]
    check(x.all.n===m.rows&&Math.abs(x.all.brier-m.brier)<1e-6&&
      ['all','heads','multi','cold','warm'].every(k=>Math.abs(x[k].nll-m[k])<1e-5),'CPU mismatch '+key)
  }
  console.log('PASS joint audit',data.generator,'NLL improvement',data.estimated.losses.all.gain)
  console.log('Paired information increments',data.estimated.coverage.map(x=>x.gain.mean.toFixed(4)))
}
function run(work,samples){
  mkdirSync(work,{recursive:true})
  const shardDir=join(work,'data')
  const take=(file,fn)=>{
    const f=join(work,file+'.json')
    if(!existsSync(f))freeze(f,fn())
    return read(f)
  }
  const source=shaSet()
  const exec=Object.fromEntries(['wpk2_sessions','wpk2_joint_audit'].map(k=>[k,hashFile(join(root,'build',k))]))
  freeze(join(work,'sources.json'),{source,exec})
  const last=join(samples,'samples','part-'+(fit.data.shards-1)+'.bin')
  check(hashFile(last)===fit.data.last,'wrong action holdout')
  const cpu=take('cpu',()=>measure('actions',last))
  console.log('CPU joint',cpu.joint.all.nll,'MLX',fit.test.all,'history',cpu.history.all.nll,fit.original.all)
  const generator=take('generator',()=>use('wpk2_sessions',[shardDir,transfer.seed,
    transfer.parts,transfer.episodes,transfer.hands,1,...priors]))
  const shards=[]
  for(let i=0;i<transfer.parts;i++){
    const path=join(shardDir,'part-'+i+'.bin')
    const part=take('part-'+i,()=>({digest:hashFile(path),scores:measure('actions',path)}))
    check(part.digest===hashFile(path),'changed transfer input')
    shards.push(part)
    console.log('assessed',i+1,transfer.parts)
  }
  const settings=join(work,'config.json')
  freeze(settings,{...range,models:priors,group:100})
  const hidden=take('ranges',()=>measure('range',settings))
  const record={format:'wpk2-joint-transfer-1',generator,shards,hidden,cpu,source,exec}
  record.estimated=evaluate(record)
  freeze(join(work,'evidence.json'),record)
  verify(record)
  if(!existsSync(join(joint,'transfer.json')))freeze(join(joint,'transfer.json'),record)
}
const [op,out,path]=process.argv.slice(2)
execFileSync('python3',['-B','tools/wpk9_joint/params.py'],{cwd:root,stdio:'inherit'})
if(op==='run'&&path&&out)run(resolve(out),resolve(path))
else if(op==='verify')verify(read(join(joint,'transfer.json')))
else throw Error('expected run NEW_DIR HISTORY_DATA or verify')
