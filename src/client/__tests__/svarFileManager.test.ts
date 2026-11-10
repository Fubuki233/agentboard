import { afterEach, describe, expect, test } from 'bun:test'
import type { ManagedFileEntry, ManagedFileListing } from '@shared/types'
import type { IEntity } from '@svar-ui/react-filemanager'

// Test for svarFileTree.ts functions
describe('svarFileTree', () => {
  describe('ancestorPaths', () => {
    test('returns root only for root path', async () => {
      const { ancestorPaths } = await import('../lib/svarFileTree')
      expect(ancestorPaths('/')).toEqual(['/'])
    })

    test('returns all ancestors including itself for nested path', async () => {
      const { ancestorPaths } = await import('../lib/svarFileTree')
      expect(ancestorPaths('/a/b')).toEqual(['/', '/a', '/a/b'])
    })

    test('ignores trailing slash', async () => {
      const { ancestorPaths } = await import('../lib/svarFileTree')
      expect(ancestorPaths('/a/')).toEqual(['/', '/a'])
      expect(ancestorPaths('/a/b/')).toEqual(['/', '/a', '/a/b'])
    })

    test('handles deeply nested paths', async () => {
      const { ancestorPaths } = await import('../lib/svarFileTree')
      expect(ancestorPaths('/a/b/c/d/e')).toEqual(['/', '/a', '/a/b', '/a/b/c', '/a/b/c/d', '/a/b/c/d/e'])
    })
  })

  describe('childPath', () => {
    test('creates child path from root and name', async () => {
      const { childPath } = await import('../lib/svarFileTree')
      expect(childPath('/', 'x')).toBe('/x')
    })

    test('creates child path from nested parent and name', async () => {
      const { childPath } = await import('../lib/svarFileTree')
      expect(childPath('/a', 'x')).toBe('/a/x')
      expect(childPath('/a/b', 'file.txt')).toBe('/a/b/file.txt')
    })

    test('handles nested parents with trailing slashes', async () => {
      const { childPath } = await import('../lib/svarFileTree')
      expect(childPath('/a/', 'x')).toBe('/a/x')
    })
  })

  describe('entryToEntity', () => {
    test('converts file entry to entity without lazy flag', async () => {
      const { entryToEntity } = await import('../lib/svarFileTree')
      const entry: ManagedFileEntry = {
        name: 'report.txt',
        path: '/project/report.txt',
        kind: 'file',
        size: 1024,
        modifiedAt: '2026-08-22T12:30:45.000Z',
        hidden: false,
      }
      const entity = entryToEntity(entry)

      expect(entity.id).toBe('/project/report.txt')
      expect(entity.type).toBe('file')
      expect(entity.size).toBe(1024)
      expect(entity.lazy).toBeUndefined()
      expect(entity.date).toEqual(new Date('2026-08-22T12:30:45.000Z'))
    })

    test('converts directory entry to lazy folder by default', async () => {
      const { entryToEntity } = await import('../lib/svarFileTree')
      const entry: ManagedFileEntry = {
        name: 'src',
        path: '/project/src',
        kind: 'directory',
        size: 0,
        modifiedAt: '2026-08-22T12:30:45.000Z',
        hidden: false,
      }
      const entity = entryToEntity(entry)

      expect(entity.id).toBe('/project/src')
      expect(entity.type).toBe('folder')
      expect(entity.lazy).toBe(true)
      expect(entity.size).toBeUndefined()
    })

    test('folder is not lazy if path is in loaded set', async () => {
      const { entryToEntity } = await import('../lib/svarFileTree')
      const entry: ManagedFileEntry = {
        name: 'src',
        path: '/project/src',
        kind: 'directory',
        size: 0,
        modifiedAt: '2026-08-22T12:30:45.000Z',
        hidden: false,
      }
      const loaded = new Set(['/project/src'])
      const entity = entryToEntity(entry, loaded)

      expect(entity.lazy).toBeUndefined()
    })

    test('date is converted to Date object equal to modifiedAt', async () => {
      const { entryToEntity } = await import('../lib/svarFileTree')
      const modifiedAt = '2026-01-15T08:45:30.123Z'
      const entry: ManagedFileEntry = {
        name: 'test.js',
        path: '/test.js',
        kind: 'file',
        size: 100,
        modifiedAt,
        hidden: false,
      }
      const entity = entryToEntity(entry)

      expect(entity.date).toEqual(new Date(modifiedAt))
      expect(entity.date?.toISOString()).toBe(modifiedAt)
    })
  })

  describe('listingsToEntities', () => {
    test('flattens entries from multiple listings', async () => {
      const { listingsToEntities } = await import('../lib/svarFileTree')
      const listings: ManagedFileListing[] = [
        {
          root: '/project',
          path: '/',
          parent: null,
          entries: [
            {
              name: 'src',
              path: '/src',
              kind: 'directory',
              size: 0,
              modifiedAt: '2026-08-22T00:00:00.000Z',
              hidden: false,
            },
          ],
          truncated: false,
        },
        {
          root: '/project',
          path: '/src',
          parent: '/',
          entries: [
            {
              name: 'index.ts',
              path: '/src/index.ts',
              kind: 'file',
              size: 200,
              modifiedAt: '2026-08-22T00:00:00.000Z',
              hidden: false,
            },
          ],
          truncated: false,
        },
      ]

      const entities = listingsToEntities(listings)
      expect(entities).toHaveLength(2)
      expect(entities[0].id).toBe('/src')
      expect(entities[1].id).toBe('/src/index.ts')
    })

    test('loaded folders (with their own listing) are not lazy', async () => {
      const { listingsToEntities } = await import('../lib/svarFileTree')
      const listings: ManagedFileListing[] = [
        {
          root: '/project',
          path: '/',
          parent: null,
          entries: [
            {
              name: 'src',
              path: '/src',
              kind: 'directory',
              size: 0,
              modifiedAt: '2026-08-22T00:00:00.000Z',
              hidden: false,
            },
          ],
          truncated: false,
        },
        {
          root: '/project',
          path: '/src',
          parent: '/',
          entries: [],
          truncated: false,
        },
      ]

      const entities = listingsToEntities(listings)
      const srcEntity = entities.find((e: IEntity) => e.id === '/src')
      expect(srcEntity?.lazy).toBeUndefined()
    })

    test('deduplicates entries with the same id', async () => {
      const { listingsToEntities } = await import('../lib/svarFileTree')
      const listings: ManagedFileListing[] = [
        {
          root: '/project',
          path: '/',
          parent: null,
          entries: [
            {
              name: 'file.txt',
              path: '/file.txt',
              kind: 'file',
              size: 100,
              modifiedAt: '2026-08-22T00:00:00.000Z',
              hidden: false,
            },
          ],
          truncated: false,
        },
        {
          root: '/project',
          path: '/',
          parent: null,
          entries: [
            {
              name: 'file.txt',
              path: '/file.txt',
              kind: 'file',
              size: 100,
              modifiedAt: '2026-08-22T00:00:00.000Z',
              hidden: false,
            },
          ],
          truncated: false,
        },
      ]

      const entities = listingsToEntities(listings)
      expect(entities.filter((e: IEntity) => e.id === '/file.txt')).toHaveLength(1)
    })

    test('preserves listing order and entry order', async () => {
      const { listingsToEntities } = await import('../lib/svarFileTree')
      const listings: ManagedFileListing[] = [
        {
          root: '/project',
          path: '/',
          parent: null,
          entries: [
            {
              name: 'z.txt',
              path: '/z.txt',
              kind: 'file',
              size: 0,
              modifiedAt: '2026-08-22T00:00:00.000Z',
              hidden: false,
            },
            {
              name: 'a.txt',
              path: '/a.txt',
              kind: 'file',
              size: 0,
              modifiedAt: '2026-08-22T00:00:00.000Z',
              hidden: false,
            },
          ],
          truncated: false,
        },
      ]

      const entities = listingsToEntities(listings)
      expect(entities[0].id).toBe('/z.txt')
      expect(entities[1].id).toBe('/a.txt')
    })
  })
})

