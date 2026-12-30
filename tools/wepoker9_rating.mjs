// One full matched deck block is one observation. Seats within a block can
// be correlated. No ranking result here can promote a policy automatically.
const integer = Number.isSafeInteger
const sum = a => a.reduce((x,y)=>x+y,0)
function check(ok, why) { if (!ok) throw Error('WPK9 ratings: '+why) }

// Stirling's expansion with recurrence, then the incomplete beta continued
// fraction (DLMF 5.11 and 8.17). One quantile per panel, no runtime package.
function logGamma(x) {
  let correction = 0
  while (x<12) correction -= Math.log(x++)
  const u = 1/(x*x)
  return correction + (x-.5)*Math.log(x) - x + .5*Math.log(2*Math.PI) +
    (1/12 + u*(-1/360 + u*(1/1260 + u*(-1/1680 + u/1188))))/x
}
function betaFraction(a,b,x) {
  const safe = v=>Math.abs(v)<1e-280 ? 1e-280 : v
  let c=1, d=1/safe(1-(a+b)*x/(a+1)), f=d
  function step(t) {
    c=safe(1+t/c)
    d=1/safe(1+t*d)
    f*=c*d
    return c*d
  }
  for (let m=1; m<=500; ++m) {
    const j=a+2*m
    step(m*(b-m)*x/((j-1)*j))
    if (Math.abs(step(-(a+m)*(a+b+m)*x/(j*(j+1)))-1)<1e-14) return f/a
  }
  throw Error('WPK9 ratings: incomplete beta did not converge')
}
export function critical(df, p) {
  if (df===1) return 1/Math.tan(Math.PI*p)
  const a=df/2, b=.5, norm=logGamma(a+b)-logGamma(a)-logGamma(b)
  function survival(t) {
    const x=df/(df+t*t)
    if (x===1) return .5
    const factor=Math.exp(norm+a*Math.log(x)+b*Math.log1p(-x))
    return x < (a+1)/(a+b+2) ? .5*factor*betaFraction(a,b,x) :
      .5*(1-factor*betaFraction(b,a,1-x))
  }
  let lo=0, hi=1
  while (survival(hi)>p) hi*=2
  for (let i=0;i<64;++i) {
    const x=(lo+hi)/2
    if (survival(x)>p) lo=x
    else hi=x
  }
  return hi
}
function estimate(mean, se, t) {
  // Zero empirical variance cannot support an improvement claim on its own.
  const width=se>0 && t!==null ? se*t : null
  return {mean,se,lower:width===null ? null : mean-width,upper:width===null ? null : mean+width}
}
export function blockMean(values,t) {
  const n=values.length, mean=sum(values)/n
  const variance=n>1 ? sum(values.map(x=>(x-mean)**2))/(n*(n-1)) : null
  const se=variance===null ? null : values.every(v=>v===values[0]) ? 0 : Math.sqrt(variance)
  return estimate(mean,se,t)
}

// Expected shortfall is expressed as a loss in BB (higher is worse).
// Prefix sums allow removing each block's complete set of windows in turn
// without sorting all windows again. Boundary windows count fractionally.
function losses(windows) {
  const ordered=windows.flatMap((row,b)=>row.map(v=>({b,v}))).sort((a,b)=>a.v-b.v)
  const positions=windows.map(()=>[]), prefix=[0]
  ordered.forEach(({b,v},i)=>{
    positions[b].push(i)
    prefix.push(prefix[i]+v)
  })
  function es(excluded) {
    const count=ordered.length-excluded.length
    let end=Math.floor(count/20), removed=0
    for (const k of excluded) {
      if (k>=end) break
      removed+=ordered[k].v
      ++end
    }
    let next=end
    for (const k of excluded) if (k===next) ++next
    const total=(prefix[end]-removed)*20 + (count%20 ? ordered[next].v*(count%20) : 0)
    return -total/(count*6)
  }
  return {full:es([]),deleted:positions.map(es)}
}
function tailDifference(candidate,base,t) {
  if (!candidate) return estimate(null,null,null)
  const delta=candidate.full-base.full
  const values=candidate.deleted.map((x,i)=>x-base.deleted[i])
  const n=values.length
  // At least two whole 5% blocks before reporting any uncertainty. A
  // leave-one-block-out jackknife is only a first-order approximation.
  if (n<40) return estimate(delta,null,null)
  const average=sum(values)/n
  const se=Math.sqrt((n-1)/n*sum(values.map(x=>(x-average)**2)))
  const noise=32*Number.EPSILON*Math.max(1,Math.abs(candidate.full),Math.abs(base.full))*n
  return estimate(delta,se<noise ? 0 : se,t)
}

export function rate(rows,{hands,rotations,baseline,alpha=.05,comparisons=1}) {
  check(Array.isArray(rows) && rows.length>0 && integer(hands) && hands>=1 && hands<=100 &&
    integer(rotations) && rotations>=1 && rotations<=9,'invalid panel size')
  check(typeof alpha==='number' && alpha>0 && alpha<.5 && integer(comparisons) && comparisons>0 &&
    alpha/comparisons>=1e-15,'invalid confidence settings')
  const versions=Object.keys(rows[0]?.scores??{}).sort()
  check(typeof baseline==='string' && versions.includes(baseline) &&
    versions.every(id=>id.length>0),'missing baseline')
  const blocks=rows.length, seen=new Set()
  for (const row of rows) {
    check(integer(row?.block) && row.block>=0 && !seen.has(row.block),'invalid or repeated block')
    seen.add(row.block)
    const scores=row.scores
    check(scores && typeof scores==='object' && !Array.isArray(scores) &&
      Object.keys(scores).length===versions.length,'incomplete panel')
    for (const id of versions) {
      const a=scores[id]
      check(Object.hasOwn(scores,id) && Array.isArray(a) && a.length===rotations &&
        Array.from(a).every(integer),'missing policy, rotation or integer net result')
    }
  }
  const hands_per_policy=blocks*hands*rotations
  const t=blocks>1 ? critical(blocks-1,alpha/comparisons) : null
  function sample(id) {
    const windows=rows.map(row=>row.scores[id])
    const totals=windows.map(sum)
    check(integer(sum(windows.map(a=>sum(a.map(Math.abs))))),'net chip overflow')
    return {totals,tail:hands===100 && blocks>=20 ? losses(windows) : null}
  }
  const reference=sample(baseline)
  const scale=100/(6*hands*rotations)
  const ratings=Object.fromEntries(versions.map(id=>{
    const {totals,tail}=id===baseline ? reference : sample(id)
    const absolute=blockMean(totals.map(v=>v*scale),t)
    const paired=blockMean(totals.map((v,i)=>{
      const difference=v-reference.totals[i]
      check(integer(difference),'paired chip overflow')
      return difference*scale
    }),t)
    const paired_es5=tailDifference(tail,reference.tail,t)
    const tail_regression=paired_es5.lower===null ? null :
      paired_es5.lower>5 ? true : paired_es5.upper<=5 ? false : null
    return [id,{net_chips:sum(totals),absolute,paired,es5:tail?.full??null,paired_es5,tail_regression,
      significant_gain:paired.lower===null ? null : paired.lower>0}]
  }))
  const ranking=versions.sort((a,b)=>ratings[b].net_chips-ratings[a].net_chips)
  return {blocks,hands_per_policy,baseline,alpha,comparisons,one_sided_alpha:alpha/comparisons,
    critical_t:t,ranking,ratings,promoted:null}
}
