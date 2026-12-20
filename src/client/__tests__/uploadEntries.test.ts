import { afterEach, beforeEach, describe, expect, test } from 'bun:test'
import {
  captureDataTransfer,
  resolveCapturedDrop,
  uploadNodesFromFiles,
  uploadToUserUploads,
  uploadTreeNodes,
  type DropDirectoryEntry,
  type DropEntry,
  type DropFileEntry,
} from '../lib/uploadEntries'
import { subscribeFolderChanged, useUploadStore } from '../stores/uploadStore'

function makeFileEntry(name: string, content = 'x'): DropFileEntry {
  return {
    isFile: true,
    isDirectory: false,
    name,
    file: (success) => success(new File([content], name)),
  }
}

function makeDirectoryEntry(name: string, batches: DropEntry[][]): DropDirectoryEntry {
  return {
    isFile: false,
    isDirectory: true,
    name,
    createReader: () => {
      let index = 0
      return {
        readEntries: (success) => {
          const next = batches[index++] ?? []
          success(next)
        },
      }
    },
  }
}

function fileWithRelativePath(name: string, relativePath: string, content = 'data'): File {
  const file = new File([content], name)
  Object.defineProperty(file, 'webkitRelativePath', { value: relativePath, configurable: true })
  return file
}

interface RecordedRequest {
  kind: 'mkdir' | 'upload'
  path: string
  name: string
  onConflict?: string
}

const realFetch = globalThis.fetch
const realXhr = (globalThis as { XMLHttpRequest?: unknown }).XMLHttpRequest

let requests: RecordedRequest[] = []
let existingPaths = new Set<string>()
let failMkdirFor = new Set<string>()
let failUploadFor = new Set<string>()
let inFlightUploads = 0
let maxConcurrentUploads = 0
let folderChanges: Array<{ sessionId: string; parent: string }> = []
let offFolderChanged: () => void = () => {}

function nextUniqueName(dir: string, name: string, isDir: boolean): string {
  const join = (n: string) => (dir.endsWith('/') ? `${dir}${n}` : `${dir}/${n}`)
  if (!existingPaths.has(join(name))) return name
  const dot = isDir ? -1 : name.lastIndexOf('.')
  const stem = dot > 0 ? name.slice(0, dot) : name
  const ext = dot > 0 ? name.slice(dot) : ''
  for (let i = 2; i < 100; i++) {
    const candidate = `${stem}-${i}${ext}`
    if (!existingPaths.has(join(candidate))) return candidate
  }
  return name
}

function installFakeNetwork() {
  globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = typeof input === 'string' ? input : input instanceof URL ? input.toString() : input.url
    if (url.includes('/api/files/folders')) {
      const body = JSON.parse(String(init?.body ?? '{}')) as {
        path: string
        name: string
        onConflict?: string
      }
      requests.push({ kind: 'mkdir', path: body.path, name: body.name, onConflict: body.onConflict })
      const targetKey = `${body.path}/${body.name}`
      if (failMkdirFor.has(body.name) || failMkdirFor.has(targetKey)) {
        return new Response(JSON.stringify({ message: 'Folder conflict' }), { status: 409 })
      }
      const chosen = body.onConflict === 'rename' ? nextUniqueName(body.path, body.name, true) : body.name
      const fullPath = `${body.path.replace(/\/+$/, '')}/${chosen}`
      existingPaths.add(fullPath)
      return new Response(JSON.stringify({ ok: true, name: chosen, path: fullPath }), { status: 201 })
    }
    throw new Error(`Unexpected fetch: ${url}`)
  }) as typeof fetch

  class FakeXhr {
    status = 0
    responseText = ''
    upload: { onprogress: ((e: { lengthComputable: boolean; loaded: number; total: number }) => void) | null } = {
      onprogress: null,
    }
    onload: (() => void) | null = null
    onerror: (() => void) | null = null
    private url = ''

    open(_method: string, url: string) {
      this.url = url
    }
    setRequestHeader() {}
    send(file: File) {
      const parsed = new URL(this.url, 'http://localhost')
      const parent = parsed.searchParams.get('path') ?? ''
      const name = parsed.searchParams.get('name') ?? file.name
      const onConflict = parsed.searchParams.get('onConflict') ?? undefined
      requests.push({ kind: 'upload', path: parent, name, onConflict })

      inFlightUploads++
      maxConcurrentUploads = Math.max(maxConcurrentUploads, inFlightUploads)

      queueMicrotask(() => {
        inFlightUploads--
        if (failUploadFor.has(name)) {
          this.status = 409
          this.responseText = JSON.stringify({ message: 'Already exists' })
          this.onload?.()
          return
        }
        const chosen = onConflict === 'rename' ? nextUniqueName(parent, name, false) : name
        existingPaths.add(`${parent.replace(/\/+$/, '')}/${chosen}`)
        this.status = 201
        this.responseText = JSON.stringify({ ok: true, name: chosen })
        this.onload?.()
      })
    }
  }

  ;(globalThis as { XMLHttpRequest: unknown }).XMLHttpRequest = FakeXhr
}

