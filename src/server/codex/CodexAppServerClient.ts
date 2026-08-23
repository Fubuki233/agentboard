/**
 * Line-delimited JSON-RPC client for a single `codex app-server` transport.
 */

import { spawn, type ChildProcessWithoutNullStreams } from 'node:child_process'
import { EventEmitter } from 'node:events'
import { createConnection, type Socket } from 'node:net'

type RequestId = string | number

interface RpcEnvelope {
  id?: RequestId
  method?: string
  params?: unknown
  result?: unknown
  error?: { code?: number; message?: string; data?: unknown }
}

interface PendingRequest {
  resolve: (value: unknown) => void
  reject: (error: Error) => void
}

export interface CodexServerRequest {
  id: RequestId
  method: string
  params: Record<string, unknown>
}

export interface CodexServerNotification {
  method: string
  params: Record<string, unknown>
}

export class CodexAppServerClient extends EventEmitter {
  private socket: Socket | null = null
  private child: ChildProcessWithoutNullStreams | null = null
  private buffer = ''
  private stderr = ''
  private nextId = 1
  private pending = new Map<RequestId, PendingRequest>()
  private initialized = false

  async connect(endpoint: string, options: { cwd?: string } = {}): Promise<void> {
    if ((this.socket && !this.socket.destroyed) || this.child) return

    if (endpoint === 'stdio://') {
      await this.connectStdio(options.cwd)
    } else {
      await this.connectSocket(endpoint)
    }

    if (!this.initialized) {
      await this.request('initialize', {
        clientInfo: {
          name: 'agentboard',
          title: 'AgentBoard',
          version: '0.1.0',
        },
        capabilities: {
          experimentalApi: true,
          requestAttestation: false,
        },
      })
      this.notify('initialized', {})
      this.initialized = true
    }
  }

  private async connectSocket(socketPath: string): Promise<void> {
    this.buffer = ''

    await new Promise<void>((resolve, reject) => {
      const socket = createConnection(socketPath)
      const onError = (error: Error) => {
        socket.destroy()
        reject(error)
      }
      socket.once('error', onError)
      socket.once('connect', () => {
        socket.off('error', onError)
        this.socket = socket
        this.bindSocket(socket)
        resolve()
      })
    })
  }

  private async connectStdio(cwd?: string): Promise<void> {
    this.buffer = ''
    this.stderr = ''
    const command = process.env.AGENTBOARD_CODEX_COMMAND?.trim() || 'codex'
    const child = spawn(command, ['app-server', '--stdio'], {
      cwd,
      env: process.env,
      stdio: ['pipe', 'pipe', 'pipe'],
    })
    this.child = child
    child.stdout.setEncoding('utf8')
    child.stdout.on('data', (chunk: string) => this.consume(chunk))
    child.stderr.setEncoding('utf8')
    child.stderr.on('data', (chunk: string) => {
      this.stderr = `${this.stderr}${chunk}`.slice(-8192)
    })
    child.on('close', (code, signal) => {
      if (this.child !== child) return
      this.child = null
      this.initialized = false
      const detail = this.stderr.trim()
      const reason = signal ? `signal ${signal}` : `code ${code ?? 'unknown'}`
      const error = new Error(
        `Codex App Server exited with ${reason}${detail ? `: ${detail}` : ''}`
      )
      this.rejectPending(error)
      this.emit('error', error)
      this.emit('close')
    })

    await new Promise<void>((resolve, reject) => {
      const onSpawn = () => {
        child.off('error', onError)
        resolve()
      }
      const onError = (error: Error) => {
        if (this.child === child) this.child = null
        child.off('spawn', onSpawn)
        reject(error)
      }
      child.once('spawn', onSpawn)
      child.once('error', onError)
    })
    child.on('error', (error) => {
      if (this.child === child) this.child = null
      this.rejectPending(error)
      this.emit('error', error)
    })
  }

  request<T = unknown>(method: string, params: unknown = {}): Promise<T> {
    const id = this.nextId++
    return new Promise<T>((resolve, reject) => {
      this.pending.set(id, {
        resolve: resolve as (value: unknown) => void,
        reject,
      })
      try {
        this.write({ id, method, params })
      } catch (error) {
        this.pending.delete(id)
        reject(error instanceof Error ? error : new Error(String(error)))
      }
    })
  }

  notify(method: string, params: unknown = {}): void {
    this.write({ method, params })
  }

  respond(id: RequestId, result: unknown): void {
    this.write({ id, result })
  }

  close(): void {
    this.socket?.destroy()
    this.socket = null
    if (this.child) {
      const child = this.child
      this.child = null
      child.kill()
    }
    this.initialized = false
    this.rejectPending(new Error('Codex App Server connection closed'))
  }

  private bindSocket(socket: Socket): void {
    socket.setEncoding('utf8')
    socket.on('data', (chunk: string) => this.consume(chunk))
    socket.on('error', (error) => this.emit('error', error))
    socket.on('close', () => {
      if (this.socket === socket) this.socket = null
      this.initialized = false
      this.rejectPending(new Error('Codex App Server connection closed'))
      this.emit('close')
    })
  }

  private consume(chunk: string): void {
    this.buffer += chunk
    while (true) {
      const newline = this.buffer.indexOf('\n')
      if (newline < 0) return
      const line = this.buffer.slice(0, newline).trim()
      this.buffer = this.buffer.slice(newline + 1)
      if (!line) continue
      try {
        this.handleEnvelope(JSON.parse(line) as RpcEnvelope)
      } catch (error) {
        this.emit('error', error instanceof Error ? error : new Error(String(error)))
      }
    }
  }

  private handleEnvelope(message: RpcEnvelope): void {
    if (message.id !== undefined && !message.method) {
      const pending = this.pending.get(message.id)
      if (!pending) return
      this.pending.delete(message.id)
      if (message.error) {
        pending.reject(new Error(message.error.message || 'Codex App Server request failed'))
      } else {
        pending.resolve(message.result)
      }
      return
    }

    if (!message.method) return
    const params = isRecord(message.params) ? message.params : {}
    if (message.id !== undefined) {
      this.emit('request', {
        id: message.id,
        method: message.method,
        params,
      } satisfies CodexServerRequest)
      return
    }
    this.emit('notification', {
      method: message.method,
      params,
    } satisfies CodexServerNotification)
  }

  private write(message: RpcEnvelope): void {
    const line = `${JSON.stringify(message)}\n`
    if (this.socket && !this.socket.destroyed) {
      this.socket.write(line)
      return
    }
    if (this.child?.stdin.writable) {
      this.child.stdin.write(line)
      return
    }
    throw new Error('Codex App Server is not connected')
  }

  private rejectPending(error: Error): void {
    for (const request of this.pending.values()) request.reject(error)
    this.pending.clear()
  }
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return Boolean(value && typeof value === 'object' && !Array.isArray(value))
}
