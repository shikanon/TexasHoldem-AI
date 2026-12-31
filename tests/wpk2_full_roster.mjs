import assert from 'node:assert/strict'
import {mkdtempSync,rmSync,readdirSync,readFileSync} from 'node:fs'
import {tmpdir} from 'node:os'
import {join} from 'node:path'
import {Worker} from '../tools/wepoker9_worker.mjs'
import {fullLineup} from '../tools/wpk9_full/controller.mjs'
import {archive} from '../tools/wpk9_full/archive.mjs'
import {example} from '../tools/wpk9_offline/train.mjs'
import {OnlineFilter} from '../tools/wpk9_recalibrated/mixture.mjs'

const directory=mkdtempSync(join(tmpdir(),'wpk-full-roster-'))
const reader=new Worker({binary:'build/wpk2_public'})
const vacant=Array(9).fill(null),key='stored-player-canary'
const first=vacant.with(2,key),moved=vacant.with(4,key),duplicate=moved.with(2,key)
let table,db
try{
  const receipt=await reader.request({op:'complete',button:8,stack:Array(9).fill(600),
    actions:[[2,'r30'],...[3,4,5,6,7,8,0,1].map(i=>[i,'f'])]})
  table=fullLineup({directory,roster:first})
  const settle=(sequence,roster)=>table.complete({...receipt,sequence},roster)
  assert.throws(()=>settle(2,moved))
  assert.throws(()=>settle(1,[]))
  assert.equal(table.status().hands,0)
  settle(1,moved)
  assert.throws(()=>settle(1,first))
  assert.equal(table.profiles(0)[4].hands,1)
  assert.equal(table.profiles(0)[2].hands,0)
  settle(2,duplicate)
  settle(3,first)
  assert.equal(table.status().hands,3)
  assert.equal(table.status().opportunities,2)
  table.close()
  table=fullLineup({directory,roster:first})
  assert.equal(table.profiles(0)[2].hands,0)
  settle(1,first)
  assert.equal(table.status().hands,4)
  assert.equal(table.status().opportunities,3)
  table.close()
  db=archive(directory)
  const frames=db.range(1,4),player=new OnlineFilter()
  assert.deepEqual([...frames[0]],example(player.forecast(1),3,2))
  player.update(1,7)
  assert.deepEqual([...frames[1]],example(player.forecast(2),5,0))
  assert.equal(frames[2].length,0)
  assert.deepEqual(frames[3],frames[0])
  for(const entry of readdirSync(directory))assert.ok(!readFileSync(join(directory,entry)).includes(key))
  console.log('PASS public-only features, seat migration, ambiguous identities, duplicate settlement and restart')
}finally{
  reader.close()
  table?.close()
  db?.close()
  rmSync(directory,{recursive:true,force:true})
}
