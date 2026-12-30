import {isSeat,check,stateFor} from './common.mjs'
import {publicMemory} from './profile.mjs'
import {adapt} from './adapt.mjs'
import {language} from './llm.mjs'
export {createBudget} from './budget.mjs'

// Each instance belongs to one immutable observer, rotation and deal block.
// Only a budget can be shared. No histories or model outputs cross instances.
export function createAgent(options={}) {
  const {kind,seat}=options
  check(isSeat(seat) && ['adaptive','adaptive_hu','llm','llm_memory','llm_prior'].includes(kind),'kind or seat')
  const lm=kind.startsWith('llm')?language(options):null
  const memory=publicMemory(seat)
  let closed=false, pending=false, rules
  const counts={decisions:0,adjusted:0,changed:0,max_weight:0,reasons:{},signals:{}}
  return Object.freeze({
    async decide({q,legal,base,u,seat:actor,sequence}) {
      check(!pending && !closed && actor===seat,'busy, closed or wrong seat')
      const state=stateFor(seat,q,legal,base)
      const key=JSON.stringify([state.bb,state.sb,state.ante,state.mode])
      check(!rules || key===rules,'changed room')
      memory.checkHand(sequence,state.bb)
      rules=key
      pending=true
      try {
        const r=lm?await lm.decide({state,legal,base,sequence,memory}):
          adapt({kind,state,legal,base,u,memory})
        if (!lm) {
          counts.decisions++
          counts.adjusted+=Number(r.weight>0)
          counts.changed+=Number(r.changed)
          counts.max_weight=Math.max(counts.max_weight,r.weight)
          counts.reasons[r.reason]=(counts.reasons[r.reason]??0)+1
          if (r.signal) counts.signals[r.signal]=(counts.signals[r.signal]??0)+1
        }
        memory.note(sequence,r)
        return r
      } finally { pending=false }
    },
    observe(receipt) {
      check(!closed && !pending,'busy or closed')
      return memory.observe(receipt)
    },
    stats:()=>structuredClone({kind,seat,...(lm?lm.stats():counts),...memory.stats()}),
    close() { closed=true; lm?.close() }
  })
}
