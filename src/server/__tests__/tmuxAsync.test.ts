// runTmuxAsync: non-blocking tmux runner with the same contract as the sync one
// (stdout on success, stderr text on failure, TmuxTimeoutError on timeout).
import { afterEach, beforeEach, describe, expect, test } from 'bun:test'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { config } from '../config'
import { runTmuxAsync } from '../SessionManager'
import { TmuxTimeoutError } from '../tmuxTimeout'

let tempDir = ''
let originalPath: string | undefined
let originalTimeout = 0

function installFakeTmux(body: string) {
  fs.writeFileSync(path.join(tempDir, 'tmux'), `#!/bin/sh\n${body}\n`, { mode: 0o755 })
}

beforeEach(() => {
  tempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'agentboard-tmux-async-'))
  originalPath = process.env.PATH
  process.env.PATH = `${tempDir}:${originalPath ?? ''}`
  originalTimeout = config.tmuxTimeoutMs
})

afterEach(() => {
  process.env.PATH = originalPath
  config.tmuxTimeoutMs = originalTimeout
  fs.rmSync(tempDir, { recursive: true, force: true })
})

describe('runTmuxAsync', () => {
  test('resolves stdout and passes arguments through', async () => {
    installFakeTmux('printf "%s|" "$@"; echo')
    await expect(runTmuxAsync(['display-message', '-p', '#{pid}'])).resolves.toBe(
      'display-message|-p|#{pid}|\n'
    )
  })

  test('rejects with stderr text on non-zero exit', async () => {
    installFakeTmux('echo "can\'t find session: =agentboard" >&2; exit 1')
    await expect(runTmuxAsync(['has-session'])).rejects.toThrow(
      "can't find session: =agentboard"
    )
  })

  test("rejects with 'tmux command failed' when stderr is empty", async () => {
    installFakeTmux('exit 1')
    await expect(runTmuxAsync(['has-session'])).rejects.toThrow('tmux command failed')
  })

  test('rejects with TmuxTimeoutError when tmux outlives the timeout', async () => {
    config.tmuxTimeoutMs = 150
    installFakeTmux('exec sleep 5')
    const started = performance.now()
    await expect(runTmuxAsync(['list-windows'])).rejects.toBeInstanceOf(TmuxTimeoutError)
    expect(performance.now() - started).toBeLessThan(2000)
  })

  test('does not block the event loop while tmux runs', async () => {
    installFakeTmux('sleep 0.3; echo done')
    let ticks = 0
    const timer = setInterval(() => {
      ticks += 1
    }, 20)
    try {
      await expect(runTmuxAsync(['list-windows'])).resolves.toBe('done\n')
    } finally {
      clearInterval(timer)
    }
    expect(ticks).toBeGreaterThanOrEqual(5)
  })
})
