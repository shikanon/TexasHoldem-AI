// Synthetic wall-clock measurements, including serialization and pipe time.
// These are stress probes, separate from natural decision frequencies.
import {readFileSync,writeFileSync} from 'node:fs'
import {NinePlayer,rules} from './engine.mjs'

const [dest,rounds='60']=process.argv.slice(2)
if(!dest||!Number.isInteger(+rounds)||+rounds<2||+rounds>10000)throw Error('bench.mjs NEW_RESULT.json [rounds]')
const [pre,flop,turn,riv,jam]=readFileSync('versions/wpk9-v2/examples/public.jsonl','utf8')
  .trim().split('\n').map(x=>JSON.parse(x))
const quantile=(s,p)=>s[Math.ceil(p*s.length)-1]
function summary(samples){
  const s=samples.slice().sort((a,b)=>a-b)
  return {n:s.length,p50:quantile(s,.50),p95:quantile(s,.95),p99:quantile(s,.99),
    max:s.at(-1),over100:s.filter(v=>v>=100).length,over3000:s.filter(v=>v>=3000).length}
}
const out={rounds:+rounds,node:process.version,platform:process.platform,arch:process.arch,rooms:[]}
for(let id=0;id<6;++id){
  const times={}
  const player=new NinePlayer(id)
  const failed=[]
  const run=async (name,q,legal)=>{
    const start=performance.now()
    const reply=await player.decide(q,legal)
    const duration=performance.now()-start
    if(reply.fallback||reply.limited)failed.push({name,duration,reason:reply.fallback??'limit'})
    times[name]??=[]
    times[name].push(duration)
  }
  try{
    const defaults=rules[id],max=id<3?597:594
    const open={call:6,raise:true,min:12,max}
    await run('cold',{...pre,...defaults},open)
    for(let i=0;i<+rounds;++i){
      const base={...defaults,seed:(13983+791329*i)%2147483648}
      const hole=['AcKd','2h2s','As9s','6c7c','9d9c','8hJh'][i%6]
      const ending=q=>({...q,...base,hole:hole==='8hJh'?'8hJd':hole,
        actions:[...q.actions.slice(0,-1),[1,'r'+(max-60)]]})
      await run('open',{...pre,...base,hole},open)
      await run('flop',{...flop,...base,hole},{call:42,raise:true,min:84,max:max-18})
      await run('turnJam',ending(turn),{call:max-60,raise:false})
      await run('riverBet',{...riv,...base,hole:hole==='8hJh'?'8hJd':hole},
        {call:62,raise:true,min:124,max:max-60})
      await run('riverJam',ending(jam),{call:max-60,raise:false})
    }
  }finally{player.close()}
  const stats=Object.fromEntries(Object.entries(times).map(([k,v])=>[k,summary(v)]))
  out.rooms.push({id,stats,failed})
}
writeFileSync(dest,JSON.stringify(out,null,2)+'\n',{flag:'wx'})
const rows=out.rooms.flatMap(x=>Object.values(x.stats))
console.log({total:rows.reduce((n,r)=>n+r.n,0),max:Math.max(...rows.map(x=>x.max)),failures:out.rooms.flatMap(x=>x.failed).length})
if(out.rooms.some(x=>x.failed.length)||rows.some(x=>x.over3000))process.exitCode=1
