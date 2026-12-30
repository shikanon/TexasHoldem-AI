// One single-flight local JSONL engine. The caller still checks the room turn
// before it applies a reply. No identity or session details go to the solver.
import { spawn } from 'node:child_process'
import { constants, setPriority } from 'node:os'
import { fileURLToPath } from 'node:url'

export const defaultBinary = fileURLToPath(new URL('../build/wepoker9', import.meta.url))
const int32 = n => Number.isInteger(n) && n >= 0 && n <= 2147483647
const seat = n => int32(n) && n < 9
const move = a => typeof a === 'string' && /^(?:f|x|c|r[1-9][0-9]{0,9})$/.test(a)
const maxReplyBytes = 4 * 1024 * 1024
const decode = new TextDecoder('utf-8', {fatal:true})

// Project individual validated scalars and numeric arrays. Do not serialize
// the caller's object or nested objects that may have their own toJSON().
export function decisionInput(q) {
  const {op,profile,sb,bb,button,stack,actions,board,mode,rounding,allocation,
    seat:actor,hole,budget_ms,iterations,seed} = q
  if (op !== 'decide' || !seat(actor) || !seat(button) ||
      ![sb,bb,budget_ms,iterations,seed].every(int32) ||
      ![profile,mode,rounding,allocation,board,hole].every(x => typeof x === 'string') ||
      hole.length !== 4 || ![0,6,8,10].includes(board.length) ||
      !Array.isArray(stack) || stack.length !== 9 || !Array.isArray(actions) || actions.length > 2048)
    throw Error('invalid decision input')
  const balances = Array.from(stack)
  if (!balances.every(int32)) throw Error('invalid stack')
  const history = Array.from(actions, pair => {
    if (!Array.isArray(pair) || pair.length !== 2 || !seat(pair[0]) || !move(pair[1]))
      throw Error('invalid public action')
    return [pair[0],pair[1]]
  })
  const options = {}
  if (q.continuation !== undefined) {
    if (!['rollout','checkdown','multiway','research','blueprint','prior'].includes(q.continuation)) throw Error('invalid continuation')
    options.continuation = q.continuation
  }
  return {op,profile,sb,bb,button,stack:balances,actions:history,board,mode,rounding,...options,
    allocation,seat:actor,hole,budget_ms,iterations,seed}
}

function validAction(result, {call,raise,min,max}) {
  const {action,raise_to:bounds} = result
  if (result.call !== call || typeof raise !== 'boolean') return false
  if (raise) {
    if (!int32(min) || !int32(max) || min < 1 || min > max ||
        !Array.isArray(bounds) || bounds.length !== 2 || bounds[0] !== min || bounds[1] !== max) return false
  } else if (bounds !== undefined) return false
  if (action === 'x') return call === 0
  if (action === 'f' || action === 'c') return call > 0
  const to = Number(action.slice(1))
  return raise === true && to >= min && to <= max
}

export class Worker {
  #binary
  #timeoutMs
  #child
  #pending
  #counter = 0
  #closed = false
  #background
  #env

  constructor({binary = defaultBinary, timeoutMs = 2800, background = false, env = {}} = {}) {
    if (!Number.isInteger(timeoutMs) || timeoutMs < 1 || timeoutMs > 9000) throw Error('invalid timeoutMs')
    if (typeof background !== 'boolean') throw Error('invalid background')
    this.#binary = binary
    this.#timeoutMs = timeoutMs
    this.#background = background
    this.#env = {...process.env,...env}
  }

  // Invalidate the whole process generation before notifying the caller.
  // A late close/error/data callback from an old pipe cannot affect a new one.
  #stop(child, reason) {
    if (!child || this.#child !== child) return
    this.#child = undefined
    const pending = this.#pending
    this.#pending = undefined
    if (pending) {
      clearTimeout(pending.timer)
      pending.reject(Error(reason))
    }
    child.stdin.destroy()
    child.stdout.destroy()
    if (child.exitCode === null && child.signalCode === null) child.kill('SIGKILL')
  }

