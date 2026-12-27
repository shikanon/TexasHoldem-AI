// Rebuild the report and combine paired net results *within* a block before
// computing across-block errors. No extra degrees of freedom for room copies.
import {readFileSync,writeFileSync} from 'node:fs'
import {join} from 'node:path'
import {createHash} from 'node:crypto'
import {summarize} from './wepoker9_arena.mjs'
import {rate} from './wepoker9_rating.mjs'

const read=f=>JSON.parse(readFileSync(f,'utf8'))
const sum=xs=>xs.reduce((a,b)=>a+b,0)
const hash=obj=>createHash('sha256').update(JSON.stringify(obj)).digest('hex')
export function scorecard(dir) {
  const plan=read(join(dir,'plan.json')), c=plan.config
  const blocks=Array.from({length:c.blocks},(_,i)=>{
    const b=read(join(dir,'block-'+i+'.json'))
    if (hash(b.data)!==b.digest) throw Error('invalid checkpoint')
    return b.data
  })
  const result=summarize(plan,blocks)
  if (hash(result)!==hash(read(join(dir,'standings.json')))) throw Error('standings mismatch')
  const {panels}=result, baseline=panels[0].ladder.baseline
  const ids=Object.keys(panels[0].stats)
  const filters={all:()=>true}
  for (const i of c.room_ids) filters['room_'+i]=p=>p.index===i
  for (const label of c.lineups) filters[label]=p=>p.lineup===label
  // Separate simultaneous family of descriptive marginal estimates. Never
  // interpret an average of several simultaneous tables as a 100-hand tail.
  const comparisons=Object.keys(filters).length*(2*ids.length-1)*2
  result.marginals={}
  for (const [group,accept] of Object.entries(filters)) {
    const cells=panels.filter(accept)
    const rows=blocks.map(b=>{
      const pp=b.panels.filter(accept)
      const scores=Object.fromEntries(ids.map(id=>[id,
        Array.from({length:c.rotations},(_,j)=>sum(pp.map(p=>p.results[id][j].chips)))]))
      return {block:b.block,scores}
    })
    const {critical_t,ratings}=rate(rows,{...c,baseline,comparisons})
    const scale=stat=>Object.fromEntries(Object.entries(stat).map(([k,v])=>[k,v===null?null:v/cells.length]))
    const scores={}
    for (const id of ids) {
      const {absolute,paired,net_chips}=ratings[id]
      const stats=cells.map(p=>p.stats[id])
      const total=k=>sum(stats.map(s=>s[k]))
      const adjustments=sum(stats.flatMap(s=>Object.values(s.adjustments??{})))
      const exposure={}
      for (const s of stats) for (const row of Object.values(s.exposure??{}))
        for (const [k,v] of Object.entries(row)) exposure[k]=(exposure[k]??0)+v
      scores[id]={absolute:scale(absolute),paired:scale(paired),net_chips,
        decisions:total('decisions'),multiway_post:total('multiway_post'),fallbacks:total('fallbacks'),
        limited:total('limited'),timeouts:total('timeouts'),changed:total('changed_actions'),adjustments,
        max_ms:Math.max(...stats.map(s=>s.max_ms)),table_fees:total('fee'),exposure}
    }
    result.marginals[group]={cells:cells.length,blocks:c.blocks,comparisons,critical_t,scores}
  }
  return result
}

if (import.meta.main) {
  const [dir,file]=process.argv.slice(2)
  if (!file) throw Error('expected RUN_DIR NEW_REPORT.json')
  const report=scorecard(dir)
  writeFileSync(file,JSON.stringify(report)+'\n',{flag:'wx'})
  console.table(Object.entries(report.marginals.all.scores).map(([id,s])=>({
    id,bb100:s.absolute.mean,delta:s.paired.mean,se:s.paired.se,decisions:s.decisions,
    adjustments:s.adjustments,changed:s.changed,fallbacks:s.fallbacks,limited:s.limited,max_ms:s.max_ms
  })))
}
