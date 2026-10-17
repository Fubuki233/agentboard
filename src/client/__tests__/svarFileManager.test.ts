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
    test('removes copy, move, paste, add-file from file mode', async () => {
      const { fileMenuOptions } = await import('../lib/svarFileManagerLocale')
      const options = fileMenuOptions('file')

      const optionIds = (Array.isArray(options) ? options : []).map((opt: any) => opt.id).filter((id: any) => id)
      expect(optionIds).not.toContain('copy')
      expect(optionIds).not.toContain('move')
      expect(optionIds).not.toContain('paste')
      expect(optionIds).not.toContain('add-file')
    })

    test('removes copy, move, paste, add-file from folder mode', async () => {
      const { fileMenuOptions } = await import('../lib/svarFileManagerLocale')
      const options = fileMenuOptions('folder')

      const optionIds = (Array.isArray(options) ? options : []).map((opt: any) => opt.id).filter((id: any) => id)
      expect(optionIds).not.toContain('copy')
      expect(optionIds).not.toContain('move')
      expect(optionIds).not.toContain('paste')
      expect(optionIds).not.toContain('add-file')
    })

    test('body mode returns false', async () => {
      const { fileMenuOptions } = await import('../lib/svarFileManagerLocale')
      const options = fileMenuOptions('body')
      expect(options).toBe(false)
    })

    test('add mode contains exactly ["add-folder", "upload"] in order', async () => {
      const { fileMenuOptions } = await import('../lib/svarFileManagerLocale')
      const options = fileMenuOptions('add')

      const optionIds = (Array.isArray(options) ? options : []).map((opt: any) => opt.id).filter((id: any) => id)
      expect(optionIds).toEqual(['add-folder', 'upload'])
    })

    test('file mode keeps download, rename, delete', async () => {
      const { fileMenuOptions } = await import('../lib/svarFileManagerLocale')
      const options = fileMenuOptions('file')

      const optionIds = (Array.isArray(options) ? options : []).map((opt: any) => opt.id).filter((id: any) => id)
      expect(optionIds).toContain('download')
      expect(optionIds).toContain('rename')
      expect(optionIds).toContain('delete')
    })

    test('folder mode keeps rename, delete but not download', async () => {
      const { fileMenuOptions } = await import('../lib/svarFileManagerLocale')
      const options = fileMenuOptions('folder')

      const optionIds = (Array.isArray(options) ? options : []).map((opt: any) => opt.id).filter((id: any) => id)
      expect(optionIds).toContain('rename')
      expect(optionIds).toContain('delete')
      expect(optionIds).not.toContain('download')
    })

    test('multiselect mode keeps delete', async () => {
      const { fileMenuOptions } = await import('../lib/svarFileManagerLocale')
      const options = fileMenuOptions('multiselect')

      const optionIds = (Array.isArray(options) ? options : []).map((opt: any) => opt.id).filter((id: any) => id)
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

  describe('uploadFile', () => {
    test('calls POST /api/files/upload with FormData', async () => {
      let capturedUrl: string | undefined
      let capturedInit: RequestInit | undefined
      let capturedFormData: FormData | undefined

      globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
        capturedUrl = String(input)
        capturedInit = init
        if (init?.body instanceof FormData) {
          capturedFormData = init.body
        }
        return Response.json({})
      }) as unknown as typeof fetch

      const { uploadFile } = await import('../lib/fileManagerApi')
      const file = new File(['content'], 'test.txt', { type: 'text/plain' })
      await uploadFile(ctx, '/home/user/project', file)

      expect(capturedUrl).toBeDefined()
      const url = new URL(capturedUrl!, 'http://x')
      expect(url.pathname).toBe('/api/files/upload')
      expect(capturedInit?.method).toBe('POST')
      expect(capturedFormData).toBeDefined()
      expect(capturedFormData?.get('sessionId')).toBe('session-1')
      expect(capturedFormData?.get('systemUser')).toBe('tester')
      expect(capturedFormData?.get('path')).toBe('/home/user/project')
      // FormData re-wraps File values, so compare the uploaded content rather than identity.
      const uploaded = capturedFormData?.get('file')
      expect(uploaded).toBeInstanceOf(File)
      expect((uploaded as File).name).toBe('test.txt')
      expect(await (uploaded as File).text()).toBe('content')
    })

    test('throws error from JSON error field', async () => {
      globalThis.fetch = (async () =>
        Response.json({ error: 'Upload failed' }, { status: 400 })) as unknown as typeof fetch

      const { uploadFile } = await import('../lib/fileManagerApi')
      const file = new File(['content'], 'test.txt', { type: 'text/plain' })
      await expect(uploadFile(ctx, '/home/user', file)).rejects.toThrow('Upload failed')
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
