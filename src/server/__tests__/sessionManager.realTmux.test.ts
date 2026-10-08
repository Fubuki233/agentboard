import { afterEach, beforeEach, describe, expect, test } from 'bun:test'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { SessionManager, runTmuxAsync } from '../SessionManager'
import { spawnSync } from 'bun'

/**
 * A9: real-tmux integration test
 * - Isolated tmux server via TMUX_TMPDIR with TMUX unset
 * - Create session with Bun.spawnSync(['tmux', 'new-session', ...])
 * - SessionManager(name, default runners) -> ensureSessionAsync twice
 * - Second call issues no sync tmux (spy wrapping runTmux override)
 * - Fingerprint non-null on both calls
 * - Skip if tmux absent
 * - Kill isolated server afterwards
 */

let tmuxTmpDir = ''
let originalTmuxEnv: string | undefined
let originalTmux: string | undefined

const tmuxPresent = Bun.which('tmux') !== null

beforeEach(() => {
  if (!tmuxPresent) return

  tmuxTmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'agentboard-realTmux-'))
  originalTmuxEnv = process.env.TMUX_TMPDIR
  originalTmux = process.env.TMUX
  process.env.TMUX_TMPDIR = tmuxTmpDir
  delete process.env.TMUX
})

afterEach(() => {
  if (!tmuxPresent) return

  // Kill the isolated tmux server
  try {
    spawnSync(['tmux', 'kill-server'], {
      env: { TMUX_TMPDIR: tmuxTmpDir },
      stdio: ['ignore', 'ignore', 'ignore'],
    })
  } catch {
    // Ignore cleanup errors
  }

  // Restore env
  if (originalTmuxEnv !== undefined) {
    process.env.TMUX_TMPDIR = originalTmuxEnv
  } else {
    delete process.env.TMUX_TMPDIR
  }
  if (originalTmux !== undefined) {
    process.env.TMUX = originalTmux
  } else {
    delete process.env.TMUX
  }

  // Cleanup
  if (tmuxTmpDir && fs.existsSync(tmuxTmpDir)) {
    fs.rmSync(tmuxTmpDir, { recursive: true, force: true })
  }
})

describe('SessionManager real-tmux integration', () => {
  test.skipIf(!tmuxPresent)('A9: ensureSessionAsync with real tmux server uses fast path on second call', async () => {

    const sessionName = `test-${Date.now()}`

    // Create a session in the isolated server
    const createResult = spawnSync(
      ['tmux', 'new-session', '-d', '-s', sessionName],
      {
        env: { TMUX_TMPDIR: tmuxTmpDir },
        stdio: ['ignore', 'ignore', 'ignore'],
      }
    )
    expect(createResult.exitCode).toBe(0)

    // Track sync runner calls
    let syncRunnerCallCount = 0
    const syncRunnerSpy = (args: string[]) => {
      syncRunnerCallCount++
      // Delegate to real sync runner
      const result = spawnSync(['tmux', ...args], {
        env: { TMUX_TMPDIR: tmuxTmpDir },
      })
      if (result.exitCode !== 0) {
        const stderr = Buffer.isBuffer(result.stderr)
          ? result.stderr.toString('utf8')
          : String(result.stderr || '')
        throw new Error(stderr || 'tmux command failed')
      }
      return Buffer.isBuffer(result.stdout)
        ? result.stdout.toString('utf8')
        : String(result.stdout || '')
    }

    // Spy only on the sync runner; the probe uses the real async runner, which
    // reaches the isolated server through process.env.TMUX_TMPDIR.
    const manager = new SessionManager(sessionName, {
      runTmux: syncRunnerSpy,
      runTmuxAsync,
    })

    // First call: should run sync path
    const firstResult = await manager.ensureSessionAsync()
    expect(firstResult).toBeDefined()
    expect(syncRunnerCallCount).toBeGreaterThan(0)

    const syncCallsAfterFirst = syncRunnerCallCount

    // Second call: should use fast path (no new sync calls beyond setup)
    const secondResult = await manager.ensureSessionAsync()
    expect(secondResult).toBeDefined()

    // Unchanged server pid + session id: the second call is a single async
    // probe and must not touch the sync runner at all.
    expect(syncRunnerCallCount).toBe(syncCallsAfterFirst)
  })
})
