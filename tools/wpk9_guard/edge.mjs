// V4 pricing gate. Both distributions and the study must use the same
// legal menu, before drawing an action. Scores are unpenalized rollout
// means in Menu::scale units. Errors are SEs of each action minus the
// same mode, using paired worlds. No simulation count is treated as
// evidence that a real opponent has changed.
const unit=x=>Number.isFinite(x)&&x>=0&&x<=1
const token=x=>typeof x==='string'&&(['x','c','f'].includes(x)||
  (/^r[1-9]\d*$/.test(x)&&Number.isSafeInteger(+x.slice(1))))
function require(ok,why){
  if(!ok)throw new Error('Guard edge: '+why)
}

export function gate({actions,active,proposal,scores,errors,signal,quality,confidence}){
  require(Array.isArray(actions)&&actions.length>0&&actions.length<=6&&
    new Set(actions).size===actions.length&&Array.from(actions).every(token),'invalid menu')
  const vector=(a,predicate)=>Array.isArray(a)&&a.length===actions.length&&Array.from(a).every(predicate)
  const sum=a=>a.reduce((x,y)=>x+y,0)
  const policy=a=>vector(a,unit)&&Math.abs(sum(a)-1)<1e-6
  require(policy(active)&&policy(proposal),'invalid distribution')
  require(vector(scores,Number.isFinite)&&vector(errors,x=>Number.isFinite(x)&&x>=0),'invalid study')
  require([signal,quality,confidence].every(unit),'invalid evidence')
  const stop=edge=>({prob:active.slice(),mix:0,accepted:false,edge})
  if(!signal||!quality||!confidence)return stop(0)

  // Native probabilities arrive as floats. Normalize each policy for
  // valuation so that a constant utility shift cannot create an edge.
  const a=sum(active),b=sum(proposal)
  let gain=0,spread=0,tv=0,excess=0
  for(let k=0;k<actions.length;k++){
    const p=active[k]/a,q=proposal[k]/b,d=q-p
    gain+=d*(scores[k]-scores[0])
    // sum d = 0. The common mode cancels in the policy contrast. The
    // triangle inequality gives an upper estimate of its empirical SE
    // with unknown covariance, including correlated candidate actions.
    spread+=Math.abs(d)*errors[k]
    tv+=Math.abs(proposal[k]-active[k])/2
    excess+=Math.max(0,proposal[k]-2*active[k])
  }
  // One SE is an engineering margin. It does not cover model misspecification,
  // selection on the same rollouts or uncertainty in the opponent's range.
  const edge=gain-spread
  require(Number.isFinite(edge),'non-finite value')
  if(!(tv>1e-12&&edge>1e-12))return stop(edge)

  // Keep >= 25% of every active probability, move <= 20% total mass,
  // and allocate <= 5% beyond twice the existing support. The last cap
  // follows from (mixed - 2p)+ <= mix * (q - 2p)+ for each action.
  const ceiling=Math.min(.75,.20/tv,excess>0 ? .05/excess : 1)
  const evidence=signal*Math.sqrt(quality*confidence)
  const mix=ceiling*evidence*(edge/gain)
  if(!(mix>1e-12))return stop(edge)
  const prob=active.map((p,k)=>(1-mix)*p+mix*proposal[k])
  return {prob,mix,accepted:true,edge}
}
