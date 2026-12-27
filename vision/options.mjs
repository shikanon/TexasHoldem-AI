// Identical, reproducible policy draws across arms. Deck and lineup seeds are
// deliberately absent. The first scripted hand with policy seed 29 uses 29.
export function options(policy,hand,turn) {
  const {seed,iterations,budget_ms,continuation}=policy
  return {seed:1+((seed-1+(hand-1)*1009+Math.max(0,turn-7)*17)%2147483646),
    iterations,budget_ms,continuation}
}
