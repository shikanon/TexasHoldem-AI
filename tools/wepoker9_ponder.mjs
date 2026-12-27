// A single table, one observer per hand. Foreground never waits for a
// speculative request. No private decisions persist across hands or to disk.
import { statSync } from 'node:fs'
import { resolve } from 'node:path'
import { Worker, decisionInput, defaultBinary } from './wepoker9_worker.mjs'

function version(path) {
  try {
    const {dev,ino,size,mtimeNs,ctimeNs} = statSync(path, {bigint:true})
    return [dev,ino,size,mtimeNs,ctimeNs].join('/')
  } catch {
    return null
  }
}

function signature(q, {pot,legal:{call,raise,min,max}}) {
  return JSON.stringify([decisionInput(q),pot,call,raise,min,max])
}

function complete(reply, path) {
  // A paired fallback that completed the requested iterations is usable.
  // A partial search, transport fallback or truncated baseline is not.
  return reply.actor === path.q.seat && reply.pot === path.pot &&
    !reply.limited && reply.fallback !== 'insufficient_budget' &&
    ((reply.limited === false && reply.iterations === path.q.iterations) ||
      Number.isFinite(reply.call_minus_fold)) &&
    Buffer.byteLength(JSON.stringify(reply)) <= 65536
}

export class Ponder {
  #options
  #maxBranches
  #ttl
  #current
  #foreground
  #foregroundStamp
  #busy = false
  #closed = false
  #counts = {windows:0, submitted:0, completed:0, discarded:0, cancelled:0,
             expired:0, timeouts:0, hits:0, misses:0}

  constructor({binary = defaultBinary, timeoutMs = 2800, maxBranches = 3, ttlMs = 6000} = {}) {
    if (!Number.isInteger(maxBranches) || maxBranches < 1 || maxBranches > 4 ||
        !Number.isInteger(ttlMs) || ttlMs < 1 || ttlMs > 9000) throw Error('invalid ponder limits')
    this.#options = {binary:resolve(binary),timeoutMs}
    this.#maxBranches = maxBranches
    this.#ttl = ttlMs
    this.#foreground = new Worker(this.#options)
    this.#foregroundStamp = version(this.#options.binary)
  }

  get stats() {
    return {...this.#counts, running:this.#current?.running ?? false,
      cached:this.#current?.cache.size ?? 0}
  }

  #stop(w) {
    if (w.running) this.#counts.cancelled++
    w.running = false
    w.worker.close()
  }

  cancel() {
    const w = this.#current
    if (!w) return
    this.#current = undefined
    clearTimeout(w.timer)
    w.unwatch()
    this.#stop(w)
    w.cache.clear()
  }

  #live(w) {
    if (!w || w !== this.#current) return false
    if (performance.now() < w.deadline) return true
    this.#counts.expired++
    this.cancel()
    return false
  }

  // Non-blocking. The host calls this at the beginning of an opponent's
  // turn, using the seed and search budget intended for our own next turn.
  start(hand, params) {
    this.cancel()
    if (this.#closed || this.#busy) return 0
    const paths = hand.forecast(params).slice(0,this.#maxBranches)
    if (!paths.length) return 0
    const stamp = version(this.#options.binary)
    if (!stamp) return 0
    const w = {hand,stamp,cache:new Map(),worker:new Worker({...this.#options,background:true}),
      deadline:performance.now()+this.#ttl,running:false}
    this.#current = w
    this.#counts.windows++
    w.timer = setTimeout(() => {
      if (w !== this.#current) return
      this.#counts.expired++
      this.cancel()
    }, this.#ttl)
    w.timer.unref()
    w.unwatch = hand.watch(action => {
      if (!this.#live(w)) return
      // An unexpected move, a second move, or an unfinished prediction
      // invalidates the entire window before the next foreground search.
      if (w.observed || !w.cache.has(action)) return this.cancel()
      this.#stop(w)
      w.observed = action
      for (const k of w.cache.keys()) if (k !== action) w.cache.delete(k)
    })
    void this.#run(w, paths)
    return paths.length
  }

  async #run(w, paths) {
    try {
      for (const path of paths) {
        if (!this.#live(w) || w.observed) break
        w.running = true
        this.#counts.submitted++
        const reply = await w.worker.decide(path.q, path.legal)
        w.running = false
        if (!this.#live(w) || w.observed) break
        if (complete(reply,path)) {
          w.cache.set(path.action,{key:signature(path.q,path),reply})
          this.#counts.completed++
        } else {
          this.#counts.discarded++
          if (reply.fallback === 'timeout') this.#counts.timeouts++
          if (reply.actor === undefined) break
        }
      }
    } catch {
      this.#counts.discarded++
    } finally {
      w.running = false
      w.worker.close()
    }
  }

  // Consume at most once. The caller must still pass the original q and
  // this reply to hand.apply(), which verifies the live host turn again.
  async decide(hand, q) {
    if (this.#closed || this.#busy) throw Error('ponder foreground unavailable')
    this.#busy = true
    try {
      const turn = hand.turn(q)
      const w = this.#current
      const entry = this.#live(w) && w.hand === hand && w.cache.get(w.observed)
      this.cancel()
      const stamp = version(this.#options.binary)
      if (stamp !== this.#foregroundStamp) {
        this.#foreground.close()
        this.#foreground = new Worker(this.#options)
        this.#foregroundStamp = stamp
      }
      if (entry && entry.key === signature(q,turn) && w.stamp === stamp) {
        this.#counts.hits++
        return entry.reply
      }
      this.#counts.misses++
      return await this.#foreground.decide(q,turn.legal)
    } finally {
      this.cancel()
      this.#busy = false
    }
  }

  close() {
    this.#closed = true
    this.cancel()
    this.#foreground.close()
  }
}
