// Exercise the actual queue on the pilot features, in a new anonymous store.
// Block test input at each tick to make EVERY cutoff observable. The live
// table never waits for a thread. This is a coverage check, not a new exam.
import {mkdtempSync,rmSync} from 'node:fs'
import {join} from 'node:path'
import {tmpdir} from 'node:os'
import {setTimeout as sleep} from 'node:timers/promises'
import {root,read,check,sha,hashFile,freeze,name} from '../wpk9/config.mjs'
import {readSnapshot,rows} from './archive.mjs'
import {TrainingService,trainer} from './service.mjs'

const [lab]=process.argv.slice(2)
check(name(lab)&&/^FullLab/.test(lab),'replay.mjs FullLab1')
const dir=join(root,'.local/wpk2',lab),{data,timings}=read(join(dir,'timing.json'))
const frames=readSnapshot(join(dir,'public-v1.sqlite'),data.hands)
const directory=mkdtempSync(join(tmpdir(),'wpk9-replay-history-'))
const restarts=[337,5157,10033],runs=[]
let service,received,opportunities=0
function spawn(job){
  const w=trainer(job)
  w.once('message',r=>{received=sha({through:r.through,model:r.model})})
  return w
}
function open(){
  const before=service?.status()
  service?.close()
  service=new TrainingService({directory,spawn})
  if(before)check(sha(before)===sha(service.status()),'different state on reopen')
}
try{
  open()
  for(const [i,frame] of frames.entries()){
    service.commit(frame)
    opportunities+=rows(frame)
    const n=i+1
    if(restarts.includes(n))open()
    if(n%100)continue
    check(service.status().trainingThrough===n,'missing tick')
    const deadline=performance.now()+60000
    while(service.status().training&&performance.now()<deadline)await sleep(2)
    const {trainedThrough,trainedRows,trained,failures,last,activeThrough}=service.audit()
    check(!failures&&trained===n/100&&trainedThrough===n&&trainedRows===opportunities&&
      last.through===n&&last.received===n&&last.fitRows===opportunities&&received,'partial refit')
    if(timings[n])check(received===timings[n].seedHash,'candidate differs from independent fit')
    runs.push({through:n,rows:trainedRows,rounds:last.validation.rounds,activeThrough,
      wallMs:last.wallMs,seedHash:received})
    received=null
  }
  const s=service.status()
  check(s.hands===data.hands&&s.opportunities===data.opportunities&&s.trained===runs.length,'missing rows')
  freeze(join(dir,'replay.json'),{format:'wpk9-full-replay-v1',script:hashFile(import.meta.filename),
    restarts,runs,status:s,isolatedCheckpoints:Object.keys(timings).map(Number)})
  console.log(s)
}finally{
  service?.close()
  rmSync(directory,{recursive:true,force:true})
}
