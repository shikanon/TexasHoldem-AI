// The contender only overrides the hero. All other policy construction,
// public projections, seat rotation, and settlement stay in the frozen lab.
import {join,resolve} from 'node:path'
import {existsSync} from 'node:fs'
import {root,provenance,check,freeze,sha} from '../wpk9/config.mjs'
import {runtime,play,roster} from '../wpk9/play.mjs'
import {lock,blockPath,validateBlock,loadBlock} from '../wpk9/run.mjs'

const trainer=resolve(process.env.TRAINER_DIR??join(root,'../TexasHoldem-Trainer'))
export async function league(path,c,identity,build,observer,label,assertBlock=()=>{}){
  const ids=Object.keys(c.arms)
  const free=lock(path),lanes=[]
  try{
    const setup=(rt)=>({version:'wpk9-1.1',config:c,inputs:provenance(c,trainer),
      external:structuredClone(rt.extras?.identity??null),projection:rt.projection?.identity??null,
      extension:identity()})
    for(let i=0;i<c.jobs;++i){
      const lane={rt:await runtime(c,trainer)}
      lanes.push(lane)
      lane.hero=build()
    }
    const plan=setup(lanes[0].rt)
    for(const {rt} of lanes.slice(1))check(sha(setup(rt))===sha(plan),'worker configuration drift')
    freeze(join(path,'plan.json'),plan)
    for(let b=0;b<c.blocks;++b){
      const file=blockPath(path,b)
      if(existsSync(file)){loadBlock(path,plan,b);continue}
      const block={index:b,plan:sha(plan),panels:[]}
      for(const group of c.lineups){
        const results=Object.fromEntries(ids.map(k=>[k,[]]))
        const queue=Array.from({length:c.rotations},(_,i)=>i)
        await Promise.all(lanes.map(async({rt,hero})=>{
          while(queue.length){
            const j=queue.shift(),rot=(b+j)%9,seat=(2+rot)%9
            for(let i=0;i<ids.length;i++){
              const id=ids[(b+j+i)%ids.length]
              const lane={...rt,worker:p=>p===c.arms[id]?hero.primary:rt.worker(p),
                api:{createAgent(options){
                  if(options.seat!==seat)return rt.api.createAgent(options)
                  check(options.kind==='adaptive_hu','unknown hero hook')
                  return observer(id,seat,hero)
                }}}
              results[id][j]=await play(lane,c,trainer,b,0,group,rot,id)
            }
          }
        }))
        block.panels.push({room:0,label:group,roster:roster(c,group,b),results})
      }
      validateBlock(plan,b,block)
      assertBlock(block)
      freeze(file,{hash:sha(block),data:block})
      console.log(new Date().toISOString(),label,(b+1)+'/'+c.blocks)
    }
    check(sha(setup(lanes[0].rt))===sha(plan),'league inputs changed')
    return plan
  }finally{
    for(const {hero,rt} of lanes){rt.close();hero?.close()}
    free()
  }
}
