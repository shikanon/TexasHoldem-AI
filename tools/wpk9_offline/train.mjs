// A small shared multinomial calibration head over the frozen online
// forecaster. Every row uses only information available BEFORE its hand.
// Storage format: [first action class, paid, raise, 10 covariates].
export const dimensions=10,width=3+dimensions,epochs=16,ridge=12,maximum=5000
const check=(ok,msg)=>{if(!ok)throw Error(msg)}
const valid=x=>Number.isFinite(x)&&x>=0&&x<=1
export function example({paid,raise,weights},position,y=-1){
  check(valid(paid)&&valid(raise)&&raise<=paid&&weights.length===4&&weights.every(valid)&&
    Number.isInteger(position)&&position>=0&&position<9,'invalid public features')
  // Only relative position is supplied. Neither seat ID nor player ID is
  // an input. Keep three of the four redundant mixture weights.
  return [y,paid,raise,1,2*paid-.7,2*raise-.42,weights[0]-.25,weights[2]-.25,weights[3]-.25,
    +(position===1),+(position===2),+(position===0||position>=7),+(position>=3&&position<=4)]
}
export function validModel(beta){
  return Array.isArray(beta)&&beta.length===2*dimensions&&beta.every(x=>Number.isFinite(x)&&Math.abs(x)<=30)
}
const limit=x=>Math.max(-30,Math.min(30,x))
// Output includes the anchor in the mixture. The relative odds update of
// either non-fold class against fold/check is capped before blending.
function probabilities(beta,row,k,fit=false){
  const p=row[k+1],r=row[k+2]
  if(!beta)return [1-p,p-r,r]
  let a=0,b=0
  for(let j=0;j<dimensions;j++){
    const x=row[k+3+j]
    a+=x*beta[j];b+=x*beta[j+dimensions]
  }
  const factor=z=>fit?Math.exp(limit(z)):Math.min(2,Math.max(.5,Math.exp(limit(z))))
  const u=(p-r)*factor(a),v=r*factor(b),t=1-p+u+v
  const a0=fit?0:.2,s=(1-a0)/t
  return [(1-p)*(a0+s),a0*(p-r)+s*u,a0*r+s*v]
}
export function predict(beta,row){
  const [f,,raise]=probabilities(beta,row,0)
  return {paid:1-f,raise}
}
function checkFrame(frame){
  check(frame instanceof Float64Array&&frame.length%width===0&&frame.length<=9*width,'bad hand frame')
  for(let k=0;k<frame.length;k+=width){
    const y=frame[k],p=frame[k+1],r=frame[k+2]
    check([0,1,2].includes(y)&&valid(p)&&valid(r)&&r<=p,'invalid label')
    for(let j=k+3;j<k+width;j++)check(Number.isFinite(frame[j])&&Math.abs(frame[j])<2,'bad covariate')
  }
}
// Multinomial negative-log-likelihood Hessian is bounded above by
// 0.5 X'X on both logits. Solve that same positive definite system by
// Cholesky each iteration. No searching hyperparameters on held-out data.
function fitHead(frames){
  const n=dimensions,lower=Array.from({length:n},()=>new Float64Array(n))
  const beta=Array(2*n).fill(0),gradient=new Float64Array(2*n)
  for(const row of frames)for(let k=0;k<row.length;k+=width)
    for(let i=0;i<n;i++)for(let j=0;j<=i;j++)
      lower[i][j]+=.5*row[k+3+i]*row[k+3+j]
  for(let i=0;i<n;i++)for(let j=0;j<=i;j++){
    let a=lower[i][j]+(i===j?ridge:0)
    for(let l=0;l<j;l++)a-=lower[i][l]*lower[j][l]
    lower[i][j]=i===j?Math.sqrt(a):a/lower[j][j]
  }
  for(let pass=0;pass<epochs;pass++){
    for(let j=0;j<2*n;j++)gradient[j]=-ridge*beta[j]
    for(const row of frames)for(let k=0;k<row.length;k+=width){
      const [,c,r]=probabilities(beta,row,k,true),y=row[k]
      for(let j=0;j<n;j++){
        const x=row[k+3+j]
        gradient[j]+=x*(+(y===1)-c)
        gradient[j+n]+=x*(+(y===2)-r)
      }
    }
    for(const off of [0,n]){
      for(let i=0;i<n;i++){
        for(let j=0;j<i;j++)gradient[off+i]-=lower[i][j]*gradient[off+j]
        gradient[off+i]/=lower[i][i]
      }
      for(let i=n-1;i>=0;i--){
        for(let j=i+1;j<n;j++)gradient[off+i]-=lower[j][i]*gradient[off+j]
        gradient[off+i]/=lower[i][i]
        beta[off+i]+=gradient[off+i]
      }
    }
  }
  check(validModel(beta),'invalid calibration head')
  return beta
}
const loss=(p,y)=>p[0]**2+p[1]**2+p[2]**2+1-2*p[y]
// Whole hands stay together. Five-hand blocks are a heuristic guard
// against short runs, not a claim of independent samples or a formal CI.
export function compare(frames,baseline,candidate){
  const groups=[]
  let n=0,logGain=0,anchor=0,model=0
  for(let i=0;i<frames.length;i+=5){
    let delta=0,m=0
    for(const row of frames.slice(i,i+5))for(let k=0;k<row.length;k+=width){
      const a=probabilities(baseline,row,k),b=probabilities(candidate,row,k),y=row[k]
      const x=loss(a,y),z=loss(b,y)
      anchor+=x;model+=z;delta+=x-z
      logGain+=Math.log(Math.max(1e-12,b[y]))-Math.log(Math.max(1e-12,a[y]))
      m++
    }
    if(m)groups.push(delta/m)
    n+=m
  }
  const count=groups.length,mean=count?groups.reduce((s,v)=>s+v,0)/count:0
  const se=count>1?Math.sqrt(groups.reduce((s,v)=>s+(v-mean)**2,0)/(count*(count-1))):null
  const denom=n||1
  return {n,blocks:count,baseline:anchor/denom,candidate:model/denom,gain:(anchor-model)/denom,
    logGain:logGain/denom,mean,se}
}
export function train(frames){
  check(Array.isArray(frames)&&frames.length>=50&&frames.length<=maximum,'unsupported window')
  frames.forEach(checkFrame)
  const split=Math.floor(frames.length*.8),prefix=frames.slice(0,split)
  const start=performance.now(),beta=fitHead(prefix),fitMs=performance.now()-start
  const hold=compare(frames.slice(split),null,beta)
  const seen=prefix.reduce((n,f)=>n+f.length/width,0)
  return {beta,fitMs,seen,split,hold,
    eligible:seen>=dimensions*4&&hold.blocks>=2&&hold.gain>0&&hold.logGain>0}
}

