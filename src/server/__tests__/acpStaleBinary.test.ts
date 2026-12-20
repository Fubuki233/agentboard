import fs from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { afterEach, beforeEach, describe, expect, test } from 'bun:test'
import { AcpProcess } from '../acp/process'
import { isProcessExecutableReplaced } from '../acp/staleBinary'

const FAKE_AGENT_SCRIPT = `
import fs from 'node:fs'
fs.appendFileSync(process.argv[2], process.pid + '\\n')
let buffer = ''
process.stdin.setEncoding('utf8')
process.stdin.on('end', () => process.exit(0))
function writeLine(obj) {
  process.stdout.write(JSON.stringify(obj) + '\\n')
}
process.stdin.on('data', (chunk) => {
  buffer += chunk
  let idx = buffer.indexOf('\\n')
  while (idx >= 0) {
    const line = buffer.slice(0, idx).trim()
    buffer = buffer.slice(idx + 1)
    idx = buffer.indexOf('\\n')
    if (!line) continue
    const msg = JSON.parse(line)
    if (msg.method === 'initialize') {
      writeLine({ jsonrpc: '2.0', id: msg.id, result: { protocolVersion: 1, agentCapabilities: {} } })
    } else if (msg.method === 'session/new') {
      writeLine({ jsonrpc: '2.0', id: msg.id, result: { sessionId: 'stale-sess-' + process.pid } })
    }
  }
})
`

function isAlive(pid: number): boolean {
  try {
    process.kill(pid, 0)
    return true
  } catch {
    return false
  }
}

async function waitUntil(check: () => boolean, label: string): Promise<void> {
  const deadline = Date.now() + 5000
  while (Date.now() < deadline) {
    if (check()) return
    await new Promise((r) => setTimeout(r, 20))
  }
  throw new Error(`timed out waiting for ${label}`)
}

describe('isProcessExecutableReplaced', () => {
  test('detects the " (deleted)" suffix and fails safe', () => {
    expect(isProcessExecutableReplaced(123, () => '/home/x/.local/bin/agy.3.old (deleted)')).toBe(true)
    expect(isProcessExecutableReplaced(123, () => '/usr/bin/agy')).toBe(false)
    expect(
      isProcessExecutableReplaced(123, () => {
        throw new Error('ENOENT')
      })
    ).toBe(false)
    let asked = ''
    isProcessExecutableReplaced(321, (p) => {
      asked = p
      return '/x'
    })
    expect(asked).toBe('/proc/321/exe')
    for (const pid of [0, -1, 1.5, Number.NaN]) {
      expect(isProcessExecutableReplaced(pid, () => '/x (deleted)')).toBe(false)
    }
  })
})

describe('AcpProcess stale binary recycle', () => {
  const localUser = os.userInfo().username
  let tmpDir: string
  let pidFile: string
  let proc: AcpProcess
  let asked: number[]
  let replaced: boolean

  async function pids(): Promise<number[]> {
    const raw = await fs.readFile(pidFile, 'utf8').catch(() => '')
    return raw.split('\n').filter(Boolean).map(Number)
  }

  beforeEach(async () => {
    tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), 'ab-acp-stale-'))
    const scriptPath = path.join(tmpDir, 'fake-agent.mjs')
    pidFile = path.join(tmpDir, 'pids.txt')
    await fs.writeFile(scriptPath, FAKE_AGENT_SCRIPT, 'utf8')
    asked = []
    replaced = true
    proc = new AcpProcess(
      { id: 'agy', name: 'Mock AGY', command: [process.execPath, scriptPath, pidFile], idleMinutes: 0 },
      localUser,
      {
        isExecutableReplaced: (pid) => {
          asked.push(pid)
          return replaced
        },
      }
    )
  })

  afterEach(async () => {
    await proc.stop()
    await fs.rm(tmpDir, { recursive: true, force: true })
  })

  test('idle process with replaced binary is restarted on next openSession', async () => {
    await proc.ensureStarted(tmpDir)
    const [pid1] = await pids()
    expect(pid1).toBeGreaterThan(0)

    const opened = await proc.openSession(tmpDir)
    const all = await pids()
    expect(all).toHaveLength(2)
    const pid2 = all[1]!
    expect(pid2).not.toBe(pid1!)
    expect(asked).toContain(pid1!)
    await waitUntil(() => !isAlive(pid1!), 'old process exit')
    expect(isAlive(pid2)).toBe(true)
    expect(proc.running).toBe(true)
    expect(opened.sessionId).toBe(`stale-sess-${pid2}`)
  })

  test('busy turn or background work keeps the old process', async () => {
    await proc.ensureStarted(tmpDir)
    const [pid1] = await pids()
    const sessions = (proc as unknown as { sessions: Map<string, unknown> }).sessions

    sessions.set('s', { turn: {}, tasks: { activeCount: 0 } })
    await proc.ensureStarted(tmpDir)
    expect(await pids()).toEqual([pid1!])
    expect(isAlive(pid1!)).toBe(true)

    sessions.set('s', { turn: null, tasks: { activeCount: 1 } })
    await proc.ensureStarted(tmpDir)
    expect(await pids()).toEqual([pid1!])
    expect(isAlive(pid1!)).toBe(true)
    sessions.clear()
  })

  test('concurrent ensureStarted calls share one restart', async () => {
    await proc.ensureStarted(tmpDir)
    await Promise.all([proc.ensureStarted(tmpDir), proc.ensureStarted(tmpDir), proc.ensureStarted(tmpDir)])
    expect(await pids()).toHaveLength(2)
    expect(proc.running).toBe(true)
  })
})
