// Whole hands are the unit of the temporal split. At inference row[0] is
// never read. Only the online prior, expert weights and position are used.
// A leaf adjusts log(call / fold) and log(raise / fold) on the same row.
const width=13,features=11,bins=32,depth=2
const rounds=[1,3,6,12,20],rate=.22,ridge=6,minGain=8,maxStep=.18,cap=Math.log(2)
const check=(ok,message)=>{if(!ok)throw Error(message)}
const clip=(x,k)=>Math.max(-k,Math.min(k,x))
const unit=x=>Number.isFinite(x)&&x>=0&&x<=1
const log=x=>Math.log(Math.max(1e-12,x))

function validateFeatures(row,k){
  const p=row[k+1],r=row[k+2]
  check(unit(p)&&unit(r)&&p>=r,'invalid online probabilities')
  for(let j=k+3;j<k+width;j++)check(Number.isFinite(row[j])&&Math.abs(row[j])<2,'invalid public feature')
}
// Fixed bins make the prefix independent of the feature distribution in
// the future window. More resolution near zero helps with rare actions.
function encode(row,k,x,b){
  const p=row[k+1],r=row[k+2]
  const bucket=t=>Math.min(bins-1,Math.floor(bins*Math.sqrt(Math.max(0,t))))
  x[b]=bucket(p)
  x[b+1]=bucket(r)
  x[b+2]=bucket(p-r)
  x[b+3]=bucket(row[k+6]+.25)
  x[b+4]=bucket(.25-row[k+6]-row[k+7]-row[k+8])
  x[b+5]=bucket(row[k+7]+.25)
  x[b+6]=bucket(row[k+8]+.25)
  for(let j=0;j<4;j++)x[b+7+j]=+(row[k+9+j]>.5)
}
function dataset(frames,split){
  let n=0,seen=0
  for(let i=0;i<frames.length;i++){
    const row=frames[i]
    check(row instanceof Float64Array&&row.length%width===0&&row.length<=width*9,'invalid hand')
    n+=row.length/width
    if(i<split)seen=n
  }
  const x=new Uint8Array(n*features),y=new Uint8Array(n),prior=new Float64Array(3*n)
  let i=0
  for(const row of frames)for(let k=0;k<row.length;k+=width,i++){
    validateFeatures(row,k)
    check(Number.isInteger(row[k])&&row[k]>=0&&row[k]<=2,'invalid action')
    y[i]=row[k]
    prior[3*i]=1-row[k+1]
    prior[3*i+1]=row[k+1]-row[k+2]
    prior[3*i+2]=row[k+2]
    encode(row,k,x,i*features)
  }
  return {x,y,prior,n,seen}
}

// Node feature histogram: count, two negative gradients, two diagonal
// Hessian entries and the negated cross term. Invert the full 2x2 Hessian
// with an L2 penalty. This keeps the two non-fold classes coupled.
function score(a,b,h,k,c){
  const d=(h+ridge)*(k+ridge)-c*c
  return ((k+ridge)*a*a+(h+ridge)*b*b+2*c*a*b)/d
}
function grow(data,probs,ids,lo,hi,level,hist,minRows){
  const {x,y}=data
  const split=level<depth&&hi-lo>=2*minRows
  if(split)hist.fill(0)
  let a=0,b=0,h=0,k=0,c=0
  for(let i=lo;i<hi;i++){
    const r=ids[i],p=probs[2*r],q=probs[2*r+1]
    const u=+(y[r]===1)-p,v=+(y[r]===2)-q,f=p*(1-p),g=q*(1-q),w=p*q
    a+=u;b+=v;h+=f;k+=g;c+=w
    if(split)for(let j=0;j<features;j++){
      const off=(j*bins+x[features*r+j])*6
      hist[off]++;hist[off+1]+=u;hist[off+2]+=v
      hist[off+3]+=f;hist[off+4]+=g;hist[off+5]+=w
    }
  }
  let best=score(a,b,h,k,c)+minGain,feature=-1,cut=-1
  if(split)for(let j=0;j<features;j++){
    let count=0,A=0,B=0,H=0,K=0,C=0
    for(let t=0;t<(j<7?bins-1:1);t++){
      const o=(j*bins+t)*6
      if(!hist[o])continue
      count+=hist[o]
      if(hi-lo-count<minRows)break
      A+=hist[o+1];B+=hist[o+2];H+=hist[o+3];K+=hist[o+4];C+=hist[o+5]
      if(count<minRows)continue
      const gain=score(A,B,H,K,C)+score(a-A,b-B,h-H,k-K,c-C)
      if(gain>best){best=gain;feature=j;cut=t}
    }
  }
  if(feature===-1){
    const d=(h+ridge)*(k+ridge)-c*c
    return [clip(rate*((k+ridge)*a+c*b)/d,maxStep),clip(rate*((h+ridge)*b+c*a)/d,maxStep)]
  }
  let mid=lo
  for(let i=lo;i<hi;i++)if(x[ids[i]*features+feature]<=cut){
    const id=ids[mid];ids[mid++]=ids[i];ids[i]=id
  }
  return [feature,cut,grow(data,probs,ids,lo,mid,level+1,hist,minRows),
    grow(data,probs,ids,mid,hi,level+1,hist,minRows)]
}
function leaf(tree,x,start){
  while(tree.length===4)tree=tree[x[start+tree[0]]<=tree[1]?2:3]
  return tree
}

