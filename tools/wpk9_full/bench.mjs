// Cold start to result includes SQLite reads, model selection, full refit
// and transport. Repeated runs use the same immutable public action archive.
import {join} from 'node:path'
import {cpus,totalmem} from 'node:os'
import {once} from 'node:events'
import {root,read,check,sha,hashFile,freeze,name} from '../wpk9/config.mjs'
import {trainer} from './service.mjs'
import {validModel} from './model.mjs'
import {archive} from './archive.mjs'

const [lab,exam]=process.argv.slice(2)
check(name(lab)&&/^FullLab/.test(lab)&&name(exam)&&/^FullExam/.test(exam),'bench.mjs FullLab1 FullExam1')
const base=join(root,'.local/wpk2'),dir=join(base,lab)
const data=read(join(dir,'data.json')),db=archive(dir)
const sizes=[100,500,1000,5000,data.hands],repetitions=10
const summary=x=>{
  x.sort((a,b)=>a-b)
  return {median:(x[4]+x[5])/2,max:x.at(-1),min:x[0]}
}
async function measure(through){
  const start=performance.now(),w=trainer({file:db.file,through})
  try{
    const [r]=await once(w,'message'),wallMs=performance.now()-start
    check(r.through===through&&r.fitHands===through&&validModel(r.model)&&
      r.fitRows===r.validation.trainRows+r.validation.holdRows,'partial fit')
    const snapshot={through,model:r.model}
    if(through===data.hands){
      check(r.fitRows===data.opportunities&&r.validation.loss<r.validation.baseline,'failed full selection')
      freeze(join(base,exam,'seed.json'),snapshot)
    }
    return {wallMs,fitMs:r.fitMs,readMs:r.readMs,fitHands:r.fitHands,fitRows:r.fitRows,
      validation:r.validation,seedHash:sha(snapshot)}
  }finally{await w.terminate()}
}
try{
  check(data.hands===db.totals().hands&&data.opportunities===db.totals().opportunities,'database changed')
  const timings={}
  for(const n of sizes){
    const samples=[]
    for(let k=0;k<repetitions;k++)samples.push(await measure(n))
    const {fitHands,fitRows,validation,seedHash}=samples[0]
    check(samples.every(s=>s.seedHash===seedHash&&sha(s.validation)===sha(validation)),'nondeterministic candidate')
    const fields=Object.fromEntries(['wallMs','readMs','fitMs'].map(k=>[k,summary(samples.map(r=>r[k]))]))
    console.log(n,fitRows,validation.rounds,fields.wallMs)
    timings[n]={fitHands,fitRows,validation,seedHash,...fields}
  }
  const code=Object.fromEntries(['dataset','bench','worker','service','archive','model'].map(f=>
    [f,hashFile(join(import.meta.dirname,f+'.mjs'))]))
  freeze(join(dir,'timing.json'),{format:'wpk9-full-timing-v1',data,code,cpu:cpus()[0].model,
    logical:cpus().length,ram:totalmem(),platform:process.platform,node:process.version,repetitions,timings})
}finally{db.close()}
