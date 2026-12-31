// Fixed offline comparison. Never imported by the practice table.
export const design={
  id:'wpk9-capacity-v1',examSeed:891275316,blocks:18,hands:200,
  labels:['Known','Unseen'],change:{slots:[0,2,4,6],first:101,earlyUntil:120},
  heads:{online:null,one:[2,1],six:[2,6],current:[2,20],wide:[2,80],deep:[5,80]},
  steps:[{hybrid:1,cal:1,hands:1400},{hybrid:4,cal:4,hands:5600},{hybrid:9,cal:8,hands:11800}],
  folds:[0,2,4,6],holdBlocks:2,
  primary:'Mean negative log probability of the first public preflop action (nats). Equal weight per deck block, all eligible non-hero seats. Lower is better.',
  selection:'Train on HybridDev2 and earlier CalDev1 blocks only, predict the next two whole CalDev1 blocks. Pick the simplest head within one paired standard error of the best over eight development blocks. Fixed online features in all arms.',
  tests:'Two larger models minus current, separately for Known and Unseen at 11800 hands. Two-sided paired t intervals over 18 fresh deck blocks, Bonferroni across four contrasts.',
  guard:'An expansion must beat the current head on both panels (both adjusted upper limits below zero). Secondary checks include Brier score, raise Brier and first 20 after change. No automatic promotion or EV claims.',
  secondary:'Training size sensitivity, smaller models, online anchor, early (101-120) and later (121-200) changed seats only, plus stable-seat controls are descriptive.'
}
export const ids=Object.keys(design.heads)
export const by=(keys,fn)=>Object.fromEntries(keys.map(k=>[k,fn(k)]))
