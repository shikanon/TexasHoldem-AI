import {selected} from '../wpk9_pool/controller.mjs'
import {seatPlayer} from './controller.mjs'
import {main} from '../wpk9_session/cli.mjs'
const id=selected('river')
await main(seat=>seatPlayer(seat,id))
