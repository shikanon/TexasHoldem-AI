// The only inputs to the estimator are integer counts. Hold out later days
// and another operator, without attempting person-level de-duplication.
import {join,resolve} from 'node:path'
import {pathToFileURL} from 'node:url'
import {root,check,hashFile,read,freeze,sha} from '../wpk9/config.mjs'
import {version,positions,empty,total,parseModel,path,predict} from '../wpk9_imitation/frequencies.mjs'

const dir=join(root,'versions/wpk9-v2/phh')
const fields=['ps2_early','ps4_early','ps2_late','ps4_late','ftp25','ftp400']
const actions=r=>total(r.slice(0,3))
function context(key){
  const [legal,street,price,live,position]=key.split('/').map(Number)
  const call=[0,1,4,8][price]
  const row={street,call,pot:12,to_call:call,live:[2,4,8][live],position:positions[position],can_raise:!!(legal%2)}
  check(path(row).at(-1)===key,'bad public context')
  return row
}

function fit(groups){
  const counts={}
  for(const g of groups)for(const [key,x] of Object.entries(g.counts)){
    for(const node of path(context(key))){
      const s=counts[node]??=empty()
      x.forEach((a,i)=>s[i]+=a)
    }
  }
  const model={version,counts}
  parseModel(model)
  return model
}

export function assess(counts,table){
  const stats=()=>({brier:0,nll:0,hit:0,mean:[0,0,0]})
  let n=0,support=0,raises=0,sizeLoss=0
  const prior=stats(),conditional=stats(),observed=[0,0,0],distribution=[0,0,0,0]
  for(const [key,x] of Object.entries(counts)){
    const {probs,sizes,baseline}=predict(table,context(key))
    const m=actions(x)
    n+=m
    if(table.has(key))support+=m
    for(let i=0;i<3;++i)observed[i]+=x[i]
    raises+=x[2]
    for(let j=0;j<4;++j){
      sizeLoss-=x[3+j]*Math.log(Math.max(sizes[j],1e-15))
      distribution[j]+=x[j+3]
    }
    for(const [a,p] of [[prior,baseline],[conditional,probs]]){
      a.hit+=x[p.indexOf(Math.max(...p))]
      for(let j=0;j<3;++j){
        a.nll-=x[j]*Math.log(Math.max(p[j],1e-15))
        a.brier+=m*p[j]*p[j]+x[j]*(1-2*p[j])
        a.mean[j]+=p[j]*m
      }
    }
  }
  const finish=s=>({brier:s.brier/n,nll:s.nll/n,accuracy:s.hit/n,mean:s.mean.map(a=>a/n)})
  return {n,observed,support,distribution,size_nll:raises?sizeLoss/raises:null,
    prior:finish(prior),conditional:finish(conditional)}
}

export function summarize(data){
  const file=join(dir,'catalog.json')
  const cat=read(file)
  check(data.format==='wpk2-phh-counts-1'&&hashFile(file)===data.catalog&&
    sha(Object.keys(data.groups).sort())===sha(fields.slice().sort()),'PHH provenance')
  const item=k=>data.groups[k]
  const sent=g=>g.hands+total(Object.values(g.rejected))
  for(const [id,src] of Object.entries(data.sources)){
    const num=day=>total(Object.entries(src.sent_by_day).filter(([d])=>day(+d)).map(([,n])=>n))
    check(src.members===cat.sources[id].members.length&&src.read===total(Object.values(src.excluded))+num(()=>true),
      'incomplete archive')
    if(id==='ftp')check(num(()=>true)===sent(item('ftp25'))+sent(item('ftp400')),'FTP split')
    else check(num(d=>d<=9)===sent(item(id+'_early'))&&num(d=>d>9)===sent(item(id+'_late')),'time split')
  }
  const train=fields.slice(0,2),model=fit(train.map(item)),table=parseModel(model)
  const groups={}
  for(const id of fields){
    const g=item(id)
    fit([g])
    const n=total(Object.values(g.counts).map(actions))
    check(Number.isSafeInteger(n)&&n>=g.hands*8&&g.hands>0&&g.positions.length===9&&
      g.positions.every(([h,v,r])=>h===g.hands&&h>=v&&v>=r&&r>=0),'invalid positions')
    groups[id]={hands:g.hands,actions:n,
      vpip:total(g.positions.map(p=>p[1]))/(9*g.hands),
      pfr:total(g.positions.map(p=>p[2]))/(9*g.hands),
      validation:train.includes(id)?null:assess(g.counts,table)}
  }
  const subset=ids=>({hands:total(ids.map(k=>groups[k].hands)),actions:total(ids.map(k=>groups[k].actions))})
  const positionsTrain=Object.fromEntries(positions.map((pos,i)=>{
    const [h,v,r]=[0,1,2].map(j=>total(train.map(id=>item(id).positions[i][j])))
    return [pos,{hands:h,vpip:v/h,pfr:r/h}]
  }))
  const summary={format:'wpk2-phh-1',source:cat.doi,catalog:data.catalog,counts:sha(data),model:sha(model),
    files:total(Object.values(data.sources).map(s=>s.members)),read:total(Object.values(data.sources).map(s=>s.read)),
    all:subset(fields),training:subset(train),positions:positionsTrain,groups}
  return {model,summary}
}

if(process.argv[1]&&pathToFileURL(resolve(process.argv[1])).href===import.meta.url){
  const [mode,output]=process.argv.slice(2)
  check(['build','verify'].includes(mode)&&(mode==='verify'?!output:output),'fit.mjs build NEW_DIR | verify')
  const {model,summary}=summarize(read(join(dir,'counts.json')))
  for(const [k,v] of Object.entries({model,summary})){
    const path=join(output||dir,k+'.json')
    if(mode==='build')freeze(path,v)
    else check(sha(read(path))===sha(v),'changed '+k)
  }
  console.log(mode,summary.all,'fit',summary.training)
  for(const [k,v] of Object.entries(summary.groups))if(v.validation)
    console.log(k,v.validation.n,v.validation.prior.nll,v.validation.conditional.nll)
}
