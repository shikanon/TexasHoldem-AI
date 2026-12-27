// No browser or production data. Force a process crash *without* a close().
import assert from 'node:assert/strict'
import {spawnSync} from 'node:child_process'
import {DatabaseSync} from 'node:sqlite'
import {mkdtempSync,readFileSync,rmSync,statSync,symlinkSync,writeFileSync} from 'node:fs'
import {tmpdir} from 'node:os'
import {join} from 'node:path'
import {Journal} from '../vision/journal.mjs'

const tmp=mkdtempSync(join(tmpdir(),'vision-journal-'))
const path=join(tmp,'sub','log.db')
const secret='AsKd-Alice-raw-privacy-test'
const room={run:'run-'+secret,room:'trainer-'+secret}
const intent={hand:1,turn:0,seat:0,action:'r26',hash:'ab'.repeat(32)}
const ack={evidence:'visible_action',ms:108}
const read=(file,sql)=>{
  const db=new DatabaseSync(file,{readOnly:true})
  try {return db.prepare(sql).all().map(row=>({...row}))} finally {db.close()}
}
try {
  assert.throws(()=>new Journal(':memory:',room))
  assert.throws(()=>new Journal(path,{room:room.room}))
  const j=new Journal(path,room)
  const concurrent=new Journal(path,room)
  try {
    assert.equal(statSync(path).mode&0o777,0o600)
    for(const bad of [{hand:0},{turn:-1},{seat:9},{hash:secret},{action:secret},{action:'r0'},
      {action:'r2147483648'},{action:'r018'},{action:'r27',amount:79},{action:'x',amount:1}])
      assert.throws(()=>j.reserve({...intent,...bad}))
    const id=j.reserve({...intent,hand_cards:secret,reason:secret})
    assert.match(id,/^[a-f0-9-]{36}$/)
    // The ID must be recoverable via a *different* reader before commit to UI.
    assert.deepEqual(read(path,'SELECT id,status,action,amount FROM intents'),
      [{id,status:'reserved',action:'r26',amount:26}])
    assert.throws(()=>j.reserve({...intent,turn:1}),/unresolved/)
    assert.throws(()=>concurrent.reserve({...intent,turn:1}),/unresolved/)
    assert.throws(()=>concurrent.confirm(id,ack),/inactive/)
    assert.throws(()=>new Journal(path,{run:'newrun',room:'other'}),/unresolved/)
    assert.throws(()=>j.confirm('wrong-id',ack),/inactive/)
    assert.throws(()=>j.confirm(id,{...ack,evidence:''}))
    assert.throws(()=>j.confirm(id,{...ack,ms:0.25}))
    j.confirm(id,ack)
    assert.throws(()=>j.confirm(id,ack),/inactive/)
    assert.throws(()=>j.unknown(id,'late'),/inactive/)
    assert.throws(()=>concurrent.reserve({...intent,hash:'0'.repeat(64),action:'c'}),/duplicate/)
    const other=concurrent.reserve({...intent,hand:2,action:'c',amount:6})
    concurrent.confirm(other,{ms:0,evidence:secret})
    j.note({hand:1,kind:'decision',detail:{call:6,ms:207,pot:36,source:'engine',
      unexpected:secret,stack:[secret],alias:secret,reason:secret,amount:secret}})
    j.note({hand:1,kind:secret,detail:secret})
    assert.deepEqual(read(path,'SELECT status,evidence,ms,amount FROM intents ORDER BY hand'),
      [{status:'confirmed',evidence:'visible_action',ms:108,amount:26},
        {status:'confirmed',evidence:'other',ms:0,amount:6}])
    const notes=read(path,'SELECT kind,detail FROM notes ORDER BY rowid')
    assert.equal(notes[0].kind,'decision')
    assert.deepEqual(JSON.parse(notes[0].detail),{call:6,ms:207,pot:36,source:'engine',reason:'other'})
    assert.equal(notes[1].kind,'other')
  } finally {j.close();concurrent.close()}
  assert.throws(()=>j.reserve(intent),/closed/)
  const resumed=new Journal(path,room)
  try {
    assert.throws(()=>resumed.reserve(intent),/duplicate/)
    const pending=resumed.reserve({...intent,seat:2,action:'f'})
    resumed.unknown(pending,secret)
    assert.throws(()=>resumed.confirm(pending,ack),/inactive/)
    assert.throws(()=>resumed.reserve({...intent,seat:5}),/unresolved/)
    resumed.note({hand:1,kind:'abort',detail:'lost_focus'})
  } finally {resumed.close()}
  assert.equal(read(path,"SELECT COUNT(*) AS n FROM intents WHERE status='unknown'")[0].n,1)
  assert.throws(()=>new Journal(path,room),/unresolved/)
  assert.equal(readFileSync(path).includes(Buffer.from(secret)),false)

  const crashPath=join(tmp,'crash.db')
  const url=new URL('../vision/journal.mjs',import.meta.url)
  const {status,signal}=spawnSync(process.execPath,['--input-type=module','-e',`
    import {Journal} from ${JSON.stringify(url.href)}
    const j=new Journal(${JSON.stringify(crashPath)},${JSON.stringify(room)})
    j.reserve(${JSON.stringify(intent)})
    process.kill(process.pid,'SIGKILL')
  `],{timeout:5000})
  assert.equal(status,null)
  assert.equal(signal,'SIGKILL')
  assert.throws(()=>new Journal(crashPath,room),/unresolved/)
  assert.deepEqual(read(crashPath,'SELECT status FROM intents'),[{status:'reserved'}])

  const alien=join(tmp,'unrelated.db')
  writeFileSync(alien,'',{mode:0o600})
  const db=new DatabaseSync(alien)
  db.exec('CREATE TABLE other(id INTEGER PRIMARY KEY)')
  db.close()
  assert.throws(()=>new Journal(alien,room),/unrecognized/)
  assert.deepEqual(read(alien,'SELECT name FROM sqlite_schema'),[{name:'other'}])
  symlinkSync(alien,join(tmp,'link'))
  assert.throws(()=>new Journal(join(tmp,'link'),room),/private/)
  console.log('vision journal: durable reserve, concurrency, receipt, lockout, redaction and crash recovery passed')
} finally {rmSync(tmp,{recursive:true,force:true})}