// Test for svarFileManagerLocale.ts functions
describe('svarFileManagerLocale', () => {
  describe('fileManagerWords', () => {
    test('returns English words for English language', async () => {
      const { fileManagerWords } = await import('../lib/svarFileManagerLocale')
      const words = fileManagerWords('en')
      expect(words.filemanager).toBeDefined()
      expect(typeof words.filemanager).toBe('object')
    })

    test('returns Chinese words for Chinese language', async () => {
      const { fileManagerWords } = await import('../lib/svarFileManagerLocale')
      const words = fileManagerWords('zh')
      expect(words.filemanager).toBeDefined()
      expect(typeof words.filemanager).toBe('object')
    })

    test('returns Chinese for zh-CN and zh-TW variants', async () => {
      const { fileManagerWords } = await import('../lib/svarFileManagerLocale')
      const zhCN = fileManagerWords('zh-CN')
      const zhTW = fileManagerWords('zh-TW')
      const zh = fileManagerWords('zh')

      expect(zhCN.filemanager).toBeDefined()
      expect(zhTW.filemanager).toBeDefined()
      expect(zh.filemanager).toBeDefined()
    })

    test('maps "My files" to "Root" in English', async () => {
      const { fileManagerWords } = await import('../lib/svarFileManagerLocale')
      const enWords = fileManagerWords('en')
      expect(enWords.filemanager['My files']).toBe('Root')
    })

    test('maps "My files" to "根目录" in Chinese', async () => {
      const { fileManagerWords } = await import('../lib/svarFileManagerLocale')
      const zhWords = fileManagerWords('zh')
      expect(zhWords.filemanager['My files']).toBe('根目录')
    })

    test('translates download to "下载" in Chinese', async () => {
      const { fileManagerWords } = await import('../lib/svarFileManagerLocale')
      const zhWords = fileManagerWords('zh')
      expect(zhWords.filemanager['Download']).toBe('下载')
    })

    test('defines all en keys in both English and Chinese', async () => {
      const { fileManagerWords } = await import('../lib/svarFileManagerLocale')
      const { en: upstream } = await import('@svar-ui/filemanager-locales')
      for (const language of ['en', 'zh']) {
        const words = fileManagerWords(language).filemanager
        for (const key of Object.keys(upstream.filemanager)) {
          expect(typeof words[key]).toBe('string')
          expect(words[key]!.length).toBeGreaterThan(0)
        }
      }
    })
  })

  describe('fileMenuOptions', () => {
    test('hides only add-file; copy/move/paste kept', async () => {
      const { fileMenuOptions } = await import('../lib/svarFileManagerLocale')
      const options = fileMenuOptions('file')

      const optionIds = (Array.isArray(options) ? options : []).map((opt: any) => opt.id).filter((id: any) => id)
      expect(optionIds).not.toContain('add-file')
      expect(optionIds).toContain('copy')
      expect(optionIds).toContain('move')
      expect(optionIds).toContain('paste')
    })

    test('body mode returns exactly ["paste"]', async () => {
      const { fileMenuOptions } = await import('../lib/svarFileManagerLocale')
      const options = fileMenuOptions('body')

      const optionIds = (Array.isArray(options) ? options : []).map((opt: any) => opt.id).filter((id: any) => id)
      expect(optionIds).toEqual(['paste'])
    })

    test('add mode contains exactly ["add-folder", "upload"] in order', async () => {
      const { fileMenuOptions } = await import('../lib/svarFileManagerLocale')
      const options = fileMenuOptions('add')

      const optionIds = (Array.isArray(options) ? options : []).map((opt: any) => opt.id).filter((id: any) => id)
      expect(optionIds).toEqual(['add-folder', 'upload'])
    })

    test('file mode keeps download, copy, move, paste, rename, delete', async () => {
      const { fileMenuOptions } = await import('../lib/svarFileManagerLocale')
      const options = fileMenuOptions('file')

      const optionIds = (Array.isArray(options) ? options : []).map((opt: any) => opt.id).filter((id: any) => id)
      expect(optionIds).toContain('download')
      expect(optionIds).toContain('copy')
      expect(optionIds).toContain('move')
      expect(optionIds).toContain('paste')
      expect(optionIds).toContain('rename')
      expect(optionIds).toContain('delete')
    })

    test('folder mode keeps copy, move, paste, rename, delete but not download', async () => {
      const { fileMenuOptions } = await import('../lib/svarFileManagerLocale')
      const options = fileMenuOptions('folder')

      const optionIds = (Array.isArray(options) ? options : []).map((opt: any) => opt.id).filter((id: any) => id)
      expect(optionIds).toContain('copy')
      expect(optionIds).toContain('move')
      expect(optionIds).toContain('paste')
      expect(optionIds).toContain('rename')
      expect(optionIds).toContain('delete')
      expect(optionIds).not.toContain('download')
    })

    test('multiselect mode keeps copy, move, delete with separator', async () => {
      const { fileMenuOptions } = await import('../lib/svarFileManagerLocale')
      const options = fileMenuOptions('multiselect')

      const optionIds = (Array.isArray(options) ? options : []).map((opt: any) => opt.id).filter((id: any) => id)
      expect(optionIds).toContain('copy')
      expect(optionIds).toContain('move')
      expect(optionIds).toContain('delete')
    })

    test('no icons contain "mdi"', async () => {
      const { fileMenuOptions } = await import('../lib/svarFileManagerLocale')
      const modes: Array<'file' | 'folder' | 'body' | 'add' | 'multiselect'> = [
        'file',
        'folder',
        'add',
        'multiselect',
      ]

      for (const mode of modes) {
        const options = fileMenuOptions(mode)
        if (Array.isArray(options)) {
          for (const opt of options) {
            if ((opt as any).icon) {
              expect((opt as any).icon).not.toContain('mdi')
            }
          }
        }
      }
    })

    test('no leading, trailing, or consecutive separators', async () => {
      const { fileMenuOptions } = await import('../lib/svarFileManagerLocale')
      const modes: Array<'file' | 'folder' | 'add' | 'multiselect'> = [
        'file',
        'folder',
        'add',
        'multiselect',
      ]

      for (const mode of modes) {
        const options = fileMenuOptions(mode)
        if (!Array.isArray(options)) continue

        for (let i = 0; i < options.length; i++) {
          const isSeparator = (options[i] as any).comp === 'separator'

          // Check for leading separator
          if (i === 0) {
            expect(isSeparator).toBe(false)
          }

          // Check for trailing separator
          if (i === options.length - 1) {
            expect(isSeparator).toBe(false)
          }

          // Check for consecutive separators
          if (i > 0 && isSeparator && (options[i - 1] as any).comp === 'separator') {
            expect(true).toBe(false) // Fail: found consecutive separators
          }
        }
      }
    })
  })
})

