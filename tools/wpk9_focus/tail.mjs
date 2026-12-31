// Piecewise linear empirical survival function of the whole-table maximum.
// At a tied quantile take the left edge, giving the larger tail probability.
export function tail(model,score){
  const {quantiles:q,alpha,cutoff}=model
  if(!Number.isFinite(score)||score<0||score>1)throw Error('Invalid focus score')
  let lo=0,hi=q.length
  while(lo<hi){
    const m=(lo+hi)>>1
    if(q[m]<score)lo=m+1
    else hi=m
  }
  if(!lo)return 1
  if(lo===q.length)return 0
  const p=(q.length-1-lo+(q[lo]-score)/(q[lo]-q[lo-1]))/(q.length-1)
  return score<=cutoff?Math.max(alpha,p):p
}
