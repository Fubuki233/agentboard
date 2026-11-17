/**
 * real/terminalChannels.real.test.ts - Real server, one WebSocket, many pane
 * channels. Covers routing, tagging, limits and cleanup of channel terminals.
 * Lives in a subfolder so scripts/test-runner.ts does not batch it with files
 * that patch Bun.spawnSync/Bun.serve; terminalChannels.integration.test.ts runs it
 * in its own process.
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

type Msg = { type: string; channel?: string; [key: string]: unknown }

if (!isTmuxAvailable() || !canBindLocalhost()) {
  test.skip('tmux or localhost sockets unavailable - skipping channel integration test', () => {})
} else {
  describe('terminal channels on one connection', () => {
    const sessionName = `agentboard-chan-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`
    const dbPath = path.join(os.tmpdir(), `agentboard-chan-${process.pid}-${Date.now()}.db`)
    let serverProcess: ReturnType<typeof Bun.spawn> | null = null
    let port = 0
    let tmuxTmpDir = ''
    let windowTarget = ''
    let sessionId = ''

    const openSockets: WebSocket[] = []
    afterEach(() => {
      for (const ws of openSockets.splice(0)) ws.close()
    })

    const tmuxEnv = () => ({ ...process.env, TMUX_TMPDIR: tmuxTmpDir })

    function groupedSessions(): string[] {
      const result = Bun.spawnSync(['tmux', 'list-sessions', '-F', '#{session_name}'], {
        env: tmuxEnv(),
        stdout: 'pipe',
        stderr: 'ignore',
      })
      return result.stdout
        .toString()
        .split('\n')
        .filter((name) => name.startsWith(`${sessionName}-ws-`))
    }

    beforeAll(async () => {
      tmuxTmpDir = createTmuxTmpDir('agentboard-chan-')
      Bun.spawnSync(['tmux', 'new-session', '-d', '-s', sessionName, '-x', '120', '-y', '40', "sh -c 'for i in $(seq 120); do echo MARK_$((20+i+22-i)); done; sleep 3600'"], {
        stdout: 'ignore',
        stderr: 'ignore',
        env: tmuxEnv(),
      })
      windowTarget = (await waitForTmuxWindows(sessionName, tmuxEnv()))[0]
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
      const sessions = (await (await fetch(`http://${testHost}:${port}/api/sessions`)).json()) as Array<{
        id: string
        tmuxWindow: string
      }>
      const ours = sessions.find((s) => s.tmuxWindow === windowTarget)
      if (!ours) throw new Error(`window ${windowTarget} not discovered`)
      sessionId = ours.id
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

    /** Every connection starts its own terminal on open; channels add theirs on attach. */
    async function connect() {
      await waitUntil(() => (groupedSessions().length === 0 ? true : undefined), 'previous connections cleaned up', 10000)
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
      await waitUntil(() => (groupedSessions().length === 1 ? true : undefined), 'main terminal session', 10000)
      openSockets.push(ws)
      const send = (m: Record<string, unknown>) => ws.send(JSON.stringify(m))
      const waitFor = (pred: (m: Msg) => boolean, what: string, timeout = 8000) =>
        waitUntil(() => messages.find(pred), what, timeout)
      return { ws, messages, send, waitFor }
    }

    const attach = (channel?: string, id = sessionId) => ({
      type: 'terminal-attach',
      sessionId: id,
      tmuxTarget: windowTarget,
      cols: 120,
      rows: 40,
      ...(channel ? { channel } : {}),
    })

    test('ping with a channel is answered on the real socket without a channel', async () => {
      const c = await connect()
      c.send({ type: 'ping', seq: 41, channel: 'pane-a' })
      const pong = await c.waitFor((m) => m.type === 'pong' && (m as Msg).seq === 41, 'pong')
      expect(pong.channel).toBeUndefined()
      // And it must not have opened a channel terminal: only the main one exists.
      expect(groupedSessions()).toHaveLength(1)
      c.ws.close()
    })

    test('invalid channel names are rejected with an error', async () => {
      const c = await connect()
      for (const bad of ['bad name', '', 'a'.repeat(65), 'x/y', 5, null]) {
        const before = c.messages.length
        c.send({ type: 'terminal-attach', sessionId: 'nope', channel: bad })
        const err = await c.waitFor(
          (m) => m.type === 'error' && c.messages.indexOf(m) >= before,
          `error for ${JSON.stringify(bad)}`
        )
        expect(err.channel).toBeUndefined()
        expect(typeof err.message).toBe('string')
      }
      c.ws.close()
    })

    test('replies to a channel message carry that channel, other channels do not see them', async () => {
      const c = await connect()
      c.send({ type: 'terminal-attach', sessionId: 'does-not-exist', channel: 'pane-a' })
      const reply = await c.waitFor((m) => m.channel === 'pane-a', 'tagged reply')
      expect(reply.type).toBe('terminal-error')
      c.send({ type: 'terminal-attach', sessionId: 'does-not-exist' })
      const untagged = await c.waitFor((m) => m.type === 'terminal-error' && m.channel === undefined, 'untagged reply')
      expect(untagged.channel).toBeUndefined()
      expect(c.messages.some((m) => m.channel === 'pane-b')).toBe(false)
      c.ws.close()
    })

    test('the 33rd channel gets a too-many-panes error, existing channels keep working', async () => {
      const c = await connect()
      for (let i = 0; i < 32; i++) {
        c.send({ type: 'terminal-attach', sessionId: 'nope', channel: `c${i}` })
      }
      await c.waitFor((m) => m.channel === 'c31', 'reply on last of 32 channels')
      c.send({ type: 'terminal-attach', sessionId: 'nope', channel: 'c32' })
      const err = await c.waitFor((m) => m.type === 'error' && m.message === 'Too many terminal panes on this connection', 'limit error')
      expect(err.channel).toBeUndefined()
      expect(c.messages.some((m) => m.channel === 'c32')).toBe(false)
      const before = c.messages.length
      c.send({ type: 'terminal-attach', sessionId: 'nope', channel: 'c0' })
      await c.waitFor((m) => m.channel === 'c0' && c.messages.indexOf(m) >= before, 'existing channel still answers')
      c.ws.close()
    })

    test('closing a channel frees a slot for a new one', async () => {
      const c = await connect()
      for (let i = 0; i < 32; i++) c.send({ type: 'terminal-attach', sessionId: 'nope', channel: `c${i}` })
      await c.waitFor((m) => m.channel === 'c31', 'all open')
      c.send({ type: 'terminal-channel-close', channel: 'c5' })
      c.send({ type: 'terminal-attach', sessionId: 'nope', channel: 'fresh' })
      await c.waitFor((m) => m.channel === 'fresh', 'fresh channel accepted')
      expect(c.messages.some((m) => m.message === 'Too many terminal panes on this connection')).toBe(false)
      c.ws.close()
    })

    test('channels attach independently, output is tagged per channel, close frees one terminal', async () => {
      const c = await connect()
      c.send(attach('pane-a'))
      c.send(attach('pane-b'))
      await c.waitFor((m) => m.type === 'terminal-ready' && m.channel === 'pane-a', 'ready a', 15000)
      await c.waitFor((m) => m.type === 'terminal-ready' && m.channel === 'pane-b', 'ready b', 15000)
      // Each channel has its own connectionId, hence its own grouped tmux session.
      await waitUntil(() => (groupedSessions().length === 3 ? true : undefined), 'main + two channel tmux sessions', 8000)

      // The window printed MARK_42 many times; the scrollback replay reaches every attached channel, each time tagged
      // with its own channel and never untagged.
      const outputOf = (channel: string) =>
        c.messages
          .filter((m) => m.type === 'terminal-output' && m.channel === channel)
          .map((m) => String(m.data))
          .join('')
      await waitUntil(() => outputOf('pane-a').includes('MARK_42') || undefined, 'scrollback on pane-a', 15000)
      await waitUntil(() => outputOf('pane-b').includes('MARK_42') || undefined, 'scrollback on pane-b', 15000)
      expect(c.messages.some((m) => m.type === 'terminal-output' && m.channel === undefined)).toBe(false)

      c.send({ type: 'terminal-channel-close', channel: 'pane-a' })
      await waitUntil(() => (groupedSessions().length === 2 ? true : undefined), 'one channel session freed by close', 8000)
      c.ws.close()
    }, 40000)

    test('closing the socket cleans up every channel terminal', async () => {
      const c = await connect()
      c.send(attach('pane-x'))
      c.send(attach('pane-y'))
      await c.waitFor((m) => m.type === 'terminal-ready' && m.channel === 'pane-x', 'ready x', 15000)
      await c.waitFor((m) => m.type === 'terminal-ready' && m.channel === 'pane-y', 'ready y', 15000)
      await waitUntil(() => (groupedSessions().length === 3 ? true : undefined), 'main + two channel sessions', 8000)
      c.ws.close()
      await waitUntil(() => (groupedSessions().length === 0 ? true : undefined), 'all grouped sessions removed', 10000)
    }, 40000)
  })
}

async function waitUntil<T>(fn: () => T | undefined | false, what: string, timeoutMs: number): Promise<T> {
  const start = Date.now()
  while (Date.now() - start < timeoutMs) {
    const v = fn()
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
