// Focused, deterministic samples. Keep these separate from natural frequencies.
import assert from 'node:assert/strict'
import {run} from '../vision/run.mjs'
const folds=(a,b)=>Array.from({length:b-a+1},(_,j)=>[a+j,'f'])
const summary=[]
for(const ante of [3,6])for(const mode of ['flop_only','every_hand','fixed100']){
  const base={ante,mode,split:'fixture',seed:37,paired:true,access:'auto',allowAllIn:true}
  // The short big blind calls for all its remaining chips. Its call cannot
  // close the gap to the two raisers; the server must form a side pot.
  const call={hero:1,initialStacks:Array(9).fill(600).with(1,22+ante).with(2,65+ante).with(8,65+ante),
    fixtures:[{holes:{1:'AcAd'},board:'TsJsQsKsAs',script:[[2,'r65'],...folds(3,7),[8,'c'],[0,'f']]}]}
  // An incomplete raise is legal for the short stack; it does not reopen
  // raising for a previous raiser. Re-open tests live in vision-room.mjs.
  const jam={hero:4,initialStacks:Array(9).fill(600).with(4,23+ante),
    fixtures:[{holes:{4:'AcAd'},script:[[2,'r18'],[3,'c']]}]}
  const refund={hero:7,fixtures:[{holes:{7:'7c2d'},script:[[2,'r450'],...folds(3,8),[0,'f'],[1,'f']]}]}
  for(const [kind,spec] of Object.entries({call,jam,refund})){
    const {report:r,hands:[h]}=await run({...base,...spec})
    assert.ok(r.complete,JSON.stringify({kind,ante,mode,id:r.id,error:r.error}))
    assert.equal(r.comparison?.frozenVerified,true,r.referenceError)
    assert.equal(r.comparison.firstDivergence,null)
    assert.equal(r.comparison.heroNetDelta,0)
    assert.equal(r.summary.verified,r.summary.opportunities)
    if(kind==='call'){
      assert.equal(h.intents[0].action,'c')
      assert.equal(r.observedTypes.allInCall,1)
      assert.equal(h.pots.length,2)
    }else if(kind==='jam'){
      assert.equal(h.intents[0].action,'r23')
      assert.equal(r.observedTypes.allInRaise,1)
    }else{
      assert.equal(h.intents[0].action,'f')
      assert.equal(h.returned[2],444)
      assert.equal(h.fee,mode==='every_hand'?Math.floor(h.pot*.03):0)
    }
    summary.push({id:r.id,kind,ante,mode,pot:h.pot,fee:h.fee,confirmed:r.confirmed,frames:r.frames})
  }
}
console.log(JSON.stringify(summary))
