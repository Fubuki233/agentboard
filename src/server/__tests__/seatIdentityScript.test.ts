import { describe, expect, test, beforeEach, afterEach } from 'bun:test'
import { mkdtempSync, mkdirSync, writeFileSync, readFileSync, rmSync, existsSync, chmodSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { SEAT_IDENTITY_SCRIPT } from '../seatIdentityHooks'

const IDENTITY = 'Seat: Ann\nsecond "line"'

describe('seat identity hook script (A6)', () => {
  let root: string
  let script: string
  let log: string
  beforeEach(() => {
    root = mkdtempSync(join(tmpdir(), 'seat-script-'))
    mkdirSync(join(root, 'bin'))
    mkdirSync(join(root, 'home'))
    script = join(root, 'seat-identity.sh')
    log = join(root, 'tmux.log')
    writeFileSync(script, SEAT_IDENTITY_SCRIPT, { mode: 0o755 })
    const stub = `#!/bin/sh
case "$1" in
  show-options) case "$*" in *@agentboard_identity*) printf '%s\\n' '${JSON.stringify(IDENTITY).replace(/'/g, "'\\''")}' ;; esac ;;
  set-option) for a in "$@"; do printf '%s\\n' "$a"; done >> '${log}' ; echo --- >> '${log}' ;;
esac
`
    writeFileSync(join(root, 'bin', 'tmux'), stub)
    chmodSync(join(root, 'bin', 'tmux'), 0o755)
  })
  afterEach(() => rmSync(root, { recursive: true, force: true }))

  function run(args: string[], opts: { pane?: boolean; stdin?: string } = {}) {
    const env: Record<string, string> = {
      PATH: `${join(root, 'bin')}:/usr/bin:/bin`,
      HOME: join(root, 'home'),
    }
    if (opts.pane !== false) {
      env.TMUX = '/tmp/dummy,1,0'
      env.TMUX_PANE = '%1'
    }
    const r = Bun.spawnSync(['sh', script, ...args], {
      env,
      stdin: new TextEncoder().encode(opts.stdin ?? ''),
    })
    return { code: r.exitCode, out: r.stdout.toString(), err: r.stderr.toString() }
  }

  test('claude mode prints additionalContext; no TMUX_PANE prints nothing', () => {
    const r = run(['claude'])
    expect(r.code).toBe(0)
    const parsed = JSON.parse(r.out)
    expect(parsed.hookSpecificOutput.hookEventName).toBe('UserPromptSubmit')
    expect(parsed.hookSpecificOutput.additionalContext).toBe(IDENTITY)

    const none = run(['claude'], { pane: false })
    expect(none.code).toBe(0)
    expect(none.out.trim()).toBe('')
  })

  test('agy injects once per conversation; set writes option; unknown field exits 2', () => {
    const stdin = JSON.stringify({ conversationId: 'c1' })
    const first = JSON.parse(run(['agy'], { stdin }).out)
    expect(first.injectSteps[0].systemMessage.systemMessage).toBe(IDENTITY)
    expect(existsSync(join(root, 'home', '.agentboard', 'hooks', 'state', 'agy-c1'))).toBe(true)
    expect(JSON.parse(run(['agy'], { stdin }).out)).toEqual({})

    const id = '0123abcd-4567-89ab-cdef-0123456789ab'
    const set = run(['set', 'notion', id])
    expect(set.code).toBe(0)
    const logged = readFileSync(log, 'utf8')
    expect(logged).toContain('@agentboard_set_notion_user_id')
    expect(logged).toContain(id)

    writeFileSync(log, '')
    expect(run(['set', 'email', 'a@x.co', 'b@y.io']).code).toBe(0)
    let l = readFileSync(log, 'utf8')
    expect(l).toContain('@agentboard_set_emails')
    expect(l).toContain('a@x.co b@y.io')
    writeFileSync(log, '')
    run(['add', 'email', 'c@z.io'])
    l = readFileSync(log, 'utf8')
    expect(l).toContain('@agentboard_add_email')
    expect(l).toContain('c@z.io')

    expect(run(['set', 'bogus', 'x']).code).toBe(2)
  })
})
