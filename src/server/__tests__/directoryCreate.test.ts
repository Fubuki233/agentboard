import { afterEach, beforeEach, describe, expect, test } from 'bun:test'
import fs from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import {
  createLocalDirectory,
  directoryErrorStatus,
  isValidDirectoryName,
  REMOTE_DIRECTORY_CREATE_SCRIPT,
} from '../directoryCreate'

let tempRoot: string

beforeEach(async () => {
  tempRoot = await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(), 'agentboard-mkdir-')))
})

afterEach(async () => {
  await fs.chmod(tempRoot, 0o700).catch(() => {})
  await fs.rm(tempRoot, { recursive: true, force: true })
})

describe('isValidDirectoryName', () => {
  test('accepts ordinary names and rejects path tricks', () => {
    expect(isValidDirectoryName('project')).toBe(true)
    expect(isValidDirectoryName('.hidden')).toBe(true)
    expect(isValidDirectoryName('新建 文件夹')).toBe(true)
    for (const name of ['', '.', '..', 'a/b', 'a\\b', 'a\0b', 'x'.repeat(256)]) {
      expect(isValidDirectoryName(name)).toBe(false)
    }
    expect(isValidDirectoryName('x'.repeat(255))).toBe(true)
  })
})

describe('directoryErrorStatus', () => {
  test('maps every error code to an HTTP status', () => {
    expect(directoryErrorStatus('invalid_path')).toBe(400)
    expect(directoryErrorStatus('forbidden')).toBe(403)
    expect(directoryErrorStatus('not_found')).toBe(404)
    expect(directoryErrorStatus('conflict')).toBe(409)
    expect(directoryErrorStatus('internal_error')).toBe(500)
  })
})

describe('createLocalDirectory', () => {
  test('creates the folder inside the parent', async () => {
    const result = await createLocalDirectory(tempRoot, 'fresh')
    expect(result).toEqual({ path: path.join(tempRoot, 'fresh') })
    expect((await fs.stat(path.join(tempRoot, 'fresh'))).isDirectory()).toBe(true)
  })

  test('rejects an invalid name without touching disk', async () => {
    expect(await createLocalDirectory(tempRoot, '../escape')).toMatchObject({ error: 'invalid_path' })
    expect(await fs.readdir(tempRoot)).toEqual([])
  })

  test('reports a conflict for an existing entry', async () => {
    await fs.writeFile(path.join(tempRoot, 'taken'), '')
    expect(await createLocalDirectory(tempRoot, 'taken')).toMatchObject({ error: 'conflict' })
  })

  test('reports a missing or non-directory parent as not_found', async () => {
    expect(await createLocalDirectory(path.join(tempRoot, 'missing'), 'x')).toMatchObject({ error: 'not_found' })
    await fs.writeFile(path.join(tempRoot, 'file'), '')
    expect(await createLocalDirectory(path.join(tempRoot, 'file'), 'x')).toMatchObject({ error: 'not_found' })
  })

  test('reports permission errors as forbidden', async () => {
    if (process.getuid?.() === 0) return
    await fs.chmod(tempRoot, 0o500)
    expect(await createLocalDirectory(tempRoot, 'x')).toMatchObject({ error: 'forbidden' })
  })
})

describe('REMOTE_DIRECTORY_CREATE_SCRIPT', () => {
  // Runs the script with python3 and HOME pointed at a fake home directory.
  function runScript(home: string, parent: string, name: string) {
    const result = Bun.spawnSync(['python3', '-c', REMOTE_DIRECTORY_CREATE_SCRIPT, parent, name], {
      env: { ...process.env, HOME: home },
    })
    expect(result.exitCode).toBe(0)
    return JSON.parse(result.stdout.toString()) as Record<string, string>
  }

  test('creates a folder under home, expanding ~', async () => {
    const output = runScript(tempRoot, '~', 'fresh')
    expect(output).toEqual({ path: path.join(tempRoot, 'fresh') })
    expect((await fs.stat(path.join(tempRoot, 'fresh'))).isDirectory()).toBe(true)
  })

  test('refuses parents outside home', async () => {
    const home = path.join(tempRoot, 'home')
    await fs.mkdir(home)
    expect(runScript(home, tempRoot, 'x')).toMatchObject({ error: 'forbidden' })
    expect(await fs.readdir(tempRoot)).toEqual(['home'])
  })

  test('validates the name and reports conflicts and missing parents', async () => {
    for (const name of ['', '..', 'a/b', 'a\\b']) {
      expect(runScript(tempRoot, tempRoot, name)).toMatchObject({ error: 'invalid_path' })
    }
    await fs.mkdir(path.join(tempRoot, 'taken'))
    expect(runScript(tempRoot, tempRoot, 'taken')).toMatchObject({ error: 'conflict' })
    expect(runScript(tempRoot, path.join(tempRoot, 'missing'), 'x')).toMatchObject({ error: 'not_found' })
  })

  test('reports permission errors as forbidden', async () => {
    if (process.getuid?.() === 0) return
    const locked = path.join(tempRoot, 'locked')
    await fs.mkdir(locked, { mode: 0o500 })
    expect(runScript(tempRoot, locked, 'x')).toMatchObject({ error: 'forbidden' })
  })
})
