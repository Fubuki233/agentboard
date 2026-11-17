/**
 * connectGate.ts - Lets one WebSocket handshake run at a time across connections.
 * Browsers open handshakes to one server one after another (RFC 6455 4.1), so
 * sockets started together time out while still waiting their turn and retry in
 * a loop. Each connection starts its socket, and its timeout, when its turn comes.
 */
type Start = () => void

/** Longer than any connect timeout, so only a connection that never reports back is skipped. */
const MAX_HOLD_MS = 10_000

export class ConnectGate {
  private holder: object | null = null
  private holdTimer: ReturnType<typeof setTimeout> | null = null
  private readonly queue: Array<{ owner: object; start: Start }> = []

  constructor(private readonly maxHoldMs = MAX_HOLD_MS) {}

  /** Runs `start` now if no handshake is running, else when this owner's turn comes. */
  request(owner: object, start: Start): void {
    this.drop(owner)
    if (this.holder === null || this.holder === owner) {
      this.grant(owner, start)
      return
    }
    this.queue.push({ owner, start })
  }

  /** Ends this owner's handshake or leaves the queue, letting the next one start. */
  release(owner: object): void {
    this.drop(owner)
    if (this.holder !== owner) return
    this.advance()
  }

  /** Forgets every handshake, for tests that start connections they never close. */
  reset(): void {
    this.queue.length = 0
    this.clearHold()
    this.holder = null
  }

  get waiting(): number {
    return this.queue.length
  }

  private grant(owner: object, start: Start): void {
    this.clearHold()
    this.holder = owner
    this.holdTimer = setTimeout(() => {
      if (this.holder === owner) this.advance()
    }, this.maxHoldMs)
    start()
  }

  private advance(): void {
    this.clearHold()
    this.holder = null
    const next = this.queue.shift()
    if (next) this.grant(next.owner, next.start)
  }

  private clearHold(): void {
    if (this.holdTimer !== null) clearTimeout(this.holdTimer)
    this.holdTimer = null
  }

  private drop(owner: object): void {
    const index = this.queue.findIndex((entry) => entry.owner === owner)
    if (index !== -1) this.queue.splice(index, 1)
  }
}

export const connectGate = new ConnectGate()
