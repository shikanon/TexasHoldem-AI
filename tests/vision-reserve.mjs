// Real calibrated frames, local solver and SQLite. No browser or input driver.
import assert from 'node:assert/strict'
import {DatabaseSync} from 'node:sqlite'
import {mkdtempSync,readFileSync,rmSync} from 'node:fs'
import {tmpdir} from 'node:os'
import {join} from 'node:path'
import {setTimeout as wait} from 'node:timers/promises'
import {Agent} from '../vision/agent.mjs'
import {Journal} from '../vision/journal.mjs'
const now=()=>performance.timeOrigin+performance.now()
export async function testReserve(directory){
  const dir=mkdtempSync(join(tmpdir(),'holdem-transaction-'))
  try {
    const read=filename=>readFileSync(join(directory,filename))
    const recorded=JSON.parse(read('report.json'))
    for(const kind of ['delayed','expired','different']){
      const cfg={room:'test',run:kind,mode:'flop_only',hero:0,ante:3,depthBB:100,
        database:join(dir,kind+'.sqlite'),badge:recorded.badge,allowInput:true,
        policy:recorded.policy,allowAllIn:false,maxChips:600}
      const agent=new Agent(cfg,read('palette.png'))
      const packet=(i,delay=0)=>({at:now()-delay,captured:now()-delay,submittedAt:null,
        png:read(String(i).padStart(6,'0')+'.png')})
      try{
        for(let i=1;i<8;i++)assert.equal((await agent.process(packet(i))).type,'advance')
        const result=await agent.process(packet(8))
        assert.equal(result.type,'verify')
        assert.equal(result.proposal.action,'r87')
        assert.throws(()=>agent.reserve('invalid'))
        assert.equal(agent.reserve(result.proposal.hash).type,'reserved')
        assert.throws(()=>agent.reserve(result.proposal.hash))
        if(kind==='delayed'){
          await wait(190)
          const fresh=await agent.process(packet(9))
          assert.equal(fresh.command.role,'openRaise')
          assert.equal(fresh.command.final,false)
        }else if(kind==='expired')await assert.rejects(agent.process(packet(9,170)),/stale frame/)
        else await assert.rejects(agent.process(packet(7)),/insufficient time|invalid choice|changed/)
      }finally{agent.close()}
      const db=new DatabaseSync(cfg.database,{readOnly:true})
      try{
        const rows=db.prepare('select status from intents').all()
        assert.deepEqual(rows.map(r=>r.status),['unknown'])
      }finally{db.close()}
      assert.throws(()=>new Journal(cfg.database,cfg))
    }
  }finally{rmSync(dir,{recursive:true,force:true})}
}
if(import.meta.main)await testReserve(process.argv[2])
