// The coordinator alone owns the room capability. No URL, browser handle,
// arbitrary commands or process object reaches the observer or solver.
import childProcess from 'node:child_process'
import {fileURLToPath} from 'node:url'
import {setTimeout as sleep} from 'node:timers/promises'
import {calibrate} from '../perception/reader.mjs'

const binary = fileURLToPath(new URL('../../build/vision/holdem-mac', import.meta.url))
const controls = {
  check:[540,779], fold:[296,779], call:[540,779], openRaise:[784,779],
  focusAmount:[1230,573], cancelRaise:[357,779], confirmRaise:[723,779]
}
const maxLine = 12 * 1024 * 1024

function validateRoom(url) {
  const parts = typeof url === 'string' && /^http:\/\/127\.0\.0\.1:([1-9]\d{3,4})\/training\/[a-f0-9]{32}\/#\/friends$/.exec(url)
  if (!parts || parts[0] !== url || +parts[1] < 1024 || +parts[1] > 65535) throw Error('untrusted_url')
}

// One in-flight JSONL request. Never retry an input, including on transport
// failure. Diagnostics must not contain the launch URL, pixels or user input.
function launch(url, picker, input, test, expectedStep) {
  const args = [test?'local-window-regression':'host','-']
  if (picker) args.push('--picker')
  if (input) args.push('--allow-training-input')
  if (expectedStep !== undefined) args.push('--single-step='+expectedStep)
  const child = childProcess.spawn(test ? binary+'-window-test' : binary, args, {stdio: ['pipe','pipe','ignore']})
  let serial = 0, lastFrame = 0, pending, stopped, partial = '', closing
  let exited = false
  function fail(reason) {
    if (!stopped) stopped = Error(reason)
    if (pending) {
      clearTimeout(pending.timer)
      pending.reject(stopped)
      pending = undefined
    }
    if (!exited) child.kill('SIGKILL')
  }
  child.on('error', e => fail(e.code === 'ENOENT' ? 'build_vision_macos_first' : 'host_failed'))
  child.stdin.on('error', () => fail('host_disconnected'))
  child.stdout.on('error', () => fail('host_disconnected'))
  const done = new Promise(resolve => child.once('close', () => {
    exited = true
    fail('host_closed')
    resolve()
  }))
  child.stdout.setEncoding('utf8')
  child.stdout.on('data', chunk => {
    partial += chunk
    if (partial.length > maxLine) return fail('oversize_reply')
    let end
    while ((end = partial.indexOf('\n')) !== -1) {
      let reply
      try { reply = JSON.parse(partial.slice(0,end)) }
      catch { return fail('bad_json') }
      partial = partial.slice(end+1)
      if (reply?.ok === false && (reply.id == null || reply.id === -1 || reply.id === pending?.id) &&
          typeof reply.error === 'string' && /^[a-z_]{1,48}$/.test(reply.error) &&
          !(pending?.startup && reply.id === pending.id && reply.error === 'not_ready')) {
        return fail(reply.error)
      }
      if (!pending || reply?.id !== pending.id || typeof reply.ok !== 'boolean' ||
          (!reply.ok && reply.error !== 'not_ready')) return fail('invalid_reply')
      clearTimeout(pending.timer)
      pending.resolve(reply)
      pending = undefined
    }
  })
  child.stdin.write(url+'\n')
  function request(payload, startup = false) {
    if (stopped) return Promise.reject(stopped)
    if (pending) {
      fail('overlapping_command')
      return Promise.reject(stopped)
    }
    return new Promise((resolve,reject) => {
      const id = ++serial
      const timer = setTimeout(() => fail('host_timeout'), startup && (picker || input) ? 120000 : 5000)
      pending = {id, resolve, reject, timer, startup}
      child.stdin.write(JSON.stringify({...payload,id})+'\n')
    })
  }
  async function frame(startup) {
    const r = await request({op:'frame'}, startup)
    if (!r.ok && startup) return null
    if (r.width !== 1440 || r.height !== 900 || r.frame !== lastFrame+1 || typeof r.png !== 'string') {
      fail('invalid_frame')
      throw stopped
    }
    const png = Buffer.from(r.png,'base64')
    if (png.length < 45 || png.readBigUInt64BE() !== 0x89504e470d0a1a0an ||
        png.readUInt32BE(16) !== 1440 || png.readUInt32BE(20) !== 900) {
      fail('invalid_png')
      throw stopped
    }
    lastFrame = r.frame
    return {png, frame:r.frame}
  }
  return {
    async ready(palette) {
      const until = performance.now() + (picker || input ? 120000 : 15000)
      let attempts = 0
      do {
        const first = await frame(true)
        if (first) {
          if (!palette) return
          // The first compositor frame can precede the React calibration paint.
          try { calibrate(first.png); return first.png }
          catch { if (++attempts >= 5) throw Error('calibration_failed') }
        }
        await sleep(100)
      } while (performance.now() < until)
      throw Error('host_not_ready')
    },
    shot: () => frame(false),
    perform: request,
    close() {
      return closing ??= (async () => {
        if (pending) fail('host_closed')
        if (!stopped) {
          try { await request({op:'stop'}) } catch {}
          if (!stopped) stopped = Error('host_closed')
          child.stdin.end()
        }
        const timer = setTimeout(() => fail('close_timeout'), 2000)
        try { await done } finally { clearTimeout(timer) }
      })()
    }
  }
}

