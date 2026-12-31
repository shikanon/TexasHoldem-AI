// Unseen tables are deliberately inaccessible from this training script.
// Keep intact deck groups together, including different lineups on the same deck.
import {join} from 'node:path'
import {root,read,check,freeze,sha,hashFile,name} from '../wpk9/config.mjs'
import {readSnapshot} from '../wpk9_full/archive.mjs'
import {by,ids,design} from './protocol.mjs'
import {train,score,select} from './scoring.mjs'

const [lab,out]=process.argv.slice(2)
check(name(lab)&&/^FullLab/.test(lab)&&name(out)&&/^CapacityFit/.test(out),'fit.mjs FullLab1 CapacityFit1')
const dir=join(root,'.local/wpk2',lab),dest=join(root,'.local/wpk2',out)
const stamp=read(join(root,'reports/wpk9-full-timing.json'))
check(sha(read(join(dir,'data.json')).sources)===sha(stamp.data.sources),'different pilot data')
const frames=readSnapshot(join(dir,'public-v1.sqlite'),11800)
const prefix=(a,b)=>[...frames.slice(0,a*600),...frames.slice(5400,5400+b*800)]
const losses=by(ids,()=>[])
const folds=[]
for(const k of design.folds){
  const dev=prefix(9,k),models=train(dev),hands=dev.length
  for(let v=k;v<k+design.holdBlocks;v++){
    const first=5400+v*800
    check(first>=hands,'validation leak')
    const table=score(models,frames.slice(first,first+800))
    folds.push({trained:hands,first:first+1,last:first+800,scores:table})
    for(const id of ids)losses[id].push(table[id].log)
  }
}
const selection=select(losses)
const runs=[]
for(const {hybrid,cal,hands} of design.steps){
  const dev=prefix(hybrid,cal)
  check(dev.length===hands,'bad training subset')
  const models=train(dev),inSample=score(models,dev),hash=sha(models)
  if(hands===11800)check(sha({through:hands,model:models.current})===stamp.timings[hands].seedHash,
    'baseline not equal to deployed snapshot')
  freeze(join(dest,'heads-'+hands+'.json'),models)
  runs.push({hands,inSample,hash,current:sha({through:hands,model:models.current})})
}
const sources=by(['fit','heads','protocol','scoring'],f=>hashFile(join(import.meta.dirname,f+'.mjs')))
const training={design,protocolHash:sha(design),sources,archives:sha(stamp.data.sources),folds,selection,runs}
freeze(join(dest,'training.json'),training)
console.log(sha(training),selection.choice,selection.mean)