  #start() {
    const child = spawn(this.#binary, [], {stdio:['pipe','pipe','ignore'],env:this.#env})
    this.#child = child
    const fail = () => this.#stop(child, 'worker I/O failure')
    child.on('error', fail)
    child.stdin.on('error', fail)
    child.stdout.on('error', fail)
    child.once('close', () => this.#stop(child, 'worker exited'))
    child.stdout.once('end', () => this.#stop(child, 'worker output ended'))
    child.stdout.on('data', bytes => this.#receive(child, bytes))
    if (this.#background) {
      // Lower only the speculative child, before sending it any work.
      try {
        if (!child.pid) throw Error('worker unavailable')
        setPriority(child.pid, constants.priority.PRIORITY_LOW)
      } catch {
        this.#stop(child, 'priority unavailable')
        throw Error('priority unavailable')
      }
    }
    return child
  }

  #receive(child, bytes) {
    if (this.#child !== child) return
    const p = this.#pending
    if (!p) return this.#stop(child, 'unsolicited output')
    p.size += bytes.length
    const end = bytes.indexOf(10)
    if (p.size > maxReplyBytes || (end >= 0 && end !== bytes.length - 1))
      return this.#stop(child, 'invalid output framing')
    p.chunks.push(bytes)
    if (end < 0) return
    let result
    try {
      result = JSON.parse(decode.decode(Buffer.concat(p.chunks)))
    } catch {
      return this.#stop(child, 'invalid JSON response')
    }
    if (!result || typeof result !== 'object' || Array.isArray(result))
      return this.#stop(child, 'invalid response')
    if (Object.hasOwn(result, 'error')) return this.#stop(child, 'engine rejected request')
    if (result.request_id !== p.id) return this.#stop(child, 'stale response')
    if (p.actor !== undefined && (result.actor !== p.actor || !move(result.action)))
      return this.#stop(child, 'illegal response')
    if (p.legal && !validAction(result, p.legal)) return this.#stop(child, 'illegal response')
    if (performance.now() >= p.deadline) return this.#stop(child, 'timeout')
    delete result.request_id
    clearTimeout(p.timer)
    this.#pending = undefined
    p.resolve(result)
  }

  async #send(q, legal) {
    const deadline = performance.now() + this.#timeoutMs
    if (this.#closed) throw Error('worker closed')
    if (this.#pending) throw Error('worker busy')
    const decision = legal !== undefined || q.op === 'decide'
    const input = decision ? decisionInput(q) : q
    this.#counter = this.#counter % 2147483647 + 1
    const id = this.#counter
    const line = JSON.stringify({...input, request_id:id})
    if (Buffer.byteLength(line) > 262144) throw Error('request too large')
    const child = this.#child ?? this.#start()
    return new Promise((resolve, reject) => {
      const p = {id, actor:decision ? input.seat : undefined, legal, deadline, resolve, reject, chunks:[], size:0}
      this.#pending = p
      const remaining = Math.ceil(deadline - performance.now())
      if (remaining <= 0) return this.#stop(child, 'timeout')
      p.timer = setTimeout(() => {
        if (this.#pending === p) this.#stop(child, 'timeout')
      }, remaining)
      try {
        child.stdin.write(line + '\n')
      } catch {
        this.#stop(child, 'worker write failure')
      }
    })
  }

  request(q) {
    return this.#send(q)
  }

  async decide(q, {call,raise,min,max}) {
    // Without the host's current price, neither a check nor a fold is known to be safe.
    if (!int32(call)) throw Error('invalid host call')
    try {
      return await this.#send(q, {call,raise,min,max})
    } catch (err) {
      return {action:call === 0 ? 'x' : 'f', fallback:err.message}
    }
  }

  close() {
    this.#closed = true
    this.#stop(this.#child, 'worker closed')
  }
}
