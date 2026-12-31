// Rebuild development inputs only. No holdout directories, no model-search
// variants and no private cards are supplied to the replay engine.
import {join} from 'node:path'
import {execFileSync} from 'node:child_process'
import {root,read,sha,hashFile,check,name,freeze} from '../wpk9/config.mjs'
import {loadBlock} from '../wpk9/run.mjs'
import {OnlineFilter} from '../wpk9_recalibrated/mixture.mjs'
import {encode,categorical} from '../wpk9_recalibrated/filter.mjs'
import {example} from '../wpk9_offline/train.mjs'
import {archive} from './archive.mjs'

function table({rot,ledger}){
  const hero=(rot+2)%9
  const input=ledger.map(({request:{button,stack,actions}},i)=>
    JSON.stringify({button,stack,actions,op:'complete',request_id:i+1})).join('\n')+'\n'
  const replay=execFileSync(join(root,'build/wpk2_public'),[],{input,env:{},encoding:'utf8',
    maxBuffer:32*1024**2}).trim().split('\n').map(JSON.parse)
  const observers=Array.from({length:9},()=>new OnlineFilter())
  check(replay.length===200,'missing hands')
  return replay.map((h,i)=>{
    check(!h.error&&h.request_id===i+1&&h.bb===6,'bad public replay')
    const frame=[]
    for(const [s,v] of encode(h).entries()){
      if(s===hero||v<0)continue
      frame.push(...example(observers[s].forecast(i+1),(s+9-h.button)%9,categorical(v)))
      observers[s].update(i+1,v)
    }
    return Float64Array.from(frame)
  })
}
const [lab]=process.argv.slice(2)
check(name(lab)&&/^FullLab/.test(lab),'dataset.mjs FullLab1')
const dir=join(root,'.local/wpk2',lab),store=archive(dir)
const start=performance.now(),sources=[],cards=new Set()
try{
  check(!store.totals().hands,'use an empty lab directory')
  let hands=0
  for(const source of ['HybridDev2','CalDev1']){
    const base=join(root,'.local/wpk2',source),plan=read(join(base,'plan.json')),result=read(join(base,'result.json'))
    check(sha(plan)===result.planHash&&plan.config.phase==='pilot'&&plan.config.hands===200,'wrong pilot archive')
    const labels=plan.config.lineups.filter(l=>source!=='HybridDev2'||l!=='Wave')
    sources.push({source,labels,plan:result.planHash,digests:result.digests})
    for(let b=0;b<plan.config.blocks;b++){
      const block=loadBlock(base,plan,b)
      check(sha(block)===result.digests[b],'changed ledger')
      const tables=block.panels.filter(p=>labels.includes(p.label)).map(p=>p.results.active[0])
      check(tables.length===labels.length&&tables.every(t=>t.cards===tables[0].cards)&&!cards.has(tables[0].cards),'bad deck')
      cards.add(tables[0].cards)
      const histories=tables.map(table)
      // Keep all scenarios on the same deals adjacent across the 80% split.
      store.transaction(()=>{
        for(let i=0;i<200;i++)for(const frames of histories)store.insert(++hands,frames[i])
      })
    }
  }
  const totals=store.totals()
  check(hands===11800&&totals.hands===hands&&(.8*hands-5400)%4===0,'unexpected snapshot')
  const metadata={...totals,dealBlocks:cards.size,distinctDeals:cards.size*200,sources,
    script:hashFile(import.meta.filename),buildMs:performance.now()-start}
  freeze(join(dir,'data.json'),metadata)
  console.log({...totals,ms:metadata.buildMs})
}finally{store.close()}
