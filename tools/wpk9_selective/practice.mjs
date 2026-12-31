// Production policy only. Development variants cannot enter via a client option.
import {observedSeats} from '../wpk9_focus/practice.mjs'
import {selectiveSeat} from './controller.mjs'

export function selectiveLineup(){
  return observedSeats(selectiveSeat)
}
