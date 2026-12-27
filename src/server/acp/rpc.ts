/**
 * NDJSON JSON-RPC 2.0 transport over stdio streams for Agent Client Protocol (ACP).
 * Incoming requests from the agent run asynchronously so blocking prompts
 * (such as permission checks) never stall subsequent notifications.
 */

export const MAX_RPC_LINE_BYTES = 10 * 1024 * 1024

export class RpcError extends Error {
  readonly code: number

  constructor(code: number, message: string) {
    super(message)
    this.name = 'RpcError'
    this.code = code
  }
}

/** `signal` aborts when the agent withdraws the request or stops. */
export type RpcRequestHandler = (
  params: Record<string, unknown>,
  signal: AbortSignal
) => Promise<unknown>
export type RpcNotificationHandler = (method: string, params: Record<string, unknown>) => void

interface PendingRequest {
  resolve: (value: unknown) => void
  reject: (err: Error) => void
  timer?: ReturnType<typeof setTimeout>
}

export interface RpcWriter {
  write: (data: string | Uint8Array) => number | Promise<number> | void
  flush?: () => unknown
}

export class AcpRpc {
  private nextId = 1
  private readonly pending = new Map<number, PendingRequest>()
  private readonly incoming = new Map<string | number, AbortController>()
  readonly handlers = new Map<string, RpcRequestHandler>()
  onNotification: RpcNotificationHandler | null = null
  onClose: (() => void) | null = null
  private _closed = false
  private readonly readLoopPromise: Promise<void>

  constructor(
    private readonly stdout: ReadableStream<Uint8Array>,
    private readonly stdin: RpcWriter
  ) {
    this.readLoopPromise = this.readLoop()
  }

  get closed(): boolean {
    return this._closed
  }

  async request(
    method: string,
    params: Record<string, unknown>,
    timeoutMs: number | null = 120_000
  ): Promise<unknown> {
    if (this._closed) {
      throw new RpcError(-32000, 'The agent is not running')
    }
    const id = this.nextId++
    return await new Promise<unknown>((resolve, reject) => {
      const entry: PendingRequest = { resolve, reject }
      if (timeoutMs !== null && timeoutMs > 0) {
        entry.timer = setTimeout(() => {
          this.pending.delete(id)
          reject(new RpcError(-32001, `ACP request timed out: ${method}`))
        }, timeoutMs)
      }
      this.pending.set(id, entry)
      try {
        this.sendRaw({ jsonrpc: '2.0', id, method, params })
      } catch (err) {
        if (entry.timer) clearTimeout(entry.timer)
        this.pending.delete(id)
        reject(err instanceof Error ? err : new Error(String(err)))
      }
    })
  }

  notify(method: string, params: Record<string, unknown>): void {
    if (this._closed) return
    this.sendRaw({ jsonrpc: '2.0', method, params })
  }

  close(): void {
    if (this._closed) return
    this._closed = true
    for (const [id, entry] of this.pending) {
      if (entry.timer) clearTimeout(entry.timer)
      entry.reject(new RpcError(-32000, 'The agent stopped'))
      this.pending.delete(id)
    }
    for (const controller of this.incoming.values()) controller.abort()
    this.onClose?.()
  }

  async waitClosed(): Promise<void> {
    await this.readLoopPromise.catch(() => undefined)
  }

  private sendRaw(payload: Record<string, unknown>): void {
    const line = `${JSON.stringify(payload)}\n`
    this.stdin.write(line)
    void this.stdin.flush?.()
  }

  private async readLoop(): Promise<void> {
    const reader = this.stdout.getReader()
    const decoder = new TextDecoder()
    let buffered = ''
    let bufferedBytes = 0

    try {
      while (!this._closed) {
        const { done, value } = await reader.read()
        if (done) break
        if (!value || value.byteLength === 0) continue

        bufferedBytes += value.byteLength
        buffered += decoder.decode(value, { stream: true })

        let newlineIdx = buffered.indexOf('\n')
        while (newlineIdx >= 0) {
          const line = buffered.slice(0, newlineIdx).trim()
          buffered = buffered.slice(newlineIdx + 1)
          bufferedBytes = Buffer.byteLength(buffered)
          if (line.length > 0) {
            this.dispatchLine(line)
          }
          newlineIdx = buffered.indexOf('\n')
        }

        if (bufferedBytes > MAX_RPC_LINE_BYTES) {
          break
        }
      }
      const trailing = (buffered + decoder.decode()).trim()
      if (trailing.length > 0 && !this._closed) {
        this.dispatchLine(trailing)
      }
    } catch {
      // Stream terminated or errored; close() notifies pending callers.
    } finally {
      try {
        reader.releaseLock()
      } catch {
        // Ignore release errors when already cancelled.
      }
      this.close()
    }
  }

  private dispatchLine(line: string): void {
    let parsed: unknown
    try {
      parsed = JSON.parse(line)
    } catch {
      return
    }
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return
    const msg = parsed as Record<string, unknown>

    const hasMethod = typeof msg.method === 'string'
    const hasId = msg.id !== undefined && msg.id !== null

    if (hasMethod && hasId) {
      void this.answerIncomingRequest(msg.id as string | number, msg.method as string, msg.params)
      return
    }

    if (hasId && typeof msg.id === 'number') {
      const pending = this.pending.get(msg.id)
      if (!pending) return
      this.pending.delete(msg.id)
      if (pending.timer) clearTimeout(pending.timer)

      const errObj = msg.error
      if (errObj && typeof errObj === 'object') {
        const rec = errObj as Record<string, unknown>
        const code = typeof rec.code === 'number' ? rec.code : -32000
        const message = typeof rec.message === 'string' ? rec.message : 'ACP error'
        pending.reject(new RpcError(code, message))
      } else {
        pending.resolve(msg.result)
      }
      return
    }

    if (hasMethod && this.onNotification) {
      const params =
        msg.params && typeof msg.params === 'object' && !Array.isArray(msg.params)
          ? (msg.params as Record<string, unknown>)
          : {}
      if (msg.method === '$/cancel_request') {
        this.incoming.get(params.requestId as string | number)?.abort()
        return
      }
      this.onNotification(msg.method as string, params)
    }
  }

  private async answerIncomingRequest(
    id: string | number,
    method: string,
    rawParams: unknown
  ): Promise<void> {
    const handler = this.handlers.get(method)
    const params =
      rawParams && typeof rawParams === 'object' && !Array.isArray(rawParams)
        ? (rawParams as Record<string, unknown>)
        : {}

    const controller = new AbortController()
    this.incoming.set(id, controller)
    let reply: Record<string, unknown>
    try {
      if (!handler) {
        throw new RpcError(-32601, `Method not found: ${method}`)
      }
      reply = { result: await handler(params, controller.signal) }
    } catch (err) {
      if (err instanceof RpcError) {
        reply = { error: { code: err.code, message: err.message } }
      } else {
        const message = err instanceof Error ? err.message : String(err)
        reply = { error: { code: -32603, message: message || 'Internal error' } }
      }
    } finally {
      this.incoming.delete(id)
    }

    if (!this._closed) {
      try {
        this.sendRaw({ jsonrpc: '2.0', id, ...reply })
      } catch {
        // Ignore write error if stream closed concurrently.
      }
    }
  }
}
