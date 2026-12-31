// Offline capacity experiment only. Use the exact, reviewed implementation
// for every treatment, including its feature bins and log-odds clamps.
// No path, source fragment or executable text comes from a caller.
import {readFileSync} from 'node:fs'
import {createHash} from 'node:crypto'

const bytes=readFileSync(new URL('../wpk9_full/model.mjs',import.meta.url))
const pinned='74452eaf1719df46c183e82bdec9611a01a4daf80aad708c47b98bfb113bf594'
if(createHash('sha256').update(bytes).digest('hex')!==pinned)
  throw Error('Review the changed full-history learner before running the capacity study')

async function implementation(depth){
  // Exactly two possible private modules. Expose the existing low-level
  // trainer to bypass model selection. Move structural checks to admission
  // in head() below, so prediction keeps only the per-row feature checks.
  const source=bytes.toString('utf8')
    .replace('bins=32,depth=2',depth===5?'bins=32,depth=5':'bins=32,depth=2')
    .replace('rounds=[1,3,6,12,20]','rounds=[1,3,6,12,20,80]')
    .replace("  check(validModel(model),'invalid tree model')",'')
    +'\nexport {dataset,train}\n'
  return import('data:text/javascript;base64,'+Buffer.from(source).toString('base64'))
}

function seal(tree){
  if(tree.length===4){seal(tree[2]);seal(tree[3])}
  Object.freeze(tree)
}

export async function head(depth,rounds){
  if(!(depth===2&&[1,6,20,80].includes(rounds)||depth===5&&rounds===80))
    throw RangeError('Unsupported experimental depth or iteration count')
  const base=await implementation(depth)
  const admitted=new WeakSet()
  function accept(model){
    if(!base.validModel(model)||model.trees.length!==rounds)
      throw Error('Invalid model for this experimental head')
    for(const tree of model.trees)seal(tree)
    Object.freeze(model.trees)
    Object.freeze(model)
    admitted.add(model)
    return model
  }
  return {
    fit(frames){
      if(!Array.isArray(frames))throw TypeError('Expected chronological hands')
      const data=base.dataset(frames,frames.length)
      const {trees}=base.train(data,data.n,rounds,false)
      return accept({type:'gbdt',version:1,trees})
    },
    predict(model,row){
      if(model!=null&&!admitted.has(model))accept(model)
      return base.predict(model,row)
    }
  }
}
