import {selected} from '../wpk9_pool/controller.mjs'
import {main} from '../wpk9_session/cli.mjs'
import {seatPlayer} from './controller.mjs'

const id=selected('river')
await main(seat=>seatPlayer(seat,id))
