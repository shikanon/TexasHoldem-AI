// Local Trainer only. Persist the intent before publishing its one-use ID.
// No API that retries, deletes or silently clears an uncertain submission.
import {DatabaseSync} from 'node:sqlite'
import {closeSync,constants,lstatSync,mkdirSync,openSync} from 'node:fs'
import {dirname,resolve} from 'node:path'
import {createHash,randomUUID} from 'node:crypto'

const app=0x56504a31
const check=(ok,reason)=>{if(!ok) throw Error('Journal: '+reason)}
const text=x=>typeof x==='string'&&x.length<=1024&&!!x.trim()
const number=(x,min=0,max=2147483647)=>Number.isSafeInteger(x)&&x>=min&&x<=max
const digest=x=>createHash('sha256').update(x).digest('hex')
const kinds=new Set(['observe','bind','decision','prepare','submit','verify','committed','confirm',
  'unknown','ack','hold','skip','cancel','error','stop','timeout','abort','fault','complete','start',
  'rejected','reject','lost_focus','guard','armed','unarmed','stale','pause','terminal','settlement',
  'mismatch','no_receipt','expired','replay','engine','book','ponder','history','public_history',
  'visible_history','public_action','visible_action','action_log','settled','next_turn','showdown'])
const code=x=>typeof x==='string'&&kinds.has(x)?x:'other'

function redacted(detail) {
  if(!detail||typeof detail!=='object'||Array.isArray(detail)) return JSON.stringify({code:code(detail)})
  const clean={}
  for(const k of ['turn','seat','street','call','amount','pot','min','max','ms','decision_ms',
    'observe_ms','capture_ms','submit_ms','verify_ms','elapsed_ms','frames','attempts'])
    if(Object.hasOwn(detail,k)&&number(detail[k])) clean[k]=detail[k]
  for(const k of ['code','reason','source','phase','kind'])
    if(Object.hasOwn(detail,k)) clean[k]=code(detail[k])
  return JSON.stringify(clean)
}

const schema=`
  CREATE TABLE intents(
    id TEXT PRIMARY KEY NOT NULL, run_hash TEXT NOT NULL, room_hash TEXT NOT NULL,
    hand INTEGER NOT NULL, turn INTEGER NOT NULL, seat INTEGER NOT NULL,
    action TEXT NOT NULL, amount INTEGER, state_hash TEXT NOT NULL,
    status TEXT NOT NULL CHECK(status IN ('reserved','confirmed','unknown')),
    created_ms INTEGER NOT NULL, finished_ms INTEGER, evidence TEXT, reason TEXT, ms INTEGER,
    UNIQUE(run_hash,room_hash,hand,turn,seat)
  ) STRICT;
  CREATE UNIQUE INDEX one_pending ON intents((1)) WHERE status!='confirmed';
  CREATE TABLE notes(
    run_hash TEXT NOT NULL, room_hash TEXT NOT NULL, hand INTEGER NOT NULL,
    kind TEXT NOT NULL, detail TEXT NOT NULL, created_ms INTEGER NOT NULL
  ) STRICT;
  PRAGMA application_id=${app};
  PRAGMA user_version=1;
`

