// Selection sees the completed development record only. Timing values
// do not participate in the criterion or the portable selection digest.
import {readFileSync,writeFileSync} from 'node:fs'
import {join} from 'node:path'
import {pathToFileURL} from 'node:url'
import {check,root,read,name,sha} from '../wpk9/config.mjs'
import {score} from '../wpk9_hybrid/score.mjs'
export function select(plan,scores){
  const c=plan.config
  check(c.phase==='pilot'&&plan.extension.stage==='dev'&&c.seed===87934125&&
    c.hands===200&&c.switch_at===80&&c.rotations===1&&c.blocks===8,'unexpected pilot')
  const values={}
  for(const id of ['direct','reserve']){
    const post=scores.post.arms[id],all=scores.all.arms[id]
    values[id]=.6*post.bb100+.4*all.bb100-.05*post.es5LossBB*100/(c.hands-c.switch_at)
  }
  return {stage:'locked',mode:values.direct>=values.reserve?'direct':'reserve',
    development:sha(plan),values}
}
if(import.meta.url===pathToFileURL(process.argv[1]).href){
  const folder=process.argv[2]
  check(name(folder),'provide a completed pilot')
  const dir=join(root,'.local/wpk2',folder)
  const plan=read(join(dir,'plan.json')),result=read(join(dir,'result.json'))
  check(result.planHash===sha(plan)&&result.verified===25600&&
    sha(score(dir,plan))===sha(result.scores),'incomplete pilot')
  const winner=select(plan,result.scores),file=new URL('./selection.json',import.meta.url)
  const current=JSON.parse(readFileSync(file))
  if(current.stage==='locked')check(sha(winner)===sha(current),'another study already frozen')
  else writeFileSync(file,JSON.stringify(winner,null,2)+'\n')
  console.log(winner)
}
