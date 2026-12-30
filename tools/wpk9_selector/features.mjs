// Only the development screen. Feed the same completed public bets into
// the training and inference reader. The true field is a target only.
import {join,resolve} from 'node:path'
import {pathToFileURL} from 'node:url'
import {Worker} from '../wepoker9_worker.mjs'
import {blocks} from '../wpk9/run.mjs'
import {root,sha,read,freeze,hashFile,check} from '../wpk9/config.mjs'
import {publicFeatures,rates} from './reader.mjs'

const screen=join(root,'versions/wpk9-v2/pool/screen.json')
export const days=[10,15,25,50,75,99]
const ids=['origin','memory1']
export const groups=['R','Swaps','Peers','Past','Attack']
export function contract(){
  const s=read(screen)
  check(s.key==='screen'&&s.verified===630000&&s.config.lineups.join()===groups.join()&&
    s.config.blocks===20&&s.config.rotations===9&&s.config.hands===100,'wrong screen')
  return {format:'wpk9-public-style-1',screen:hashFile(screen),ledger:s.records,
    files:Object.fromEntries(['tools/wpk9_selector/features.mjs','tools/wpk9_selector/reader.mjs',
      'tools/wpk9_session/controller.mjs','tools/wepoker9_stats.mjs'].map(k=>[k,hashFile(join(root,k))])),
    trainBlocks:16,checkBlocks:4,groups,days,ids,rates,rows:20*9*groups.length*days.length*ids.length}
}
async function extract(where,target){
  const dir=resolve(where),plan=read(join(dir,'plan.json')),header=contract(),data=[],seen=[]
  const w=new Worker({binary:join(root,'build/wpk2_public'),env:{},timeoutMs:2500})
  try{
    for(const b of blocks(dir,plan)){
      check(b.index===seen.length,'bad block index')
      seen.push(sha(b))
      for(const p of b.panels)for(const id of ids)for(const g of p.results[id]){
        const tracker=publicFeatures((g.rot+2)%9)
        for(let i=0;i<days.at(-1);i++){
          const {button,actions,stack}=g.ledger[i].request
          const receipt=await w.request({op:'complete',button,stack,actions})
          tracker.observe({...receipt,sequence:i+1})
          if(days.includes(i+1))data.push([b.index,p.label,id,g.rot,i+1,tracker.vector()])
        }
      }
      console.log(new Date().toISOString(),'selector-data',b.index+1+'/'+20)
    }
  }finally{w.close()}
  check(sha(seen)===header.ledger&&data.length===header.rows,'not the frozen screen')
  freeze(target,{header,data})
  console.log('PASS public trajectories',header.rows,hashFile(target))
}
if(process.argv[1]&&pathToFileURL(resolve(process.argv[1])).href===import.meta.url)
  await extract(...process.argv.slice(2))
