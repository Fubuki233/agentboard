import { describe, expect, test, beforeEach, afterEach } from 'bun:test'
import { mkdtempSync, mkdirSync, readFileSync, writeFileSync, rmSync, statSync, existsSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { installSeatIdentityHooks } from '../seatIdentityHooks'

describe('seatIdentityHooks installer (A5)', () => {
  let root: string
  let paths: Parameters<typeof installSeatIdentityHooks>[0]
  beforeEach(() => {
    root = mkdtempSync(join(tmpdir(), 'seat-hooks-'))
    mkdirSync(join(root, 'claude'))
    mkdirSync(join(root, 'codex'))
    mkdirSync(join(root, 'gemini', 'config'), { recursive: true })
    paths = {
      scriptPath: join(root, 'ab', 'hooks', 'seat-identity.sh'),
      claudeSettingsPath: join(root, 'claude', 'settings.json'),
      codexHooksPath: join(root, 'codex', 'hooks.json'),
      agyHooksPath: join(root, 'gemini', 'config', 'hooks.json'),
    }
  })
  afterEach(() => rmSync(root, { recursive: true, force: true }))

  test('claude entry added once, other keys preserved, script 0755', () => {
    writeFileSync(paths.claudeSettingsPath, JSON.stringify({ theme: 'dark', hooks: { Stop: [{ hooks: [] }] } }))
    const first = installSeatIdentityHooks(paths)
    expect(first.claude).toBe('added')
    expect(first.script).toBe('written')
    const cfg = JSON.parse(readFileSync(paths.claudeSettingsPath, 'utf8'))
    expect(cfg.theme).toBe('dark')
    expect(cfg.hooks.Stop).toEqual([{ hooks: [] }])
    expect(cfg.hooks.UserPromptSubmit).toHaveLength(1)
    const hook = cfg.hooks.UserPromptSubmit[0].hooks[0]
    expect(hook.type).toBe('command')
    expect(hook.command).toContain('seat-identity.sh')
    expect(hook.command.trim().endsWith('claude')).toBe(true)
    expect(hook.timeout).toBe(5)
    expect(statSync(paths.scriptPath).mode & 0o777).toBe(0o755)

    const second = installSeatIdentityHooks(paths)
    expect(second.claude).toBe('present')
    expect(second.script).toBe('unchanged')
    const again = JSON.parse(readFileSync(paths.claudeSettingsPath, 'utf8'))
    expect(again.hooks.UserPromptSubmit).toHaveLength(1)
  })

  test('invalid JSON errors untouched, missing dir skipped, agy and codex written', () => {
    writeFileSync(paths.claudeSettingsPath, '{not json')
    rmSync(join(root, 'codex'), { recursive: true })
    const r = installSeatIdentityHooks(paths)
    expect(r.claude).toBe('error')
    expect(readFileSync(paths.claudeSettingsPath, 'utf8')).toBe('{not json')
    expect(r.codex).toBe('skipped')
    expect(existsSync(paths.codexHooksPath)).toBe(false)
    expect(r.agy).toBe('added')
    const agy = JSON.parse(readFileSync(paths.agyHooksPath, 'utf8'))
    const entry = agy['agentboard-seat-identity'].PreInvocation[0]
    expect(entry.type).toBe('command')
    expect(entry.command.trim().endsWith('agy')).toBe(true)

    mkdirSync(join(root, 'codex'))
    const r2 = installSeatIdentityHooks(paths)
    expect(r2.codex).toBe('added')
    const codex = JSON.parse(readFileSync(paths.codexHooksPath, 'utf8'))
    expect(codex.hooks.UserPromptSubmit[0].hooks[0].command.trim().endsWith('codex')).toBe(true)
  })
})
