// No credentials, no paid calls. Exercise the same dealer and legal menu as
// the optional Ark examination. Both remote transports are replaced by mocks.
import assert from 'node:assert/strict'
import {join,resolve} from 'node:path'
import {tmpdir} from 'node:os'
import {mkdtempSync,rmSync} from 'node:fs'
import {read,root} from '../tools/wpk9/config.mjs'
import {pilot} from '../tools/wpk9_v2/ark.mjs'

const temp=mkdtempSync(join(tmpdir(),'wpk2-ark-'))
const trainer=resolve(process.argv[2]??join(root,'../TexasHoldem-Trainer'))
const settings={seed:31814202,room:0,blocks:1,hands:4,rotations:2,maxCalls:120,maxTotalTokens:120000}
try{
  await assert.rejects(pilot('kimi',temp,settings,trainer),/mock or live/)
  await assert.rejects(pilot('kimi',temp,{},trainer,{simulatedSend:async()=>{}}),/both Ark limits/)
  for(const alias of ['deepseek','kimi']){
    const dir=join(temp,alias)
    let seen=0
    const simulatedSend=async data=>{
      const s=JSON.parse(data.messages[1].content)
      assert.equal(s.hole.length,4)
      for(const k of ['weights','seed','future','shown','board_future','scores','other_hole'])
        assert(!Object.hasOwn(s,k))
      const id=s.legal.includes('fold')?'fold':s.legal[0]
      ++seen
      return {content:JSON.stringify({id}),prompt_tokens:125,completion_tokens:9}
    }
    const first=await pilot(alias,dir,settings,trainer,{simulatedSend})
    assert(first.simulation&&first.calls===seen&&seen>=16&&first.hands===16)
    const p=read(join(dir,'plan.json'))
    assert.match(p.config.arms.champion.weights,/versions\/wpk9-v2\/models/)
    assert.equal(p.config.arms.current.kind,'blueprint')
    assert.equal(p.config.phase,'pilot')
    const again=await pilot(alias,dir,settings,trainer,{simulatedSend:async()=>assert.fail('duplicate call')})
    assert.deepEqual(first,again)
    await assert.rejects(pilot(alias,dir,{...settings,seed:3},trainer,{simulatedSend}),/identity/)
    assert.equal(first.calls,seen)
  }
}finally{rmSync(temp,{force:true,recursive:true})}
console.log('PASS mocked opponent transports, frozen v2 vs current, public view, ledger and duplicate protection')