// Test for fileManagerApi.ts functions
describe('fileManagerApi', () => {
  const originalFetch = globalThis.fetch

  afterEach(() => {
    globalThis.fetch = originalFetch
  })

  const ctx = { sessionId: 'session-1', systemUser: 'tester' }

  describe('listDirectory', () => {
    test('calls GET /api/files with correct query parameters', async () => {
      let capturedUrl: string | undefined
      let capturedInit: RequestInit | undefined

      globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
        capturedUrl = String(input)
        capturedInit = init
        return Response.json({
          root: '/home/user',
          path: '/home/user/project',
          parent: '/home/user',
          entries: [],
          truncated: false,
        } as ManagedFileListing)
      }) as unknown as typeof fetch

      const { listDirectory } = await import('../lib/fileManagerApi')
      await listDirectory(ctx, '/home/user/project')

      expect(capturedUrl).toBeDefined()
      const url = new URL(capturedUrl!, 'http://x')
      expect(url.pathname).toBe('/api/files')
      expect(url.searchParams.get('sessionId')).toBe('session-1')
      expect(url.searchParams.get('systemUser')).toBe('tester')
      expect(url.searchParams.get('path')).toBe('/home/user/project')
      expect(capturedInit?.method).toBeUndefined() // GET is default
    })

    test('returns ManagedFileListing on success', async () => {
      const listing: ManagedFileListing = {
        root: '/home/user',
        path: '/home/user/project',
        parent: '/home/user',
        entries: [
          {
            name: 'file.txt',
            path: '/home/user/project/file.txt',
            kind: 'file',
            size: 100,
            modifiedAt: '2026-08-22T00:00:00.000Z',
            hidden: false,
          },
        ],
        truncated: false,
      }

      globalThis.fetch = (async () => Response.json(listing)) as unknown as typeof fetch

      const { listDirectory } = await import('../lib/fileManagerApi')
      const result = await listDirectory(ctx, '/home/user/project')

      expect(result).toEqual(listing)
    })

    test('throws error with message from JSON payload', async () => {
      globalThis.fetch = (async () =>
        Response.json({ message: 'Path not found' }, { status: 404 })) as unknown as typeof fetch

      const { listDirectory } = await import('../lib/fileManagerApi')
      await expect(listDirectory(ctx, '/invalid')).rejects.toThrow('Path not found')
    })

    test('throws error with fallback when body is not JSON', async () => {
      globalThis.fetch = (async () =>
        new Response('Internal Server Error', { status: 500 })) as unknown as typeof fetch

      const { listDirectory } = await import('../lib/fileManagerApi')
      await expect(listDirectory(ctx, '/path')).rejects.toThrow()
    })
  })

  describe('createFolder', () => {
    test('calls POST /api/files/folders with JSON body', async () => {
      let capturedUrl: string | undefined
      let capturedInit: RequestInit | undefined

      globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
        capturedUrl = String(input)
        capturedInit = init
        return Response.json({})
      }) as unknown as typeof fetch

      const { createFolder } = await import('../lib/fileManagerApi')
      await createFolder(ctx, '/home/user/project', 'newfolder')

      expect(capturedUrl).toBeDefined()
      const url = new URL(capturedUrl!, 'http://x')
      expect(url.pathname).toBe('/api/files/folders')
      expect(capturedInit?.method).toBe('POST')

      const body = JSON.parse(String(capturedInit?.body))
      expect(body.sessionId).toBe('session-1')
      expect(body.systemUser).toBe('tester')
      expect(body.path).toBe('/home/user/project')
      expect(body.name).toBe('newfolder')
    })

    test('throws error from JSON message field', async () => {
      globalThis.fetch = (async () =>
        Response.json({ message: 'Folder already exists' }, { status: 409 })) as unknown as typeof fetch

      const { createFolder } = await import('../lib/fileManagerApi')
      await expect(createFolder(ctx, '/home/user', 'src')).rejects.toThrow('Folder already exists')
    })
  })

  describe('renameEntry', () => {
    test('calls PATCH /api/files with JSON body', async () => {
      let capturedUrl: string | undefined
      let capturedInit: RequestInit | undefined

      globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
        capturedUrl = String(input)
        capturedInit = init
        return Response.json({})
      }) as unknown as typeof fetch

      const { renameEntry } = await import('../lib/fileManagerApi')
      await renameEntry(ctx, '/home/user/project/old.txt', 'new.txt')

      expect(capturedUrl).toBeDefined()
      const url = new URL(capturedUrl!, 'http://x')
      expect(url.pathname).toBe('/api/files')
      expect(capturedInit?.method).toBe('PATCH')

      const body = JSON.parse(String(capturedInit?.body))
      expect(body.sessionId).toBe('session-1')
      expect(body.systemUser).toBe('tester')
      expect(body.path).toBe('/home/user/project/old.txt')
      expect(body.name).toBe('new.txt')
    })
  })

  describe('deleteEntry', () => {
    test('calls DELETE /api/files with query parameters', async () => {
      let capturedUrl: string | undefined
      let capturedInit: RequestInit | undefined

      globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
        capturedUrl = String(input)
        capturedInit = init
        return Response.json({})
      }) as unknown as typeof fetch

      const { deleteEntry } = await import('../lib/fileManagerApi')
      await deleteEntry(ctx, '/home/user/project/file.txt')

      expect(capturedUrl).toBeDefined()
      const url = new URL(capturedUrl!, 'http://x')
      expect(url.pathname).toBe('/api/files')
      expect(url.searchParams.get('sessionId')).toBe('session-1')
      expect(url.searchParams.get('systemUser')).toBe('tester')
      expect(url.searchParams.get('path')).toBe('/home/user/project/file.txt')
      expect(capturedInit?.method).toBe('DELETE')
    })
  })

  describe('copyEntries', () => {
    test('calls POST /api/files/copy with correct parameters', async () => {
      let capturedUrl: string | undefined
      let capturedInit: RequestInit | undefined

      globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
        capturedUrl = String(input)
        capturedInit = init
        return Response.json({
          ok: true,
          paths: ['/dest/file.txt'],
        })
      }) as unknown as typeof fetch

      const { copyEntries } = await import('../lib/fileManagerApi')
      const result = await copyEntries(ctx, ['/src/file.txt'], '/dest')

      expect(capturedUrl).toBeDefined()
      const url = new URL(capturedUrl!, 'http://x')
      expect(url.pathname).toBe('/api/files/copy')
      expect(capturedInit?.method).toBe('POST')

      const body = JSON.parse(String(capturedInit?.body))
      expect(body.sessionId).toBe('session-1')
      expect(body.systemUser).toBe('tester')
      expect(body.paths).toEqual(['/src/file.txt'])
      expect(body.target).toBe('/dest')
      expect(result).toEqual(['/dest/file.txt'])
    })

    test('throws error with message from JSON payload', async () => {
      globalThis.fetch = (async () =>
        Response.json({ message: 'Copy failed' }, { status: 400 })) as unknown as typeof fetch

      const { copyEntries } = await import('../lib/fileManagerApi')
      await expect(copyEntries(ctx, ['/src/file.txt'], '/dest')).rejects.toThrow('Copy failed')
    })
  })

  describe('moveEntries', () => {
    test('calls POST /api/files/move with correct parameters', async () => {
      let capturedUrl: string | undefined
      let capturedInit: RequestInit | undefined

      globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
        capturedUrl = String(input)
        capturedInit = init
        return Response.json({
          ok: true,
          paths: ['/dest/file.txt'],
        })
      }) as unknown as typeof fetch

      const { moveEntries } = await import('../lib/fileManagerApi')
      const result = await moveEntries(ctx, ['/src/file.txt'], '/dest')

      expect(capturedUrl).toBeDefined()
      const url = new URL(capturedUrl!, 'http://x')
      expect(url.pathname).toBe('/api/files/move')
      expect(capturedInit?.method).toBe('POST')

      const body = JSON.parse(String(capturedInit?.body))
      expect(body.sessionId).toBe('session-1')
      expect(body.systemUser).toBe('tester')
      expect(body.paths).toEqual(['/src/file.txt'])
      expect(body.target).toBe('/dest')
      expect(result).toEqual(['/dest/file.txt'])
    })

    test('throws error with error field when message is missing', async () => {
      globalThis.fetch = (async () =>
        Response.json({ error: 'Move failed' }, { status: 409 })) as unknown as typeof fetch

      const { moveEntries } = await import('../lib/fileManagerApi')
      await expect(moveEntries(ctx, ['/src/file.txt'], '/dest')).rejects.toThrow('Move failed')
    })
  })

  describe('uploadFile', () => {
    const originalXHR = globalThis.XMLHttpRequest

    afterEach(() => {
      globalThis.XMLHttpRequest = originalXHR
    })

    test('calls POST /api/files/upload with query string metadata and raw File body', async () => {
      let capturedUrl: string | undefined
      let capturedMethod: string | undefined
      let capturedHeaders: Record<string, string> = {}
      let capturedBody: any

      class MockXHR {
        url: string = ''
        method: string = ''
        headers: Record<string, string> = {}
        upload = {
          onprogress: null as any,
        }
        onload: (() => void) | null = null
        onerror: (() => void) | null = null
        status = 201
        responseText = '{}'

        open(method: string, url: string) {
          this.method = method
          this.url = url
          capturedMethod = method
          capturedUrl = url
        }

        setRequestHeader(name: string, value: string) {
          this.headers[name] = value
          capturedHeaders[name] = value
        }

        send(data: any) {
          capturedBody = data
          if (this.onload) {
            this.onload()
          }
        }
      }

      globalThis.XMLHttpRequest = MockXHR as any

      const { uploadFile } = await import('../lib/fileManagerApi')
      const file = new File(['content'], 'test.txt', { type: 'text/plain' })
      await uploadFile(ctx, '/home/user/project', file)

      expect(capturedMethod).toBe('POST')
      expect(capturedUrl).toBeDefined()
      const url = new URL(capturedUrl!, 'http://x')
      expect(url.pathname).toBe('/api/files/upload')
      expect(url.searchParams.get('sessionId')).toBe('session-1')
      expect(url.searchParams.get('systemUser')).toBe('tester')
      expect(url.searchParams.get('path')).toBe('/home/user/project')
      expect(url.searchParams.get('name')).toBe('test.txt')
      expect(capturedHeaders['Content-Type']).toBe('application/octet-stream')
      expect(capturedBody).toBe(file)
    })

    test('URL query contains sessionId, systemUser, path, and name', async () => {
      let capturedUrl: string | undefined

      class MockXHR {
        upload = { onprogress: null as any }
        onload: (() => void) | null = null
        status = 201
        responseText = '{}'

        open(_method: string, url: string) {
          capturedUrl = url
        }

        setRequestHeader() {}
        send() {
          if (this.onload) this.onload()
        }
      }

      globalThis.XMLHttpRequest = MockXHR as any

      const { uploadFile } = await import('../lib/fileManagerApi')
      const file = new File(['data'], 'myfile.bin')
      await uploadFile(ctx, '/some/path', file)

      expect(capturedUrl).toBeDefined()
      const url = new URL(capturedUrl!, 'http://x')
      expect(url.searchParams.get('sessionId')).toBe('session-1')
      expect(url.searchParams.get('systemUser')).toBe('tester')
      expect(url.searchParams.get('path')).toBe('/some/path')
      expect(url.searchParams.get('name')).toBe('myfile.bin')
    })

    test('Content-Type header is set to application/octet-stream', async () => {
      let contentTypeHeader: string | undefined

      class MockXHR {
        upload = { onprogress: null as any }
        onload: (() => void) | null = null
        status = 201
        responseText = '{}'

        open() {}
        setRequestHeader(name: string, value: string) {
          if (name === 'Content-Type') {
            contentTypeHeader = value
          }
        }

        send() {
          if (this.onload) this.onload()
        }
      }

      globalThis.XMLHttpRequest = MockXHR as any

      const { uploadFile } = await import('../lib/fileManagerApi')
      const file = new File(['data'], 'test.bin')
      await uploadFile(ctx, '/path', file)

      expect(contentTypeHeader).toBe('application/octet-stream')
    })

    test('send receives the File itself, not FormData', async () => {
      let sentData: any

      class MockXHR {
        upload = { onprogress: null as any }
        onload: (() => void) | null = null
        status = 201
        responseText = '{}'

        open() {}
        setRequestHeader() {}
        send(data: any) {
          sentData = data
          if (this.onload) this.onload()
        }
      }

      globalThis.XMLHttpRequest = MockXHR as any

      const { uploadFile } = await import('../lib/fileManagerApi')
      const file = new File(['raw bytes'], 'test.bin', { type: 'application/octet-stream' })
      await uploadFile(ctx, '/path', file)

      expect(sentData).toBe(file)
      expect(sentData).toBeInstanceOf(File)
    })

    test('calls onProgress callback when lengthComputable', async () => {
      const progressEvents: Array<{ loaded: number; total: number }> = []

      class MockXHR {
        upload = {
          onprogress: null as any,
        }
        onload: (() => void) | null = null
        status = 201
        responseText = '{}'

        open() {}
        setRequestHeader() {}
        send() {
          if (this.upload.onprogress) {
            this.upload.onprogress({
              lengthComputable: true,
              loaded: 50,
              total: 100,
            })
            this.upload.onprogress({
              lengthComputable: true,
              loaded: 100,
              total: 100,
            })
          }
          if (this.onload) {
            this.onload()
          }
        }
      }

      globalThis.XMLHttpRequest = MockXHR as any

      const { uploadFile } = await import('../lib/fileManagerApi')
      const file = new File(['content'], 'test.txt')
      await uploadFile(ctx, '/home/user', file, (loaded, total) => {
        progressEvents.push({ loaded, total })
      })

      expect(progressEvents).toHaveLength(2)
      expect(progressEvents[0]).toEqual({ loaded: 50, total: 100 })
      expect(progressEvents[1]).toEqual({ loaded: 100, total: 100 })
    })

    test('413 response rejects with UploadTooLargeError (instanceof)', async () => {
      class MockXHR {
        upload = { onprogress: null as any }
        onload: (() => void) | null = null
        status = 413
        responseText = ''

        open() {}
        setRequestHeader() {}
        send() {
          if (this.onload) this.onload()
        }
      }

      globalThis.XMLHttpRequest = MockXHR as any

      const { uploadFile, UploadTooLargeError } = await import('../lib/fileManagerApi')
      const file = new File(['data'], 'large.bin')
      const error = await uploadFile(ctx, '/path', file).catch((e) => e)

      expect(error).toBeInstanceOf(UploadTooLargeError)
      expect(error.name).toBe('UploadTooLargeError')
      expect(error.message).toBe('File is too large')
    })

    test('throws error with message from JSON payload on non-2xx non-413 status', async () => {
      class MockXHR {
        upload = { onprogress: null as any }
        onload: (() => void) | null = null
        status = 400
        responseText = '{"message":"Upload failed"}'

        open() {}
        setRequestHeader() {}
        send() {
          if (this.onload) {
            this.onload()
          }
        }
      }

      globalThis.XMLHttpRequest = MockXHR as any

      const { uploadFile } = await import('../lib/fileManagerApi')
      const file = new File(['content'], 'test.txt')
      await expect(uploadFile(ctx, '/home/user', file)).rejects.toThrow('Upload failed')
    })

    test('throws error with error field when message is missing', async () => {
      class MockXHR {
        upload = { onprogress: null as any }
        onload: (() => void) | null = null
        status = 400
        responseText = '{"error":"Bad request"}'

        open() {}
        setRequestHeader() {}
        send() {
          if (this.onload) {
            this.onload()
          }
        }
      }

      globalThis.XMLHttpRequest = MockXHR as any

      const { uploadFile } = await import('../lib/fileManagerApi')
      const file = new File(['content'], 'test.txt')
      await expect(uploadFile(ctx, '/home/user', file)).rejects.toThrow('Bad request')
    })

    test('throws "Failed to upload" on network error', async () => {
      class MockXHR {
        upload = { onprogress: null as any }
        onerror: (() => void) | null = null

        open() {}
        setRequestHeader() {}
        send() {
          if (this.onerror) {
            this.onerror()
          }
        }
      }

      globalThis.XMLHttpRequest = MockXHR as any

      const { uploadFile } = await import('../lib/fileManagerApi')
      const file = new File(['content'], 'test.txt')
      await expect(uploadFile(ctx, '/home/user', file)).rejects.toThrow('Failed to upload')
    })

    test('uses fallback error message for non-JSON response', async () => {
      class MockXHR {
        upload = { onprogress: null as any }
        onload: (() => void) | null = null
        status = 500
        responseText = 'Internal Server Error'

        open() {}
        setRequestHeader() {}
        send() {
          if (this.onload) {
            this.onload()
          }
        }
      }

      globalThis.XMLHttpRequest = MockXHR as any

      const { uploadFile } = await import('../lib/fileManagerApi')
      const file = new File(['content'], 'test.txt')
      await expect(uploadFile(ctx, '/home/user', file)).rejects.toThrow('Failed to upload')
    })
  })

  describe('downloadUrl', () => {
    test('returns URL with correct path and query parameters', async () => {
      const { downloadUrl } = await import('../lib/fileManagerApi')
      const url = downloadUrl(ctx, '/home/user/project/file.txt')

      const parsed = new URL(url, 'http://x')
      expect(parsed.pathname).toBe('/api/files/download')
      expect(parsed.searchParams.get('sessionId')).toBe('session-1')
      expect(parsed.searchParams.get('systemUser')).toBe('tester')
      expect(parsed.searchParams.get('path')).toBe('/home/user/project/file.txt')
    })

    test('returns a string URL', async () => {
      const { downloadUrl } = await import('../lib/fileManagerApi')
      const url = downloadUrl(ctx, '/path/to/file.pdf')

      expect(typeof url).toBe('string')
      expect(url.startsWith('/api/files/download')).toBe(true)
    })
  })

  describe('error handling', () => {
    test('throws error with message field first', async () => {
      globalThis.fetch = (async () =>
        Response.json(
          { message: 'Primary error', error: 'Secondary error' },
          { status: 400 }
        )) as unknown as typeof fetch

      const { listDirectory } = await import('../lib/fileManagerApi')
      await expect(listDirectory(ctx, '/path')).rejects.toThrow('Primary error')
    })

    test('throws error with error field when message is missing', async () => {
      globalThis.fetch = (async () =>
        Response.json({ error: 'Error occurred' }, { status: 400 })) as unknown as typeof fetch

      const { listDirectory } = await import('../lib/fileManagerApi')
      await expect(listDirectory(ctx, '/path')).rejects.toThrow('Error occurred')
    })

    test('uses fallback message when body is not JSON', async () => {
      globalThis.fetch = (async () => new Response('Bad Gateway', { status: 502 })) as unknown as typeof fetch

      const { listDirectory } = await import('../lib/fileManagerApi')
      await expect(listDirectory(ctx, '/path')).rejects.toThrow()
    })
  })
})

describe('withFolderChain', () => {
  test('bridges ancestors that could not be listed so the target stays connected', async () => {
    const { withFolderChain } = await import('../lib/svarFileTree')
    const entities: IEntity[] = [{ id: '/a/b/c', type: 'folder', lazy: true }]
    expect(withFolderChain(entities, ['/', '/a', '/a/b', '/a/b/c'])).toEqual([
      { id: '/a', type: 'folder' },
      { id: '/a/b', type: 'folder' },
      { id: '/a/b/c', type: 'folder', lazy: true },
    ])
  })

  test('returns the input unchanged when every ancestor is already present', async () => {
    const { withFolderChain } = await import('../lib/svarFileTree')
    const entities: IEntity[] = [{ id: '/a', type: 'folder' }]
    expect(withFolderChain(entities, ['/', '/a'])).toBe(entities)
  })
})
