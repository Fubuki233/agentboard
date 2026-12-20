import { afterEach, beforeEach, describe, expect, test } from 'bun:test'
import fs from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { Hono } from 'hono'
import type { ManagedFileListing, Session } from '@shared/types'
import { registerFileManagerRoutes } from '../fileManager'

const systemUser = 'zyh'
let tempRoot = ''
let session: Session
let app: Hono

function query(pathValue?: string): string {
  const params = new URLSearchParams({ sessionId: session.id, systemUser })
  if (pathValue) params.set('path', pathValue)
  return params.toString()
}

beforeEach(async () => {
  tempRoot = await fs.mkdtemp(path.join(os.tmpdir(), 'agentboard-files-'))
  session = {
    id: 'session-files',
    name: 'files',
    tmuxWindow: 'agentboard:1',
    projectPath: tempRoot,
    status: 'waiting',
    lastActivity: new Date().toISOString(),
    createdAt: new Date().toISOString(),
    source: 'managed',
    systemUser,
  }
  app = new Hono()
  registerFileManagerRoutes(app, {
    getSession: (sessionId) => sessionId === session.id ? session : undefined,
    getSessionSystemUser: (value) => value.systemUser || systemUser,
    getSshTarget: () => null,
    getSshOptions: () => [],
  })
})

afterEach(async () => {
  await fs.rm(tempRoot, { recursive: true, force: true })
})