function command({op,role,x,y,hand,turn,amount,allIn}, frame) {
  if (op !== 'click' && op !== 'fill' || op === 'fill' && role !== 'focusAmount' ||
      typeof role !== 'string' || !Object.hasOwn(controls,role) || x !== controls[role][0] || y !== controls[role][1] ||
      !Number.isInteger(hand) || hand < 1 || hand > 100 || !Number.isInteger(turn) || turn < 1 || turn > 2049 ||
      !Number.isInteger(amount) || amount < 0 || amount > 600 ||
      (op === 'fill' || ['openRaise','call','confirmRaise'].includes(role)) !== (amount > 0) ||
      allIn !== undefined && allIn !== false) throw Error('invalid_control')
  const action = {op,x,y,hand,turn,amount,frame}
  if (op === 'click') action.role = role
  return action
}

export function validExpectedStep(token,limit=600) {
  return typeof token==='string' && /^(?:x|f|[rc][1-9][0-9]{0,2})$/.test(token) &&
    (token.length===1 || Number(token.slice(1))<=Math.min(600,limit))
}

export function matchExpectedStep(token,{hand,action,confirm:c,allIn}) {
  if(!validExpectedStep(token)||hand!==1||allIn||!c||!Number.isInteger(c.amount))return false
  const amount=Number(token.slice(1))
  const role={r:'openRaise',c:'call',x:'check',f:'fold'}[token[0]]
  return action===(token[0]==='c'?'c':token) && c.amount===amount && c.role===role &&
    (token[0]!=='c'||c.call===amount)
}

export async function native(url, {allowInput=false,picker=false,windowTest=false,expectedStep}={}) {
  validateRoom(url)
  if (typeof allowInput !== 'boolean' || typeof picker !== 'boolean' || typeof windowTest !== 'boolean' || (windowTest && picker)) throw Error('invalid_options')
  if(expectedStep!==undefined && (!allowInput||!validExpectedStep(expectedStep)))throw Error('invalid_step')
  const reference = launch(url.replace('#/friends','#calibration'), picker, false, windowTest)
  let palette
  try { palette = await reference.ready(true) } finally { await reference.close() }
  const room = launch(url, picker, allowInput, windowTest, expectedStep)
  try { await room.ready(false) } catch (e) { await room.close(); throw e }
  let available
  return {
    palette,
    async shot() {
      available = undefined
      const {png,frame} = await room.shot()
      available = frame
      return png
    },
    async perform(input) {
      if (!allowInput) throw Error('read_only')
      const frame = available
      available = undefined
      if (!frame) throw Error('fresh_frame_required')
      await room.perform(command(input,frame))
    },
    close: () => room.close()
  }
}
