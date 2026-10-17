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

    const uploadForm = new FormData()
    uploadForm.set('sessionId', session.id)
    uploadForm.set('systemUser', systemUser)
    uploadForm.set('path', path.join(tempRoot, 'uploads'))
    uploadForm.set('file', new File(['hello world'], 'note.txt', { type: 'text/plain' }))
    const uploadResponse = await app.request('/api/files/upload', { method: 'POST', body: uploadForm })
    expect(uploadResponse.status).toBe(201)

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
    const form = new FormData()
    form.set('sessionId', session.id)
    form.set('systemUser', systemUser)
    form.set('path', tempRoot)
    form.set('file', new File(['second'], 'keep.txt'))
    const conflict = await app.request('/api/files/upload', { method: 'POST', body: form })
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
})
