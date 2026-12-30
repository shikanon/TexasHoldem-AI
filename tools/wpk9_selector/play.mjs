import {seatPlayer} from './controller.mjs'
import {main} from '../wpk9_session/cli.mjs'
await main(seat=>seatPlayer(seat))