const ctx = { sessionId: 's1', systemUser: 'zyh' }

beforeEach(() => {
  requests = []
  existingPaths = new Set()
  failMkdirFor = new Set()
  failUploadFor = new Set()
  inFlightUploads = 0
  maxConcurrentUploads = 0
  folderChanges = []
  useUploadStore.setState({ uploads: [], managerViews: 0 })
  offFolderChanged = subscribeFolderChanged((sessionId, parent) => {
    folderChanges.push({ sessionId, parent })
  })
  installFakeNetwork()
})

afterEach(() => {
  offFolderChanged()
  globalThis.fetch = realFetch
  ;(globalThis as { XMLHttpRequest?: unknown }).XMLHttpRequest = realXhr
})

describe('uploadNodesFromFiles', () => {
  test('builds a nested folder tree from webkitRelativePath and keeps flat files at root', () => {
    const files = [
      fileWithRelativePath('README.md', 'docs/README.md'),
      fileWithRelativePath('guide.md', 'docs/sub/guide.md'),
      fileWithRelativePath('notes.txt', ''),
    ]
    const tree = uploadNodesFromFiles(files)
    expect(tree).toHaveLength(2)
    expect(tree[0]).toMatchObject({
      kind: 'directory',
      name: 'docs',
      children: [
        { kind: 'file', name: 'README.md' },
        { kind: 'directory', name: 'sub', children: [{ kind: 'file', name: 'guide.md' }] },
      ],
    })
    expect(tree[1]).toMatchObject({ kind: 'file', name: 'notes.txt' })
  })
})

describe('captureDataTransfer and resolveCapturedDrop', () => {
  test('reads multi-batch directories and empty folders even if items are cleared after drop', async () => {
    const dir = makeDirectoryEntry('bundle', [
      [makeFileEntry('a.txt'), makeDirectoryEntry('empty', [])],
      [makeDirectoryEntry('nested', [[makeFileEntry('b.txt')]])],
    ])
    const items = [{ kind: 'file', webkitGetAsEntry: () => dir }]
    const dt = { items, files: [] }

    const captured = captureDataTransfer(dt)
    // Simulate browser clearing DataTransfer.items right after drop handler returns.
    items.length = 0

    const nodes = await resolveCapturedDrop(captured)
    expect(nodes).toMatchObject([
      {
        kind: 'directory',
        name: 'bundle',
        children: [
          { kind: 'file', name: 'a.txt' },
          { kind: 'directory', name: 'empty', children: [] },
          { kind: 'directory', name: 'nested', children: [{ kind: 'file', name: 'b.txt' }] },
        ],
      },
    ])
  })

  test('falls back to dataTransfer.files when webkitGetAsEntry is unavailable', async () => {
    const file = new File(['hi'], 'hello.txt')
    const captured = captureDataTransfer({ files: [file] })
    const nodes = await resolveCapturedDrop(captured)
    expect(nodes).toMatchObject([{ kind: 'file', name: 'hello.txt' }])
  })
})

