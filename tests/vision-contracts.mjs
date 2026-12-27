import {spawnSync} from 'node:child_process'
import {readFileSync} from 'node:fs'
import assert from 'node:assert/strict'
const {replay,decision}=JSON.parse(readFileSync(new URL('../docs/texasholdem-vision/engine-fixtures.json',import.meta.url)))
for(const [cmd,examples] of [['build/wepoker9_replay',replay],['build/wepoker9',decision]]){
  const rows=Object.entries(examples)
  const input=rows.map(([,r])=>JSON.stringify(r.input)+'\n').join('')
  const {status,stdout,stderr}=spawnSync(cmd,[],{input,encoding:'utf8',timeout:10000})
  assert.equal(status,0,stderr)
  const actual=stdout.trim().split('\n').map(s=>JSON.parse(s))
  assert.equal(actual.length,rows.length)
  rows.forEach(([name,{output}],i)=>assert.deepEqual(actual[i],output,name))
}
console.log('vision public replay and decision JSONL fixtures passed:',Object.keys(replay).length+Object.keys(decision).length)