export class Journal {
  #db
  #path
  #identity
  #run
  #room
  #pending
  #locked=false
  constructor(path,{run,room}={}) {
    check(text(path)&&path!==':memory:'&&!path.startsWith('file:')&&text(run)&&text(room),'invalid configuration')
    this.#path=resolve(path)
    this.#run=digest(run)
    this.#room=digest(room)
    try {
      mkdirSync(dirname(this.#path),{recursive:true,mode:0o700})
      try {closeSync(openSync(this.#path,constants.O_CREAT|constants.O_EXCL|constants.O_WRONLY,0o600))}
      catch(e){if(e.code!=='EEXIST') throw e}
      const file=lstatSync(this.#path)
      check(file.isFile()&&file.nlink===1&&!(file.mode&0o077)&&file.uid===process.getuid(),
        'need a private database file')
      this.#identity=file
      const db=this.#db=new DatabaseSync(this.#path,{allowExtension:false,timeout:750})
      db.enableDefensive(true)
      db.exec('PRAGMA trusted_schema=OFF; PRAGMA synchronous=FULL; PRAGMA fullfsync=ON; PRAGMA temp_store=MEMORY;')
      this.#write(()=>{
        const {application_id}=db.prepare('PRAGMA application_id').get()
        const {user_version}=db.prepare('PRAGMA user_version').get()
        if(!application_id&&!user_version&&!db.prepare('SELECT 1 FROM sqlite_schema LIMIT 1').get())
          db.exec(schema)
        else check(application_id===app&&user_version===1,'unrecognized database')
        check(db.prepare('PRAGMA quick_check(1)').get().quick_check==='ok','integrity check failed')
        this.#available()
      })
    } catch(e) {
      this.close()
      if(e.message?.startsWith('Journal: ')) throw e
      throw Error('Journal: cannot open durable database')
    }
  }
  #write(fn) {
    const db=this.#db
    check(db,'closed')
    try {
      const file=lstatSync(this.#path)
      check(file.dev===this.#identity.dev&&file.ino===this.#identity.ino&&file.nlink===1&&
        !(file.mode&0o077),'database changed')
      db.exec('BEGIN IMMEDIATE')
      fn()
      db.exec('COMMIT')
    } catch(e) {
      if(db.isTransaction) {
        try {db.exec('ROLLBACK')} catch {this.#locked=true}
      }
      if(e.message?.startsWith('Journal: ')) throw e
      this.#locked=true
      throw Error('Journal: durable write failed')
    }
  }
  #available() {
    check(!this.#locked&&!this.#pending&&!this.#db.prepare(
      "SELECT 1 FROM intents WHERE status!='confirmed' LIMIT 1").get(),'unresolved intent')
  }
  reserve({hand,turn,seat,action,hash,amount}={}) {
    check(number(hand,1)&&number(turn)&&number(seat,0,8)&&typeof hash==='string'&&
      /^[0-9a-fA-F]{64}$/.test(hash)&&typeof action==='string'&&/^(?:f|x|c|r[1-9][0-9]{0,9})$/.test(action),
      'invalid intent')
    if(action.startsWith('r')) {
      const target=Number(action.slice(1))
      check(number(target,1)&&(amount===undefined||amount===target),'invalid raise target')
      amount=target
    } else if(action==='c') check(amount===undefined||number(amount,1),'invalid call')
    else check(amount===undefined||amount===0,'invalid passive amount')
    const key=[this.#run,this.#room,hand,turn,seat]
    const id=randomUUID()
    this.#write(()=>{
      this.#available()
      const exists=this.#db.prepare('SELECT 1 FROM intents WHERE run_hash=? AND room_hash=? AND hand=? AND turn=? AND seat=?')
      check(!exists.get(...key),'duplicate turn')
      this.#db.prepare(`INSERT INTO intents
        (id,run_hash,room_hash,hand,turn,seat,action,amount,state_hash,status,created_ms)
        VALUES(?,?,?,?,?,?,?,?,?,'reserved',?)`).run(id,...key,action,amount??null,hash.toLowerCase(),Date.now())
    })
    this.#pending=id
    return id
  }
  #resolve(id,status,evidence,ms,reason) {
    check(!this.#locked&&typeof id==='string'&&this.#pending===id,'inactive intent')
    this.#write(()=>{
      const result=this.#db.prepare(`UPDATE intents SET status=?,finished_ms=?,evidence=?,ms=?,reason=?
        WHERE id=? AND run_hash=? AND room_hash=? AND status='reserved'`)
        .run(status,Date.now(),evidence,ms,reason,id,this.#run,this.#room)
      check(result.changes===1,'inactive intent')
    })
    this.#pending=undefined
    if(status==='unknown') this.#locked=true
  }
  confirm(id,{evidence,ms}={}) {
    check(text(evidence)&&number(ms),'invalid confirmation')
    this.#resolve(id,'confirmed',code(evidence),ms,null)
  }
  unknown(id,reason) {
    this.#resolve(id,'unknown',null,null,code(reason))
  }
  note({hand=0,kind,detail}={}) {
    check(number(hand),'invalid hand')
    const body=redacted(detail)
    this.#write(()=>this.#db.prepare('INSERT INTO notes VALUES(?,?,?,?,?,?)')
      .run(this.#run,this.#room,hand,code(kind),body,Date.now()))
  }
  close() {
    this.#db?.close()
    this.#db=undefined
  }
}