describe('uploadTreeNodes', () => {
  test('creates folders top-down, uploads files with bounded concurrency, and notifies folder changes', async () => {
    const files = Array.from({ length: 6 }, (_, i) =>
      fileWithRelativePath(`f${i}.txt`, `batch/sub/f${i}.txt`)
    )
    const nodes = uploadNodesFromFiles(files)
    const paths = await uploadTreeNodes(ctx, '/proj', nodes, { mode: 'merge', concurrency: 2 })

    expect(paths).toEqual(['/proj/batch'])
    expect(maxConcurrentUploads).toBeLessThanOrEqual(2)
    expect(requests.slice(0, 2)).toEqual([
      { kind: 'mkdir', path: '/proj', name: 'batch', onConflict: 'existOk' },
      { kind: 'mkdir', path: '/proj/batch', name: 'sub', onConflict: 'existOk' },
    ])
    expect(folderChanges).toEqual([
      { sessionId: 's1', parent: '/proj' },
      { sessionId: 's1', parent: '/proj/batch' },
    ])
  })
})

describe('uploadToUserUploads', () => {
  test('ensures projectPath/user_uploads, renames collisions, and returns top-level paths', async () => {
    existingPaths.add('/proj/user_uploads/screenshot.png')
    existingPaths.add('/proj/user_uploads/assets')

    const nodes = [
      { kind: 'file' as const, name: 'screenshot.png', file: new File(['img'], 'screenshot.png') },
      {
        kind: 'directory' as const,
        name: 'assets',
        children: [
          { kind: 'file' as const, name: 'logo.svg', file: new File(['<svg/>'], 'logo.svg') },
          { kind: 'directory' as const, name: 'icons', children: [{ kind: 'file' as const, name: 'a.svg', file: new File(['a'], 'a.svg') }] },
        ],
      },
    ]

    const paths = await uploadToUserUploads(ctx, '/proj', nodes)
    expect(paths).toEqual(['/proj/user_uploads/screenshot-2.png', '/proj/user_uploads/assets-2'])
    expect(requests[0]).toEqual({
      kind: 'mkdir',
      path: '/proj',
      name: 'user_uploads',
      onConflict: 'existOk',
    })
    expect(requests[1]).toEqual({
      kind: 'mkdir',
      path: '/proj/user_uploads',
      name: 'assets',
      onConflict: 'rename',
    })
    expect(requests[2]).toEqual({
      kind: 'mkdir',
      path: '/proj/user_uploads/assets-2',
      name: 'icons',
      onConflict: 'existOk',
    })
  })

  test('returns the folder path for an empty folder drop', async () => {
    const paths = await uploadToUserUploads(ctx, '/proj', [
      { kind: 'directory', name: 'empty_dir', children: [] },
    ])
    expect(paths).toEqual(['/proj/user_uploads/empty_dir'])
  })

  test('surfaces user_uploads creation failure in uploadStore and returns no paths', async () => {
    failMkdirFor.add('user_uploads')
    const paths = await uploadToUserUploads(ctx, '/proj', [
      { kind: 'file', name: 'doc.txt', file: new File(['x'], 'doc.txt') },
    ])
    expect(paths).toEqual([])
    expect(useUploadStore.getState().uploads).toHaveLength(1)
    expect(useUploadStore.getState().uploads[0]).toMatchObject({
      name: 'user_uploads',
      error: 'Folder conflict',
    })
  })

  test('omits failed top-level files from returned paths while keeping successful ones', async () => {
    failUploadFor.add('bad.txt')
    const paths = await uploadToUserUploads(ctx, '/proj', [
      { kind: 'file', name: 'bad.txt', file: new File(['x'], 'bad.txt') },
      { kind: 'file', name: 'good.txt', file: new File(['y'], 'good.txt') },
    ])
    expect(paths).toEqual(['/proj/user_uploads/good.txt'])
    expect(useUploadStore.getState().uploads).toHaveLength(1)
    expect(useUploadStore.getState().uploads[0]?.name).toBe('bad.txt')
  })
})
