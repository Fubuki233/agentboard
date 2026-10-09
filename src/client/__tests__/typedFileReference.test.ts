import { describe, expect, test } from 'bun:test'
import { resolveTypedFileReference } from '../lib/typedFileReference'

function resolver(existing: Record<string, string>) {
  const calls: string[] = []
  const resolve = async (requested: string) => {
    calls.push(requested)
    const found = existing[requested]
    if (!found) throw new Error(`missing ${requested}`)
    return found
  }
  return { calls, resolve }
}

describe('resolveTypedFileReference', () => {
  test('resolves relative input against the browsed folder and keeps the location', async () => {
    const { calls, resolve } = resolver({ '/project/src/App.tsx': 'app' })
    expect(await resolveTypedFileReference('App.tsx:12:3', '/project/src/', resolve))
      .toEqual({ resolved: 'app', line: 12, column: 3 })
    expect(calls).toEqual(['/project/src/App.tsx'])
  })

  test('falls back to the raw relative path so the server can search the project', async () => {
    const { calls, resolve } = resolver({ 'web/index.ts': 'index' })
    expect(await resolveTypedFileReference('web/index.ts', '/project/docs', resolve))
      .toEqual({ resolved: 'index', line: undefined, column: undefined })
    expect(calls).toEqual(['/project/docs/web/index.ts', 'web/index.ts'])
  })

  test('sends absolute and home paths unchanged and surfaces their errors', async () => {
    const { calls, resolve } = resolver({ '~/notes.md': 'notes' })
    expect((await resolveTypedFileReference('~/notes.md', '/project', resolve))?.resolved).toBe('notes')
    await expect(resolveTypedFileReference('/etc/missing', '/project', resolve)).rejects.toThrow('missing /etc/missing')
    expect(calls).toEqual(['~/notes.md', '/etc/missing'])
  })

  test('ignores empty input', async () => {
    const { calls, resolve } = resolver({})
    expect(await resolveTypedFileReference('  ', '/project', resolve)).toBeNull()
    expect(calls).toEqual([])
  })
})
