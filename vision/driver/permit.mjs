// Coordinator-side input protocol. The agent never selects free coordinates,
// text or a sequence of keyboard events. Only the already adopted public move
// can be committed. This independent second check protects against stale IPC.
const targets={check:[540,779],call:[540,779],fold:[296,779],openRaise:[784,779],
  confirmRaise:[723,779],focusAmount:[1230,573]}
const check=ok=>{if(!ok)throw Error('input protocol mismatch')}

export function permit(proposal,observation,{allowAllIn=false,maxChips=600,hero}) {
  const {hand,turn,action}=proposal
  const {frame:f,actions}=observation
  check(f.actor===hero&&Number.isInteger(hand)&&hand===f.hand&&turn===actions.length&&
    typeof action==='string'&&/^(?:x|c|f|r[1-9]\d{0,9})$/.test(action))
  const raising=action[0]==='r'
  const amount=raising?Number(action.slice(1)):action==='c'?f.call:0
  const stack=f.stacks[hero],bet=f.bets[hero]
  if(amount>maxChips)throw Error('input exceeds chip limit')
  check(Number.isSafeInteger(amount)&&amount>=0&&Number.isInteger(bet)&&
    Number.isInteger(stack)&&stack>0)
  if(raising)check(f.canRaise&&amount>bet+f.call&&amount<=stack+bet&&(allowAllIn||amount<stack+bet))
  else check((action==='x'?f.call===0:f.call>0)&&amount<=stack&&(allowAllIn||amount<stack))
  const expected=raising?[
    ['click','openRaise',amount],['click','focusAmount',0],
    ['fill','focusAmount',amount],['click','confirmRaise',amount]
  ]:[['click',({x:'check',f:'fold',c:'call'})[action],amount]]
  let index=0
  return c=>{
    const rule=expected[index++]
    check(rule&&c.hand===hand&&c.turn===turn+1&&c.op===rule[0]&&c.role===rule[1]&&
      c.amount===rule[2]&&c.final===(index===expected.length)&&
      c.x===targets[c.role][0]&&c.y===targets[c.role][1])
  }
}
