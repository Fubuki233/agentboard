/**
 * terminal-size-sync.integration.test.ts - Real server, real tmux (private
 * TMUX_TMPDIR), one WebSocket. Checks that the size a browser terminal reports
 * (in terminal-attach and in terminal-resize) ends up as the size of the server
 * side tmux client pty, observed via `tmux list-clients`.
 * Contract v1 acceptance cases A1, A2, A3 and the original 80x24 defect.
 * Must run in its own process (see ISOLATED_REAL_TMUX_FILES in scripts/test-runner.ts).
 */
import { afterAll, afterEach, beforeAll, describe, expect, test } from 'bun:test'
import fs from 'node:fs'
import net from 'node:net'
import os from 'node:os'
import path from 'node:path'
import { createBrowserWebSocket } from './websocketTestClient'
import {
  canBindLocalhost,
  createTmuxTmpDir,
  isTmuxAvailable,
  waitForTmuxWindows,
} from './testEnvironment'

const testHost = '127.0.0.1'

type Msg = { type: string; channel?: string; sessionId?: string; [key: string]: unknown }

if (!isTmuxAvailable() || !canBindLocalhost()) {
  test.skip('tmux or localhost sockets unavailable - skipping size sync integration test', () => {})
} else {
  describe('terminal size sync', () => {
    const sessionName = `agentboard-size-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`
    const dbPath = path.join(os.tmpdir(), `agentboard-size-${process.pid}-${Date.now()}.db`)
    let serverProcess: ReturnType<typeof Bun.spawn> | null = null
    let port = 0
    let tmuxTmpDir = ''
    const targets: string[] = []
    const ids: string[] = []

    const openSockets: WebSocket[] = []
    afterEach(() => {
      for (const ws of openSockets.splice(0)) ws.close()
    })

    const tmuxEnv = () => ({ ...process.env, TMUX_TMPDIR: tmuxTmpDir })

    /** Sizes (cols x rows) of the server-side tmux clients created for this test's sessions. */
    function clientSizes(): string[] {
      const result = Bun.spawnSync(['tmux', 'list-clients', '-F', '#{session_name} #{client_width}x#{client_height}'], {
        env: tmuxEnv(),
        stdout: 'pipe',
        stderr: 'ignore',
      })
      return result.stdout
        .toString()
        .split('\n')
        .filter((line) => line.startsWith(`${sessionName}-ws-`))
        .map((line) => line.split(' ')[1])
    }

    function groupedSessionCount(): number {
      const result = Bun.spawnSync(['tmux', 'list-sessions', '-F', '#{session_name}'], {
        env: tmuxEnv(),
        stdout: 'pipe',
        stderr: 'ignore',
      })
      return result.stdout
        .toString()
        .split('\n')
        .filter((name) => name.startsWith(`${sessionName}-ws-`)).length
    }

    beforeAll(async () => {
      tmuxTmpDir = createTmuxTmpDir('agentboard-size-')
      Bun.spawnSync(['tmux', 'new-session', '-d', '-s', sessionName, '-x', '120', '-y', '40', 'sleep 3600'], {
        stdout: 'ignore',
        stderr: 'ignore',
        env: tmuxEnv(),
      })
      Bun.spawnSync(['tmux', 'new-window', '-d', '-t', sessionName, 'sleep 3600'], {
        stdout: 'ignore',
        stderr: 'ignore',
        env: tmuxEnv(),
      })
      await waitForTmuxWindows(sessionName, tmuxEnv())
      const windows = Bun.spawnSync(['tmux', 'list-windows', '-t', sessionName, '-F', '#{session_name}:#{window_id}'], {
        env: tmuxEnv(),
        stdout: 'pipe',
      })
        .stdout.toString()
        .split('\n')
        .filter(Boolean)
      if (windows.length < 2) throw new Error('expected two tmux windows')
      port = await getFreePort()
      serverProcess = Bun.spawn(['bun', 'src/server/index.ts'], {
        cwd: process.cwd(),
        env: {
          ...process.env,
          PORT: String(port),
          TMUX_SESSION: sessionName,
          DISCOVER_PREFIXES: '',
          AGENTBOARD_LOG_POLL_MS: '0',
          AGENTBOARD_DB_PATH: dbPath,
          AGENTBOARD_LOG_MATCH_WORKER: 'false',
          TMUX_TMPDIR: tmuxTmpDir,
        },
        stdout: 'pipe',
        stderr: 'pipe',
      })
      drain(serverProcess.stdout)
      drain(serverProcess.stderr)
      await waitForHealth(port, serverProcess)
      await waitUntil(
        async () => {
          const sessions = (await (await fetch(`http://${testHost}:${port}/api/sessions`)).json()) as Array<{
            id: string
            tmuxWindow: string
          }>
          const found = windows.map((w) => sessions.find((s) => s.tmuxWindow === w))
          if (found.some((s) => !s)) return undefined
          targets.push(...windows)
          ids.push(...found.map((s) => s!.id))
          return true
        },
        'both windows discovered',
        20000
      )
    }, 60000)

    afterAll(async () => {
      try {
        serverProcess?.kill()
        await serverProcess?.exited
      } catch {
        // ignore
      }
      Bun.spawnSync(['tmux', 'kill-server'], { stdout: 'ignore', stderr: 'ignore', env: tmuxEnv() })
      try {
        fs.rmSync(tmuxTmpDir, { recursive: true, force: true })
        fs.unlinkSync(dbPath)
      } catch {
        // ignore
      }
    })

    async function connect() {
      await waitUntil(() => (groupedSessionCount() === 0 ? true : undefined), 'previous connections cleaned up', 10000)
      const ws = createBrowserWebSocket(`ws://${testHost}:${port}/ws`)
      const messages: Msg[] = []
      ws.onmessage = (event) => {
        try {
          messages.push(JSON.parse(String(event.data)) as Msg)
        } catch {
          // ignore
        }
      }
      await new Promise<void>((resolve, reject) => {
        ws.onopen = () => resolve()
        ws.onerror = () => reject(new Error('ws error'))
      })
      await waitUntil(() => (groupedSessionCount() === 1 ? true : undefined), 'main terminal session', 10000)
      openSockets.push(ws)
      const send = (m: Record<string, unknown>) => ws.send(JSON.stringify(m))
      const waitReady = (sessionId: string) =>
        waitUntil(
          () => messages.find((m) => m.type === 'terminal-ready' && m.sessionId === sessionId && m.channel === 'pane'),
          `terminal-ready for ${sessionId}`,
          15000
        )
      return { ws, messages, send, waitReady }
    }

    const attach = (index: number, cols: number, rows: number) => ({
      type: 'terminal-attach',
      sessionId: ids[index],
      tmuxTarget: targets[index],
      cols,
      rows,
      channel: 'pane',
    })
    const resize = (sessionId: string, cols: number, rows: number) => ({
      type: 'terminal-resize',
      sessionId,
      cols,
      rows,
      channel: 'pane',
    })
    const settle = () => new Promise((r) => setTimeout(r, 800))

    test('original defect: attach carrying 80x24 followed immediately by the real size ends at the real size', async () => {
      const c = await connect()
      c.send(attach(0, 80, 24))
      c.send(resize(ids[0], 92, 53))
      await c.waitReady(ids[0])
      await settle()
      expect(clientSizes()).toContain('92x53')
    }, 40000)

    test('A1: a resize sent while the attach is in flight wins over the size in the attach message', async () => {
      const c = await connect()
      c.send(attach(0, 120, 40))
      c.send(resize(ids[0], 100, 30))
      await c.waitReady(ids[0])
      await settle()
      const sizes = clientSizes()
      expect(sizes).toContain('100x30')
      expect(sizes).not.toContain('120x40')
    }, 40000)

    test('A2: a resize for a session that is neither attached nor attaching is ignored', async () => {
      const c = await connect()
      c.send(attach(0, 110, 35))
      c.send(resize('not-the-attached-session', 70, 20)) // while the attach is in flight
      await c.waitReady(ids[0])
      c.send(resize(ids[1], 71, 21)) // a real but unattached session, after the attach completed
      c.send(resize('not-the-attached-session', 72, 22))
      await settle()
      const sizes = clientSizes()
      expect(sizes).toContain('110x35')
      for (const bad of ['70x20', '71x21', '72x22']) expect(sizes).not.toContain(bad)
    }, 40000)

    test('A3: a resize recorded for an earlier attach does not leak into the next attach of another session', async () => {
      const c = await connect()
      c.send(attach(0, 100, 30))
      c.send(resize(ids[0], 90, 25))
      c.send(attach(1, 130, 45))
      await c.waitReady(ids[1])
      await settle()
      const sizes = clientSizes()
      expect(sizes).toContain('130x45')
      expect(sizes).not.toContain('90x25')
      expect(sizes).not.toContain('100x30')
    }, 40000)
  })
}

