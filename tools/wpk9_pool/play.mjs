import {selected,seatPlayer} from './controller.mjs'
import {main} from '../wpk9_session/cli.mjs'
const [kind='river']=process.argv.slice(2)
const id=selected(kind)
await main(seat=>seatPlayer(seat,id))
