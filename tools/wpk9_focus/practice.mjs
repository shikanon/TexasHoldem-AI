// One fixed local table. Each policy has its own observer; the public
// profile display needs just one aggregate book and no extra search worker.
import {AdaptiveBook} from '../wpk9_bayes/adaptive.mjs'
import {responseSeat} from '../wpk9_response/controller.mjs'
import {focusSeat} from './controller.mjs'

export function practiceLineup(style){
  if(style!=='response5'&&style!=='focus6')throw Error('unknown practice version')
  return observedSeats(style==='focus6'?focusSeat:responseSeat)
}

export function observedSeats(build){
  const roster=Array.from({length:9},(_,i)=>'local-member-'+i)
  const book=new AdaptiveBook(),players=[]
  let view=book.begin({hand:1,roster}),closed=false
  function close(){
    if(closed)return
    closed=true
    for(const player of players)player.close()
  }
  try{
    for(let i=0;i<9;i++)players.push(build(i))
  }catch(e){close();throw e}
  return {players,close,
    profiles(observer){
      if(closed||observer!==0)throw Error('invalid local observer')
      return roster.map((_,i)=>i===observer?null:view.profile(i))
    },
    complete(receipt){
      if(closed||receipt.sequence!==book.completed+1)throw Error('unexpected local receipt')
      // No shadow observation. Fail closed if one policy rejects a receipt,
      // as a retry on partially updated observers would double-count it.
      try{
        view.commit(receipt)
        for(const p of players)p.observe(receipt)
        view=book.begin({hand:book.completed+1,roster})
      }catch(e){close();throw e}
    }
  }
}
