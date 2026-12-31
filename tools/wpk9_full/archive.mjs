// v1 stores only a hand index, the number of eligible actions and their
// numeric, pre-decision features + first action labels. No roster or ledger.
import {DatabaseSync} from 'node:sqlite'
import {mkdirSync} from 'node:fs'
import {join} from 'node:path'
import {width} from '../wpk9_offline/train.mjs'

export function rows(frame){
  if(!(frame instanceof Float64Array)||frame.length%width||frame.length>9*width)
    throw Error('Invalid hand dimensions')
  for(let i=0;i<frame.length;i+=width){
    const paid=frame[i+1],raise=frame[i+2]
    if(![0,1,2].includes(frame[i])||!(0<=raise&&raise<=paid&&paid<=1))
      throw Error('Invalid public action')
    for(let j=i+3;j<i+width;j++)if(!(Math.abs(frame[j])<2))throw Error('Invalid predictor')
  }
  return frame.length/width
}
function range(db,first,last){
  const frames=[]
  for(const {id,n,data} of db.prepare('SELECT * FROM hands WHERE id BETWEEN ? AND ? ORDER BY id').iterate(first,last)){
    if(id!==first+frames.length||data.length!==n*width*8)throw Error('Invalid snapshot')
    const frame=new Float64Array(data.buffer.slice(data.byteOffset,data.byteOffset+data.byteLength))
    if(rows(frame)!==n)throw Error('Invalid hand')
    frames.push(frame)
  }
  if(frames.length!==last-first+1)throw Error('Incomplete snapshot')
  return frames
}
export function readSnapshot(file,through){
  const db=new DatabaseSync(file,{readOnly:true})
  try{return range(db,1,through)}finally{db.close()}
}
export function archive(directory){
  mkdirSync(directory,{recursive:true,mode:0o700})
  const file=join(directory,'public-v1.sqlite')
  // A separate SQLite handle owns the writer lease. Closing the process,
  // including an unclean exit, releases it without a stale PID or lockfile.
  const lease=new DatabaseSync(join(directory,'owner.sqlite'))
  let db
  function close(){db?.close();lease.close()}
  try{
    lease.exec('BEGIN IMMEDIATE')
    db=new DatabaseSync(file)
    db.exec('PRAGMA journal_mode=WAL; PRAGMA synchronous=FULL;'+
      'CREATE TABLE IF NOT EXISTS hands(id INTEGER PRIMARY KEY,n INTEGER NOT NULL,data BLOB NOT NULL);'+
      'CREATE TABLE IF NOT EXISTS saved(key TEXT PRIMARY KEY,value TEXT NOT NULL)')
    const write=db.prepare('INSERT INTO hands(id,n,data) VALUES (?,?,?)')
    const put=db.prepare('INSERT OR REPLACE INTO saved VALUES (?,?)')
    return {file,close,
      totals:()=>db.prepare('SELECT COUNT(*) hands,COALESCE(SUM(n),0) opportunities FROM hands').get(),
      get:key=>JSON.parse(db.prepare('SELECT value FROM saved WHERE key=?').get(key)?.value??'null'),
      set:(key,value)=>put.run(key,JSON.stringify(value)),
      range:(first,last)=>range(db,first,last),
      insert:(id,frame)=>write.run(id,rows(frame),Buffer.from(frame.buffer,frame.byteOffset,frame.byteLength)),
      transaction(fn){
        db.exec('BEGIN IMMEDIATE')
        try{fn();db.exec('COMMIT')}
        catch(e){db.exec('ROLLBACK');throw e}
      }}
  }catch(e){close();throw e}
}
