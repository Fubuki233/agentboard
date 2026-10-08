import { afterEach, beforeEach, describe, expect, test } from 'bun:test'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { SessionManager } from '../SessionManager'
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
  test('A9: ensureSessionAsync with real tmux server uses fast path on second call', async () => {
    if (!tmuxPresent) {
      test.skip()
      return
    }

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

    // Create SessionManager with spying sync runner
    const manager = new SessionManager(sessionName, {
      runTmux: syncRunnerSpy,
    })

    // First call: should run sync path
    const firstResult = await manager.ensureSessionAsync()
    expect(firstResult).toBeDefined()
    expect(syncRunnerCallCount).toBeGreaterThan(0)

    const syncCallsAfterFirst = syncRunnerCallCount

    // Second call: should use fast path (no new sync calls beyond setup)
    const secondResult = await manager.ensureSessionAsync()
    expect(secondResult).toBeDefined()

    // On the fast path, ensureSessionAsync should only call async runner (display-message),
    // not the sync runner. But if the probe result is cached and matches, sync runner
    // should not be called again.
    // The exact count depends on implementation, but at minimum, second call should
    // not duplicate all the setup calls from first call.
    expect(syncRunnerCallCount).toBe(syncCallsAfterFirst)
  })
})
