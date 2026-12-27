// Train a discrete league choice on every room and lineup, freeze it before
// inspecting any holdout cards, then report risk checks without deploying it.
import {join} from 'node:path'
import {existsSync,readFileSync,writeFileSync,linkSync,unlinkSync,mkdirSync} from 'node:fs'
import {createHash} from 'node:crypto'
import {arena,config} from './wepoker9_arena.mjs'
import {scorecard} from './wepoker9_scorecard.mjs'

const digest=x=>createHash('sha256').update(JSON.stringify(x)).digest('hex')
const read=path=>JSON.parse(readFileSync(path,'utf8'))
function persist(file,value) {
  if (!existsSync(file)) {
    const tmp=file+'.'+process.pid+'.partial'
    writeFileSync(tmp,JSON.stringify(value)+'\n',{flag:'wx',mode:0o600})
    try {linkSync(tmp,file)} finally {unlinkSync(tmp)}
  }
  if (digest(value)!==digest(read(file))) throw Error('season freeze mismatch')
}
const gates=values=>values.some(x=>x===false)?false:values.some(x=>x==null)?null:true
const above=(x,limit)=>x==null?null:x>limit

export function assess(report,id) {
  const reg=report.panels.filter(p=>p.lineup==='reg')
  const scores=report.marginals.all.scores[id]
  const checks={
    paired_gain:above(scores.paired.lower,0),
    reg:reg.length!==6?null:gates(reg.map(p=>{
      const x=p.ladder.ratings[id].paired.lower
      return x==null?null:x>=-2
    })),
    tail:gates(report.panels.map(p=>{
      const loss=p.ladder.ratings[id].paired_es5.upper
      return loss==null?null:loss<=5
    })),
    panel_coverage:report.panels.length===36 && report.config.hands===100,
    latency:scores.decisions>0 && !scores.timeouts && scores.max_ms<3000
  }
  return {checks,pass:gates(Object.values(checks)),absolute_lower:scores.absolute.lower}
}
function select(train) {
  const baseline=train.panels[0].ladder.baseline
  // This score is for selection only. Cap a candidate's training score
  // at the worst of the six room means and six Reg margins.
  const scores=train.ranking.map(({id})=>{
    const room=Array.from({length:6},(_,i)=>train.marginals['room_'+i].scores[id].paired.mean)
    const reg=train.panels.filter(p=>p.lineup==='reg').map(p=>p.ladder.ratings[id].paired.mean)
    const floor=Math.min(...room,...reg.map(x=>x+2))
    return {id,floor,mean:train.marginals.all.scores[id].paired.mean}
  }).sort((a,b)=>b.floor-a.floor||b.mean-a.mean)
  return {scores,id:scores[0].floor>0?scores[0].id:baseline,baseline}
}

export async function season(dir,out,input={},history) {
  const {train_blocks=2,holdout_blocks=2,...other}=input
  if (['phase','room_ids','lineups','blocks'].some(k=>Object.hasOwn(other,k))) throw Error('fixed season panels')
  const a=config({...other,blocks:train_blocks,phase:'train'})
  const b=config({...other,blocks:holdout_blocks,phase:'holdout'})
  const pre=join(out,'train'),post=join(out,'holdout'),lock=join(out,'selection.json')
  mkdirSync(out,{recursive:true})
  if (existsSync(post) && !existsSync(lock)) throw Error('unfrozen holdout')
  persist(join(out,'protocol.json'),{train:a,holdout:b,season:'wpk9-season-v4'})
  await arena(dir,pre,a,history)
  const train=scorecard(pre)
  const frozen={...select(train),train_digest:digest(train),versions:train.versions,
    scoring:digest([readFileSync(new URL(import.meta.url),'utf8'),
      readFileSync(new URL('./wepoker9_scorecard.mjs',import.meta.url),'utf8')])}
  persist(lock,frozen)
  await arena(dir,post,b,history)
  const test=scorecard(post)
  if (digest(test.versions)!==digest(train.versions)) throw Error('different engines in holdout')
  const decks=(p,n)=>Array.from({length:n},(_,i)=>read(join(p,'block-'+i+'.json')).data.cards)
  const seen=new Set(decks(pre,a.blocks))
  if (decks(post,b.blocks).some(d=>seen.has(d))) throw Error('deck reuse')
  const result={frozen,holdout_digest:digest(test),scores:test.marginals.all.scores[frozen.id],
    screening:frozen.id===frozen.baseline?null:assess(test,frozen.id),promoted:null}
  persist(join(out,'result.json'),result)
  return result
}
if (import.meta.main) {
  if (!process.argv[3]) throw Error('expected TRAINER_DIR RUN_DIR [configJSON] [manifest]')
  console.log(JSON.stringify(await season(process.argv[2],process.argv[3],
    JSON.parse(process.argv[4]??'{}'),process.argv[5])))
}