async function waitUntil<T>(fn: () => T | undefined | false | Promise<T | undefined | false>, what: string, timeoutMs: number): Promise<T> {
  const start = Date.now()
  while (Date.now() - start < timeoutMs) {
    const v = await fn()
    if (v) return v
    await new Promise((r) => setTimeout(r, 50))
  }
  throw new Error(`Timed out waiting for ${what}`)
}

async function getFreePort(): Promise<number> {
  return await new Promise((resolve, reject) => {
    const server = net.createServer()
    server.unref()
    server.once('error', reject)
    server.listen({ port: 0, host: testHost }, () => {
      const address = server.address()
      if (address && typeof address === 'object') server.close(() => resolve(address.port))
      else server.close(() => reject(new Error('no port')))
    })
  })
}

async function waitForHealth(port: number, proc: ReturnType<typeof Bun.spawn>) {
  const start = Date.now()
  while (Date.now() - start < 60000) {
    if (proc.exitCode !== null) throw new Error(`server exited ${proc.exitCode}`)
    try {
      if ((await fetch(`http://${testHost}:${port}/api/health`)).ok) return
    } catch {
      // retry
    }
    await new Promise((r) => setTimeout(r, 100))
  }
  throw new Error('server not healthy')
}

function drain(stream: ReadableStream<Uint8Array> | number | null | undefined) {
  if (!stream || typeof stream === 'number') return
  const reader = stream.getReader()
  void (async () => {
    while (!(await reader.read()).done) {
      // drain
    }
  })()
}
