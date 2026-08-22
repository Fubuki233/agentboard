import { afterEach, describe, expect, test } from 'bun:test'
import fs from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import {
  buildRemoteDirectoryListScript,
  isPathWithinHome,
  parseResolvedSystemUserPath,
  REMOTE_SYSTEM_USER_PATH_RESOLVE_SCRIPT,
} from '../systemUserPaths'

const tempRoots: string[] = []

afterEach(async () => {
  await Promise.all(tempRoots.splice(0).map((root) =>
    fs.rm(root, { recursive: true, force: true })
  ))
})

function runPython(script: string, requestedPath: string, home: string) {
  return Bun.spawnSync(['python3', '-c', script, requestedPath], {
    env: { ...process.env, HOME: home },
    stdout: 'pipe',
    stderr: 'pipe',
  })
}

describe('system user path confinement', () => {
  test('accepts only the home directory and its descendants', () => {
    expect(isPathWithinHome('/home/sr', '/home/sr')).toBe(true)
    expect(isPathWithinHome('/home/sr', '/home/sr/project')).toBe(true)
    expect(isPathWithinHome('/home/sr', '/home/sr2')).toBe(false)
    expect(isPathWithinHome('/home/sr', '/home/zyh/project')).toBe(false)
    expect(isPathWithinHome('home/sr', '/home/sr')).toBe(false)
  })

  test('resolves tilde and detects a symlink escape', async () => {
    const root = await fs.mkdtemp(path.join(os.tmpdir(), 'agentboard-user-path-'))
    tempRoots.push(root)
    const home = path.join(root, 'sr')
    const sibling = path.join(root, 'zyh')
    await fs.mkdir(home)
    await fs.mkdir(sibling)
    await fs.symlink(sibling, path.join(home, 'escape'))

    const homeResult = runPython(
      REMOTE_SYSTEM_USER_PATH_RESOLVE_SCRIPT,
      '~',
      home
    )
    expect(homeResult.exitCode).toBe(0)
    expect(parseResolvedSystemUserPath(homeResult.stdout.toString())).toEqual({
      home,
      path: home,
      withinHome: true,
    })

    const escapeResult = runPython(
      REMOTE_SYSTEM_USER_PATH_RESOLVE_SCRIPT,
      path.join(home, 'escape'),
      home
    )
    expect(escapeResult.exitCode).toBe(0)
    expect(parseResolvedSystemUserPath(escapeResult.stdout.toString())).toEqual({
      home,
      path: sibling,
      withinHome: false,
    })
  })

  test('directory listing cannot move above home or follow an escaping symlink', async () => {
    const root = await fs.mkdtemp(path.join(os.tmpdir(), 'agentboard-user-list-'))
    tempRoots.push(root)
    const home = path.join(root, 'sr')
    const sibling = path.join(root, 'zyh')
    await fs.mkdir(home)
    await fs.mkdir(sibling)
    await fs.mkdir(path.join(home, 'project'))
    await fs.symlink(sibling, path.join(home, 'escape'))
    const script = buildRemoteDirectoryListScript(200)

    const homeResult = runPython(script, '~', home)
    expect(homeResult.exitCode).toBe(0)
    const homeListing = JSON.parse(homeResult.stdout.toString()) as {
      path: string
      parent: string | null
    }
    expect(homeListing.path).toBe(home)
    expect(homeListing.parent).toBeNull()

    const siblingResult = runPython(script, sibling, home)
    expect(JSON.parse(siblingResult.stdout.toString())).toMatchObject({
      error: 'forbidden',
    })

    const escapeResult = runPython(script, path.join(home, 'escape'), home)
    expect(JSON.parse(escapeResult.stdout.toString())).toMatchObject({
      error: 'forbidden',
    })
  })
})