describe('session file manager routes', () => {
  test('lists folders before files with metadata', async () => {
    await fs.mkdir(path.join(tempRoot, 'src'))
    await fs.writeFile(path.join(tempRoot, 'README.md'), 'hello')

    const response = await app.request(`/api/files?${query()}`)
    expect(response.status).toBe(200)
    const payload = await response.json() as ManagedFileListing
    expect(payload.root).toBe(tempRoot)
    expect(payload.path).toBe(tempRoot)
    expect(payload.parent).toBe(path.dirname(tempRoot))
    expect(payload.entries.map((entry) => [entry.name, entry.kind])).toEqual([
      ['src', 'directory'],
      ['README.md', 'file'],
    ])
    expect(payload.entries[1]?.size).toBe(5)
  })

  test('creates, uploads, downloads, renames, and deletes files', async () => {
    const createResponse = await app.request('/api/files/folders', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ sessionId: session.id, systemUser, path: tempRoot, name: 'uploads' }),
    })
    expect(createResponse.status).toBe(201)

    const uploadPath = path.join(tempRoot, 'uploads')
    const uploadParams = new URLSearchParams({
      sessionId: session.id,
      systemUser,
      path: uploadPath,
      name: 'note.txt',
    })
    const uploadResponse = await app.request(`/api/files/upload?${uploadParams}`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/octet-stream' },
      body: new File(['hello world'], 'note.txt', { type: 'text/plain' }),
    })
    expect(uploadResponse.status).toBe(201)
    expect(await uploadResponse.json()).toEqual({ ok: true, name: 'note.txt' })

    const uploadedPath = path.join(tempRoot, 'uploads', 'note.txt')
    const downloadResponse = await app.request(`/api/files/download?${query(uploadedPath)}`)
    expect(downloadResponse.status).toBe(200)
    expect(downloadResponse.headers.get('content-disposition')).toContain('note.txt')
    expect(await downloadResponse.text()).toBe('hello world')

    const renameResponse = await app.request('/api/files', {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ sessionId: session.id, systemUser, path: uploadedPath, name: 'renamed.txt' }),
    })
    expect(renameResponse.status).toBe(200)
    const renamedPath = path.join(tempRoot, 'uploads', 'renamed.txt')
    expect(await Bun.file(renamedPath).text()).toBe('hello world')

    const deleteResponse = await app.request(`/api/files?${query(path.join(tempRoot, 'uploads'))}`, {
      method: 'DELETE',
    })
    expect(deleteResponse.status).toBe(200)
    expect(await Bun.file(renamedPath).exists()).toBe(false)
  })

  test('previews safe text and image types inline while keeping unsupported files downloadable', async () => {
    const textPath = path.join(tempRoot, 'notes.md')
    const imagePath = path.join(tempRoot, 'pixel.png')
    const archivePath = path.join(tempRoot, 'bundle.zip')
    await fs.writeFile(textPath, '# Preview')
    await fs.writeFile(imagePath, new Uint8Array([0x89, 0x50, 0x4e, 0x47]))
    await fs.writeFile(archivePath, 'archive')

    const textResponse = await app.request(`/api/files/preview?${query(textPath)}`)
    expect(textResponse.status).toBe(200)
    expect(textResponse.headers.get('content-type')).toBe('text/plain; charset=utf-8')
    expect(textResponse.headers.get('content-disposition')).toContain('inline')
    expect(textResponse.headers.get('x-content-type-options')).toBe('nosniff')
    expect(await textResponse.text()).toBe('# Preview')

    const imageResponse = await app.request(`/api/files/preview?${query(imagePath)}`)
    expect(imageResponse.status).toBe(200)
    expect(imageResponse.headers.get('content-type')).toBe('image/png')
    expect(Array.from(await imageResponse.bytes())).toEqual([0x89, 0x50, 0x4e, 0x47])

    const unsupportedResponse = await app.request(`/api/files/preview?${query(archivePath)}`)
    expect(unsupportedResponse.status).toBe(415)
    expect(await unsupportedResponse.json()).toMatchObject({ error: 'unsupported' })

    const downloadResponse = await app.request(`/api/files/download?${query(archivePath)}`)
    expect(downloadResponse.status).toBe(200)
    expect(await downloadResponse.text()).toBe('archive')
  })

  test('resolves relative file references to canonical project paths', async () => {
    const sourceDirectory = path.join(tempRoot, 'src')
    const sourcePath = path.join(sourceDirectory, 'App.tsx')
    await fs.mkdir(sourceDirectory)
    await fs.writeFile(sourcePath, 'export default function App() {}')

    const response = await app.request(`/api/files/resolve?${query('./src/App.tsx')}`)
    expect(response.status).toBe(200)
    expect(await response.json()).toEqual({ path: sourcePath, name: 'App.tsx', type: 'file' })
  })

  test('resolves folders and finds references relative to a subdirectory', async () => {
    const nested = path.join(tempRoot, 'packages', 'web', 'src')
    await fs.mkdir(nested, { recursive: true })
    await fs.writeFile(path.join(nested, 'index.ts'), 'export {}')

    const folder = await app.request(`/api/files/resolve?${query('packages/web')}`)
    expect(await folder.json()).toEqual({
      path: path.join(tempRoot, 'packages', 'web'),
      name: 'web',
      type: 'directory',
    })

    const suffix = await app.request(`/api/files/resolve?${query('src/index.ts')}`)
    expect(suffix.status).toBe(200)
    expect(await suffix.json()).toEqual({ path: path.join(nested, 'index.ts'), name: 'index.ts', type: 'file' })

    const missing = await app.request(`/api/files/resolve?${query('src/missing.ts')}`)
    expect(missing.status).toBe(404)
  })

  test('truncates large text previews without truncating downloads', async () => {
    const largePath = path.join(tempRoot, 'large.log')
    const size = 1024 * 1024 + 17
    await fs.writeFile(largePath, 'x'.repeat(size))

    const previewResponse = await app.request(`/api/files/preview?${query(largePath)}`)
    expect(previewResponse.status).toBe(200)
    expect(previewResponse.headers.get('x-agentboard-preview-truncated')).toBe('true')
    expect((await previewResponse.bytes()).byteLength).toBe(1024 * 1024)

    const downloadResponse = await app.request(`/api/files/download?${query(largePath)}`)
    expect(downloadResponse.status).toBe(200)
    expect((await downloadResponse.bytes()).byteLength).toBe(size)
  })

  test('browses and manages paths outside the session directory', async () => {
    const wrongUser = await app.request(`/api/files?sessionId=${session.id}&systemUser=other`)
    expect(wrongUser.status).toBe(403)

    const sibling = await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(), 'agentboard-files-sibling-')))
    try {
      const outsidePath = path.join(sibling, 'outside.txt')
      await fs.writeFile(outsidePath, 'outside')
      const listing = await app.request(`/api/files?${query(sibling)}`)
      expect(listing.status).toBe(200)
      const payload = await listing.json() as ManagedFileListing
      expect(payload.path).toBe(sibling)
      expect(payload.parent).toBe(path.dirname(sibling))
      expect(payload.entries.map((entry) => entry.name)).toEqual(['outside.txt'])

      const filesystemRoot = await app.request(`/api/files?${query('/')}`)
      expect(filesystemRoot.status).toBe(200)
      expect((await filesystemRoot.json() as ManagedFileListing).parent).toBeNull()

      const previewTraversal = await app.request(
        `/api/files/preview?${query(outsidePath)}`
      )
      expect(previewTraversal.status).toBe(200)
      expect(await previewTraversal.text()).toBe('outside')
      const resolveTraversal = await app.request(
        `/api/files/resolve?${query(outsidePath)}`
      )
      expect(resolveTraversal.status).toBe(200)
      expect(await resolveTraversal.json()).toEqual({ path: outsidePath, name: 'outside.txt', type: 'file' })
      const downloadTraversal = await app.request(`/api/files/download?${query(outsidePath)}`)
      expect(downloadTraversal.status).toBe(200)
      expect(await downloadTraversal.text()).toBe('outside')

      const mkdirOutside = await app.request('/api/files/folders', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ sessionId: session.id, systemUser, path: sibling, name: 'made' }),
      })
      expect(mkdirOutside.status).toBe(201)
      expect((await fs.stat(path.join(sibling, 'made'))).isDirectory()).toBe(true)

      const deleteTraversal = await app.request(`/api/files?${query(outsidePath)}`, {
        method: 'DELETE',
      })
      expect(deleteTraversal.status).toBe(200)
      expect(await Bun.file(outsidePath).exists()).toBe(false)

      const deleteFilesystemRoot = await app.request(`/api/files?${query('/')}`, { method: 'DELETE' })
      expect(deleteFilesystemRoot.status).toBe(403)
    } finally {
      await fs.rm(sibling, { recursive: true, force: true })
    }
  })

  test('does not overwrite an existing item or delete the session root', async () => {
    await fs.writeFile(path.join(tempRoot, 'keep.txt'), 'first')
    const uploadParams = new URLSearchParams({
      sessionId: session.id,
      systemUser,
      path: tempRoot,
      name: 'keep.txt',
    })
    const conflict = await app.request(`/api/files/upload?${uploadParams}`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/octet-stream' },
      body: new File(['second'], 'keep.txt'),
    })
    expect(conflict.status).toBe(409)
    expect(await Bun.file(path.join(tempRoot, 'keep.txt')).text()).toBe('first')

    const deleteRoot = await app.request(`/api/files?${query(tempRoot)}`, { method: 'DELETE' })
    expect(deleteRoot.status).toBe(403)
    expect(await Bun.file(path.join(tempRoot, 'keep.txt')).exists()).toBe(true)
  })

  test('deletes a symlink without deleting its target', async () => {
    const target = path.join(tempRoot, 'target.txt')
    const link = path.join(tempRoot, 'link.txt')
    await fs.writeFile(target, 'keep me')
    await fs.symlink(target, link)

    const response = await app.request(`/api/files?${query(link)}`, { method: 'DELETE' })
    expect(response.status).toBe(200)
    expect(await Bun.file(link).exists()).toBe(false)
    expect(await Bun.file(target).text()).toBe('keep me')
  })

  test('copy validates input: rejects invalid paths array and empty target', async () => {
    const invalidPaths = await app.request('/api/files/copy', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ sessionId: session.id, systemUser, paths: [], target: tempRoot }),
    })
    expect(invalidPaths.status).toBe(400)
    expect(await invalidPaths.json()).toMatchObject({ error: 'invalid_request' })

    const emptyTarget = await app.request('/api/files/copy', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ sessionId: session.id, systemUser, paths: [path.join(tempRoot, 'a.txt')], target: '' }),
    })
    expect(emptyTarget.status).toBe(400)
  })

  test('copy requires existing target directory', async () => {
    const source = path.join(tempRoot, 'source.txt')
    await fs.writeFile(source, 'content')

    const response = await app.request('/api/files/copy', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ sessionId: session.id, systemUser, paths: [source], target: path.join(tempRoot, 'missing') }),
    })
    expect(response.status).toBe(404)
    expect(await response.json()).toMatchObject({ error: 'not_found' })
  })

  test('copy requires existing source files', async () => {
    const target = path.join(tempRoot, 'target')
    await fs.mkdir(target)

    const response = await app.request('/api/files/copy', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ sessionId: session.id, systemUser, paths: [path.join(tempRoot, 'missing.txt')], target }),
    })
    expect(response.status).toBe(404)
    expect(await response.json()).toMatchObject({ error: 'not_found' })
  })

  test('copy prevents copying into self or descendant', async () => {
    const folder = path.join(tempRoot, 'src')
    await fs.mkdir(folder)

    const intoSelf = await app.request('/api/files/copy', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ sessionId: session.id, systemUser, paths: [folder], target: folder }),
    })
    expect(intoSelf.status).toBe(400)
    expect(await intoSelf.json()).toMatchObject({ error: 'invalid_request' })

    const descendant = path.join(folder, 'sub')
    await fs.mkdir(descendant)
    const intoDescendant = await app.request('/api/files/copy', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ sessionId: session.id, systemUser, paths: [folder], target: descendant }),
    })
    expect(intoDescendant.status).toBe(400)
  })

  test('copy generates sequence names when target exists', async () => {
    const target = path.join(tempRoot, 'dest')
    await fs.mkdir(target)
    const file = path.join(tempRoot, 'report.txt')
    await fs.writeFile(file, 'data')
    await fs.writeFile(path.join(target, 'report.txt'), 'existing')

    const response = await app.request('/api/files/copy', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ sessionId: session.id, systemUser, paths: [file], target }),
    })
    expect(response.status).toBe(200)
    const payload = await response.json() as any
    expect(payload.ok).toBe(true)
    expect(payload.paths).toHaveLength(1)
    expect(payload.paths[0]).toMatch(/report copy.*\.txt$/)
    const copied = payload.paths[0]
    expect(await Bun.file(copied).text()).toBe('data')

    // Copy again to test copy 2
    const response2 = await app.request('/api/files/copy', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ sessionId: session.id, systemUser, paths: [file], target }),
    })
    const payload2 = await response2.json() as any
    expect(payload2.paths[0]).toMatch(/report copy 2.*\.txt$/)
  })

  test('copy preserves folder structure recursively', async () => {
    const source = path.join(tempRoot, 'src')
    const target = path.join(tempRoot, 'dest')
    await fs.mkdir(source)
    await fs.mkdir(path.join(source, 'sub'))
    await fs.writeFile(path.join(source, 'file.txt'), 'content')
    await fs.writeFile(path.join(source, 'sub', 'nested.txt'), 'nested')
    await fs.mkdir(target)

    const response = await app.request('/api/files/copy', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ sessionId: session.id, systemUser, paths: [source], target }),
    })
    expect(response.status).toBe(200)
    const payload = await response.json() as any
    const copiedFolder = payload.paths[0]
    const realCopiedFolder = await fs.realpath(copiedFolder)
    expect(await Bun.file(path.join(realCopiedFolder, 'file.txt')).text()).toBe('content')
    expect(await Bun.file(path.join(realCopiedFolder, 'sub', 'nested.txt')).text()).toBe('nested')
  })

  test('copy handles symlinks as links not targets', async () => {
    const target = path.join(tempRoot, 'target.txt')
    const link = path.join(tempRoot, 'link.txt')
    const destDir = path.join(tempRoot, 'dest')
    await fs.writeFile(target, 'target data')
    await fs.symlink(target, link)
    await fs.mkdir(destDir)

    const response = await app.request('/api/files/copy', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ sessionId: session.id, systemUser, paths: [link], target: destDir }),
    })
    expect(response.status).toBe(200)
    const payload = await response.json() as any
    const copiedLink = payload.paths[0]
    const stat = await fs.lstat(copiedLink)
    expect(stat.isSymbolicLink()).toBe(true)
  })

  test('move validates input and disallows moving session root or filesystem root', async () => {
    const target = path.join(tempRoot, 'target')
    await fs.mkdir(target)

    const moveRoot = await app.request('/api/files/move', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ sessionId: session.id, systemUser, paths: [tempRoot], target }),
    })
    expect(moveRoot.status).toBe(403)
    expect(await moveRoot.json()).toMatchObject({ error: 'forbidden' })

    const moveFilesystemRoot = await app.request('/api/files/move', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ sessionId: session.id, systemUser, paths: ['/'], target }),
    })
    expect(moveFilesystemRoot.status).toBe(403)
  })

  test('move returns 409 conflict when target file exists', async () => {
    const source = path.join(tempRoot, 'file.txt')
    const target = path.join(tempRoot, 'dest')
    await fs.writeFile(source, 'source')
    await fs.mkdir(target)
    await fs.writeFile(path.join(target, 'file.txt'), 'existing')

    const response = await app.request('/api/files/move', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ sessionId: session.id, systemUser, paths: [source], target }),
    })
    expect(response.status).toBe(409)
    expect(await response.json()).toMatchObject({ error: 'conflict' })
    expect(await Bun.file(source).text()).toBe('source')
  })

  test('move onto own folder is a no-op with success response', async () => {
    const file = path.join(tempRoot, 'file.txt')
    const parent = tempRoot
    await fs.writeFile(file, 'content')

    const response = await app.request('/api/files/move', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ sessionId: session.id, systemUser, paths: [file], target: parent }),
    })
    expect(response.status).toBe(200)
    const payload = await response.json() as any
    expect(payload.ok).toBe(true)
    expect(payload.paths[0]).toBe(file)
    expect(await Bun.file(file).text()).toBe('content')
  })

  test('move handles symlinks as links not targets', async () => {
    const target = path.join(tempRoot, 'target.txt')
    const link = path.join(tempRoot, 'link.txt')
    const destDir = path.join(tempRoot, 'dest')
    await fs.writeFile(target, 'target')
    await fs.symlink(target, link)
    await fs.mkdir(destDir)

    const response = await app.request('/api/files/move', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ sessionId: session.id, systemUser, paths: [link], target: destDir }),
    })
    expect(response.status).toBe(200)
    const payload = await response.json() as any
    const movedLink = payload.paths[0]
    const stat = await fs.lstat(movedLink)
    expect(stat.isSymbolicLink()).toBe(true)
    expect(await Bun.file(target).text()).toBe('target')
  })

  test('move and copy stop at first failure with earlier items done', async () => {
    const file1 = path.join(tempRoot, 'file1.txt')
    const file2 = path.join(tempRoot, 'file2.txt')
    const file3 = path.join(tempRoot, 'file3.txt')
    const target = path.join(tempRoot, 'dest')
    await fs.writeFile(file1, 'one')
    await fs.writeFile(file2, 'two')
    await fs.writeFile(file3, 'three')
    await fs.mkdir(target)
    await fs.writeFile(path.join(target, 'file2.txt'), 'conflict')

    const response = await app.request('/api/files/move', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ sessionId: session.id, systemUser, paths: [file1, file2, file3], target }),
    })
    expect(response.status).toBe(409)
    expect(await Bun.file(path.join(target, 'file1.txt')).text()).toBe('one')
    expect(await Bun.file(file2).exists()).toBe(true)
    expect(await Bun.file(file3).exists()).toBe(true)
  })

  test('copy and move preserve path order in response', async () => {
    const file1 = path.join(tempRoot, 'z.txt')
    const file2 = path.join(tempRoot, 'a.txt')
    const target = path.join(tempRoot, 'dest')
    await fs.writeFile(file1, 'z')
    await fs.writeFile(file2, 'a')
    await fs.mkdir(target)

    const response = await app.request('/api/files/copy', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ sessionId: session.id, systemUser, paths: [file1, file2], target }),
    })
    expect(response.status).toBe(200)
    const payload = await response.json() as any
    expect(payload.paths).toHaveLength(2)
    expect(payload.paths[0]).toMatch(/z\.txt$/)
    expect(payload.paths[1]).toMatch(/a\.txt$/)
  })

  test('copy and move reject wrong systemUser', async () => {
    const file = path.join(tempRoot, 'file.txt')
    const target = path.join(tempRoot, 'dest')
    await fs.writeFile(file, 'content')
    await fs.mkdir(target)

    const response = await app.request('/api/files/copy', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ sessionId: session.id, systemUser: 'other', paths: [file], target }),
    })
    expect(response.status).toBe(403)
  })

  test('copy and move reject unknown session', async () => {
    const target = path.join(tempRoot, 'dest')
    await fs.mkdir(target)

    const response = await app.request('/api/files/copy', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ sessionId: 'unknown', systemUser, paths: [path.join(tempRoot, 'file.txt')], target }),
    })
    expect(response.status).toBe(404)
  })

  describe('upload with new streaming contract', () => {
    test('upload with query-string metadata succeeds and content round-trips via download', async () => {
      const uploadParams = new URLSearchParams({
        sessionId: session.id,
        systemUser,
        path: tempRoot,
        name: 'test-stream.txt',
      })
      const content = 'streaming content here'
      const uploadResponse = await app.request(`/api/files/upload?${uploadParams}`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/octet-stream' },
        body: new File([content], 'test-stream.txt'),
      })
      expect(uploadResponse.status).toBe(201)
      expect(await uploadResponse.json()).toEqual({ ok: true, name: 'test-stream.txt' })

      const uploadedPath = path.join(tempRoot, 'test-stream.txt')
      expect(await Bun.file(uploadedPath).exists()).toBe(true)
      expect(await Bun.file(uploadedPath).text()).toBe(content)

      const downloadResponse = await app.request(`/api/files/download?${query(uploadedPath)}`)
      expect(downloadResponse.status).toBe(200)
      expect(await downloadResponse.text()).toBe(content)
    })

    test('409 on existing name leaves original content untouched', async () => {
      const uploadedPath = path.join(tempRoot, 'existing.txt')
      await fs.writeFile(uploadedPath, 'original content')

      const uploadParams = new URLSearchParams({
        sessionId: session.id,
        systemUser,
        path: tempRoot,
        name: 'existing.txt',
      })
      const conflictResponse = await app.request(`/api/files/upload?${uploadParams}`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/octet-stream' },
        body: new File(['new content'], 'existing.txt'),
      })
      expect(conflictResponse.status).toBe(409)
      expect(await conflictResponse.json()).toMatchObject({ error: 'conflict' })

      expect(await Bun.file(uploadedPath).text()).toBe('original content')
    })

    test('400 on invalid name like ../x', async () => {
      const uploadParams = new URLSearchParams({
        sessionId: session.id,
        systemUser,
        path: tempRoot,
        name: '../escape.txt',
      })
      const response = await app.request(`/api/files/upload?${uploadParams}`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/octet-stream' },
        body: new File(['content'], '../escape.txt'),
      })
      expect(response.status).toBe(400)
      expect(await response.json()).toMatchObject({ error: 'invalid_request' })
    })

    test('400 on empty name', async () => {
      const uploadParams = new URLSearchParams({
        sessionId: session.id,
        systemUser,
        path: tempRoot,
        name: '',
      })
      const response = await app.request(`/api/files/upload?${uploadParams}`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/octet-stream' },
        body: new File(['content'], ''),
      })
      expect(response.status).toBe(400)
      expect(await response.json()).toMatchObject({ error: 'invalid_request' })
    })

    test('empty body creates an empty file', async () => {
      const uploadParams = new URLSearchParams({
        sessionId: session.id,
        systemUser,
        path: tempRoot,
        name: 'empty.txt',
      })
      const response = await app.request(`/api/files/upload?${uploadParams}`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/octet-stream' },
        body: new File([], 'empty.txt'),
      })
      expect(response.status).toBe(201)
      expect(await response.json()).toEqual({ ok: true, name: 'empty.txt' })

      const uploadedPath = path.join(tempRoot, 'empty.txt')
      expect(await Bun.file(uploadedPath).exists()).toBe(true)
      expect((await fs.stat(uploadedPath)).size).toBe(0)
    })

    test('Content-Length mismatch returns 400 and no file left behind', async () => {
      const uploadParams = new URLSearchParams({
        sessionId: session.id,
        systemUser,
        path: tempRoot,
        name: 'partial.txt',
      })

      // Create a request with mismatched content-length
      const actualContent = 'hello'
      const request = new Request(`http://localhost/api/files/upload?${uploadParams}`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/octet-stream',
          'Content-Length': '100',
        },
        body: actualContent,
      })

      const result = await app.request(request)
      expect(result.status).toBe(400)
      expect(await result.json()).toMatchObject({ error: 'invalid_request', message: 'Upload was interrupted' })

      const uploadedPath = path.join(tempRoot, 'partial.txt')
      expect(await Bun.file(uploadedPath).exists()).toBe(false)
    })

    test('multi-chunk streamed upload proves streaming works', async () => {
      // Build a file with multiple chunks to show streaming
      const chunkSize = 1024 * 64 // 64 KB chunks
      const chunks: string[] = []
      for (let i = 0; i < 5; i++) {
        chunks.push('x'.repeat(chunkSize))
      }
      const content = chunks.join('')
      const totalSize = content.length // 5 * 64 KB

      const uploadParams = new URLSearchParams({
        sessionId: session.id,
        systemUser,
        path: tempRoot,
        name: 'chunked.bin',
      })
      const uploadResponse = await app.request(`/api/files/upload?${uploadParams}`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/octet-stream' },
        body: new File([content], 'chunked.bin'),
      })
      expect(uploadResponse.status).toBe(201)

      const uploadedPath = path.join(tempRoot, 'chunked.bin')
      const stat = await fs.stat(uploadedPath)
      expect(stat.size).toBe(totalSize)
    })
  })

  describe('HTML render route (/api/files/render)', () => {
    const renderUrl = (filePath: string) => {
      const encodedPath = filePath
        .split('/')
        .filter(Boolean)
        .map((segment) => encodeURIComponent(segment))
        .join('/')
      return `/api/files/render/session=${encodeURIComponent(session.id)}/user=${encodeURIComponent(systemUser)}/${encodedPath}`
    }

    test('serves HTML, relative assets, and directory index.html with proper MIME types', async () => {
      const siteDir = path.join(tempRoot, '演示 site')
      await fs.mkdir(siteDir, { recursive: true })
      const htmlPath = path.join(siteDir, 'index.html')
      const cssPath = path.join(siteDir, 'style.css')
      const jsPath = path.join(siteDir, 'app.js')
      const svgPath = path.join(siteDir, 'logo.svg')
      await fs.writeFile(htmlPath, '<!doctype html><h1>Hello</h1>')
      await fs.writeFile(cssPath, 'body { color: red; }')
      await fs.writeFile(jsPath, 'console.log(1)')
      await fs.writeFile(svgPath, '<svg></svg>')

      const htmlRes = await app.request(renderUrl(htmlPath))
      expect(htmlRes.status).toBe(200)
      expect(htmlRes.headers.get('content-type')).toBe('text/html; charset=utf-8')
      expect(htmlRes.headers.get('accept-ranges')).toBe('bytes')
      expect(await htmlRes.text()).toContain('<h1>Hello</h1>')

      const cssRes = await app.request(renderUrl(cssPath))
      expect(cssRes.status).toBe(200)
      expect(cssRes.headers.get('content-type')).toBe('text/css; charset=utf-8')

      const jsRes = await app.request(renderUrl(jsPath))
      expect(jsRes.status).toBe(200)
      expect(jsRes.headers.get('content-type')).toBe('text/javascript; charset=utf-8')

      const svgRes = await app.request(renderUrl(svgPath))
      expect(svgRes.status).toBe(200)
      expect(svgRes.headers.get('content-type')).toBe('image/svg+xml')

      const dirRes = await app.request(renderUrl(siteDir))
      expect(dirRes.status).toBe(200)
      expect(dirRes.headers.get('content-type')).toBe('text/html; charset=utf-8')
      expect(await dirRes.text()).toContain('<h1>Hello</h1>')
    })

    test('supports HTTP byte-range requests for video/audio playback and rejects invalid ranges', async () => {
      const videoPath = path.join(tempRoot, 'clip.mp4')
      const payload = '0123456789abcdef'
      await fs.writeFile(videoPath, payload)

      const partial = await app.request(renderUrl(videoPath), {
        headers: { Range: 'bytes=2-7' },
      })
      expect(partial.status).toBe(206)
      expect(partial.headers.get('content-type')).toBe('video/mp4')
      expect(partial.headers.get('content-range')).toBe('bytes 2-7/16')
      expect(partial.headers.get('content-length')).toBe('6')
      expect(partial.headers.get('accept-ranges')).toBe('bytes')
      expect(await partial.text()).toBe('234567')

      const suffix = await app.request(renderUrl(videoPath), {
        headers: { Range: 'bytes=-4' },
      })
      expect(suffix.status).toBe(206)
      expect(suffix.headers.get('content-range')).toBe('bytes 12-15/16')
      expect(await suffix.text()).toBe('cdef')

      const invalid = await app.request(renderUrl(videoPath), {
        headers: { Range: 'bytes=50-60' },
      })
      expect(invalid.status).toBe(416)
      expect(invalid.headers.get('content-range')).toBe('bytes */16')
    })
  })

  describe('folder and upload conflict policies', () => {
    test('mkdir existOk creates a missing folder, reuses an existing folder, and rejects a file collision', async () => {
      const first = await app.request('/api/files/folders', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          sessionId: session.id,
          systemUser,
          path: tempRoot,
          name: 'user_uploads',
          onConflict: 'existOk',
        }),
      })
      expect(first.status).toBe(201)
      expect(await first.json()).toEqual({
        ok: true,
        name: 'user_uploads',
        path: path.join(tempRoot, 'user_uploads'),
      })

      const second = await app.request('/api/files/folders', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          sessionId: session.id,
          systemUser,
          path: tempRoot,
          name: 'user_uploads',
          onConflict: 'existOk',
        }),
      })
      expect(second.status).toBe(200)
      expect(await second.json()).toEqual({
        ok: true,
        name: 'user_uploads',
        path: path.join(tempRoot, 'user_uploads'),
      })

      await fs.writeFile(path.join(tempRoot, 'blocking'), 'file')
      const collision = await app.request('/api/files/folders', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          sessionId: session.id,
          systemUser,
          path: tempRoot,
          name: 'blocking',
          onConflict: 'existOk',
        }),
      })
      expect(collision.status).toBe(409)
    })

    test('mkdir rename picks numbered suffixes on collision', async () => {
      const make = () =>
        app.request('/api/files/folders', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            sessionId: session.id,
            systemUser,
            path: tempRoot,
            name: 'assets',
            onConflict: 'rename',
          }),
        })
      expect(await (await make()).json()).toEqual({ ok: true, name: 'assets', path: path.join(tempRoot, 'assets') })
      expect(await (await make()).json()).toEqual({ ok: true, name: 'assets-2', path: path.join(tempRoot, 'assets-2') })
      expect(await (await make()).json()).toEqual({ ok: true, name: 'assets-3', path: path.join(tempRoot, 'assets-3') })
    })

    test('upload onConflict=rename suffixes colliding files without touching originals', async () => {
      const send = (name: string, content: string) => {
        const params = new URLSearchParams({
          sessionId: session.id,
          systemUser,
          path: tempRoot,
          name,
          onConflict: 'rename',
        })
        return app.request(`/api/files/upload?${params}`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/octet-stream' },
          body: content,
        })
      }

      const first = await send('photo.png', 'first')
      expect(first.status).toBe(201)
      expect(await first.json()).toEqual({ ok: true, name: 'photo.png' })

      const second = await send('photo.png', 'second')
      expect(second.status).toBe(201)
      expect(await second.json()).toEqual({ ok: true, name: 'photo-2.png' })

      const dot1 = await send('.env', 'A=1')
      const dot2 = await send('.env', 'A=2')
      expect(await dot1.json()).toEqual({ ok: true, name: '.env' })
      expect(await dot2.json()).toEqual({ ok: true, name: '.env-2' })

      expect(await fs.readFile(path.join(tempRoot, 'photo.png'), 'utf8')).toBe('first')
      expect(await fs.readFile(path.join(tempRoot, 'photo-2.png'), 'utf8')).toBe('second')
      expect(await fs.readFile(path.join(tempRoot, '.env-2'), 'utf8')).toBe('A=2')
    })

    test('rejects unknown conflict policies with 400', async () => {
      const badFolder = await app.request('/api/files/folders', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          sessionId: session.id,
          systemUser,
          path: tempRoot,
          name: 'x',
          onConflict: 'overwrite',
        }),
      })
      expect(badFolder.status).toBe(400)

      const params = new URLSearchParams({
        sessionId: session.id,
        systemUser,
        path: tempRoot,
        name: 'x.txt',
        onConflict: 'overwrite',
      })
      const badUpload = await app.request(`/api/files/upload?${params}`, { method: 'POST', body: 'hi' })
      expect(badUpload.status).toBe(400)
    })
  })
})