function train(data,n,length,validate){
  const {prior,x,y}=data,total=validate?data.n:n
  const logits=new Float64Array(2*total),probs=new Float64Array(2*n)
  const ids=new Uint32Array(n),hist=new Float64Array(features*bins*6)
  const minRows=Math.max(24,Math.floor(Math.sqrt(n)/2))
  const trees=[],scores=[]
  for(let i=0;i<n;i++){
    ids[i]=i
    probs[2*i]=prior[3*i+1];probs[2*i+1]=prior[3*i+2]
  }
  for(let r=1;r<=length;r++){
    const tree=grow(data,probs,ids,0,n,0,hist,minRows)
    trees.push(tree)
    const assess=validate&&rounds.includes(r)
    let loss=0
    for(let i=0;i<total;i++){
      const step=leaf(tree,x,i*features)
      const a=logits[2*i]=clip(logits[2*i]+step[0],cap)
      const b=logits[2*i+1]=clip(logits[2*i+1]+step[1],cap)
      if(i>=n&&!assess)continue
      const f=prior[3*i],u=prior[3*i+1]*Math.exp(a),v=prior[3*i+2]*Math.exp(b)
      const z=f+u+v
      if(i<n){probs[2*i]=u/z;probs[2*i+1]=v/z}
      else loss-=log((y[i]===0?f:y[i]===1?u:v)/z)
    }
    if(assess)scores.push({rounds:r,loss:loss/(total-n)})
  }
  return {trees,scores}
}

function validTree(t,d){
  if(!Array.isArray(t)||Object.keys(t).length!==t.length)return false
  if(t.length===2)return Number.isFinite(t[0])&&Math.abs(t[0])<=maxStep&&
    Number.isFinite(t[1])&&Math.abs(t[1])<=maxStep
  return t.length===4&&d<depth&&Number.isInteger(t[0])&&t[0]>=0&&t[0]<features&&
    Number.isInteger(t[1])&&t[1]>=0&&t[1]<(t[0]<7?bins-1:1)&&
    validTree(t[2],d+1)&&validTree(t[3],d+1)
}
export function validModel(m){
  if(!m||typeof m!=='object'||Object.getPrototypeOf(m)!==Object.prototype||
    Object.keys(m).length!==3||m.type!=='gbdt'||m.version!==1||
    !Array.isArray(m.trees)||!rounds.includes(m.trees.length)||
    Object.keys(m.trees).length!==m.trees.length)return false
  for(let i=0;i<m.trees.length;i++)if(!validTree(m.trees[i],0))return false
  return true
}
export function predict(model,row){
  check((row instanceof Float64Array||Array.isArray(row))&&row.length>=width,'invalid prediction row')
  validateFeatures(row,0)
  const paid=row[1],raise=row[2]
  if(model==null)return {paid,raise}
  check(validModel(model),'invalid tree model')
  const x=new Uint8Array(features)
  encode(row,0,x,0)
  let a=0,b=0
  for(const tree of model.trees){
    const step=leaf(tree,x,0)
    a=clip(a+step[0],cap);b=clip(b+step[1],cap)
  }
  const u=(paid-raise)*Math.exp(a),v=raise*Math.exp(b),z=1-paid+u+v
  return {paid:Math.min(1,(u+v)/z),raise:v/z}
}

export function fit(frames){
  check(Array.isArray(frames),'expected chronological hands')
  const trainHands=Math.floor(frames.length*.8)
  const data=dataset(frames,trainHands),{n,seen,y,prior}=data,holdRows=n-seen
  let baseline=0
  for(let i=seen;i<n;i++)baseline-=log(prior[3*i+y[i]])
  if(holdRows)baseline/=holdRows
  // Early stopping sees a contiguous future suffix, never a random row
  // split. The provisional trees and optimizer state are discarded.
  const scores=seen&&holdRows?train(data,seen,rounds.at(-1),true).scores:[{loss:baseline,rounds:1}]
  const best=scores.reduce((a,b)=>b.loss<a.loss?b:a)
  const model={type:'gbdt',version:1,trees:train(data,n,best.rounds,false).trees}
  check(validModel(model),'nonfinite fit')
  return {model,fitHands:frames.length,fitRows:n,validation:{
    trainHands,trainRows:seen,holdHands:frames.length-trainHands,holdRows,
    loss:best.loss,baseline,rounds:best.rounds,scores}}
}
