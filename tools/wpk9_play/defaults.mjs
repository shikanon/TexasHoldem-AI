// Frozen practice-table selection. This changes the initial local lineup only.
// Leaderboards, development trials and exploratory estimates are not inputs.
import {createHash} from 'node:crypto'
import {existsSync,readFileSync,writeFileSync} from 'node:fs'
import {resolve} from 'node:path'
import {pathToFileURL} from 'node:url'
import {isDeepStrictEqual as same} from 'node:util'
import {loadRoom} from '../wpk9_v2/engine.mjs'
import {selected} from '../wpk9_combined/controller.mjs'

const file=k=>new URL('../../versions/wpk9-v2/'+k+'.json',import.meta.url)
const read=k=>JSON.parse(readFileSync(file(k),'utf8'))
const hash=f=>createHash('sha256').update(readFileSync(f)).digest('hex')
const write=(k,o)=>writeFileSync(file(k),JSON.stringify(o,null,2)+'\n',{flag:'wx'})
const check=(ok,s)=>{if(!ok)throw Error(s)}
const ids=['main','room0','session','plain','heads']
const sources=['evidence','evidence','session','combined','combined']
const baselines=['normal','current','plain','plain','heads']
const gates={
  static:['main','room0'],
  heads:['main','room0','session'],
  field:['main','room0','plain','heads']
}
const priority=['field','heads','static']
const plan=()=>({
  format:'wpk9-practice-selection-1',room:0,depth:100,priority,gates,ids,baselines,
  fallback:{style:'static',status:'research'},
  source:hash(new URL(import.meta.url)),
  staticProtocol:hash(file('evidence/protocol')),
  observationProtocol:hash(file('session/protocol')),
  combinedDesign:hash(file('combined/design'))
})

export function choose(verdicts){
  check(verdicts&&Object.keys(verdicts).length===ids.length&&
    ids.every(k=>Object.hasOwn(verdicts,k)&&['pass','insufficient','reject'].includes(verdicts[k])),
    'need exactly five independent outcomes')
  const accepted=priority.filter(k=>gates[k].every(id=>verdicts[id]==='pass'))
  return {style:accepted[0]??'static',accepted,verdicts}
}

function assemble(){
  check(same(plan(),read('config/practice')),'practice selection changed')
  const spec=loadRoom(0).spec
  const results={}
  const receipts={}
  const seeds=new Set()
  for(const [i,id] of ids.entries()){
    const name=sources[i]+'/'+id
    const r=read(name)
    const c=r.config
    check(r.key===id&&c.baseline===baselines[i]&&c.room_ids.join()==='0'&&
      c.phase==='holdout'&&r.replayed===(id==='main'?1944000:1728000)&&
      !seeds.has(c.seed)&&c.arms.champion.weights==='versions/wpk9-v2/models/'+spec.file&&
      r.receipt==='OK '+r.replayed+' 手已复算结算 '+r.records,'invalid evidence '+id)
    seeds.add(c.seed)
    const {checks,result}=r.decision
    const expected=['blind','controls','improved','fresh','calibrated','ledger','peak',
      'strong/Challenge','rivals/Challenge',...['B','Fresh','Challenge'].flatMap(k=>
      ['tail','timing','budget','baseline','coverage'].map(j=>j+'/'+k))]
    check(same(Object.keys(checks).sort(),expected.sort())&&
      Object.values(checks).every(v=>[true,false,null].includes(v))&&
      result===(Object.values(checks).includes(false)?'reject':
        Object.values(checks).includes(null)?'insufficient':'pass'),'invalid verdict '+id)
    receipts[id]={file:name,sha256:hash(file(name)),records:r.records,replayed:r.replayed,
      failed:expected.filter(k=>checks[k]===false),uncertain:expected.filter(k=>checks[k]===null)}
    results[id]=result
  }
  const choice=choose(results)
  check(choice.accepted.includes('static')===(spec.status==='validated_offline'),'inconsistent room status')
  return {format:'wpk9-practice-1',plan:hash(file('config/practice')),weights:spec.sha256,
    mode:selected(),...choice,receipts}
}

export function defaults(){
  if(!existsSync(file('practice'))){
    check(!existsSync(file('config/practice'))||!existsSync(file('combined/status')),
      'missing selection manifest')
    return {style:'static',accepted:[],verdicts:null}
  }
  const a=read('practice'),choice=choose(a.verdicts)
  const spec=loadRoom(0).spec
  for(const id of ids){
    const r=a.receipts[id]
    check(r.replayed===(id==='main'?1944000:1728000)&&/^[0-9a-f]{64}$/.test(r.records)&&
      a.verdicts[id]===(r.failed.length?'reject':r.uncertain.length?'insufficient':'pass'),
      'inconsistent practice receipt '+id)
  }
  check(a.format==='wpk9-practice-1'&&a.plan===hash(file('config/practice'))&&
    read('config/practice').source===hash(new URL(import.meta.url))&&
    a.mode===selected()&&a.weights===spec.sha256&&a.style===choice.style&&
    same(a.accepted,choice.accepted)&&
    choice.accepted.includes('static')===(spec.status==='validated_offline'),
    'invalid practice selection manifest')
  return choice
}

if(process.argv[1]&&pathToFileURL(resolve(process.argv[1])).href===import.meta.url){
  const [action]=process.argv.slice(2)
  if(action==='plan'){
    check(ids.every((k,i)=>!existsSync(file(sources[i]+'/'+k))),'results already present')
    write('config/practice',plan())
    console.log('Plan',hash(file('config/practice')))
  }else{
    check(['archive','verify','--list'].includes(action),'defaults.mjs plan | archive | verify | --list')
    if(action!=='--list'){
      const data=assemble()
      if(action==='archive')write('practice',data)
      check(same(read('practice'),data),'practice evidence changed')
    }
    console.log(JSON.stringify(defaults()))
  }
}
