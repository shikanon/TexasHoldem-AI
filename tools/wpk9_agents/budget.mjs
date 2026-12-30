import {check} from './common.mjs'

// Reserve synchronously before fetch, including retries and summary calls.
// A missing bill (timeout or malformed response) keeps the full reservation.
export function createBudget({maxCalls=200,maxUsd=0}={}) {
  check(Number.isSafeInteger(maxCalls) && maxCalls>=0 &&
    Number.isFinite(maxUsd) && maxUsd>=0,'invalid budget')
  let calls=0, reserved=0, charged=0, unknown=0, blocked=false
  return Object.freeze({
    reserve(usd) {
      check(Number.isFinite(usd) && usd>=0,'invalid reservation')
      if (blocked || calls>=maxCalls || reserved+charged+usd>maxUsd) return null
      calls++
      reserved+=usd
      let final=false
      return actual=>{
        check(!final && (actual===null || Number.isFinite(actual) && actual>=0),'invalid charge')
        final=true
        reserved=Math.max(0,reserved-usd)
        if (actual===null) unknown++
        else if (actual>usd) blocked=true
        charged+=actual??usd
        return actual??usd
      }
    },
    stats:()=>({maxCalls,maxUsd,calls,reservedUsd:reserved,accountedUsd:charged,
      unreportedUsage:unknown,priceBoundExceeded:blocked})
  })
}
