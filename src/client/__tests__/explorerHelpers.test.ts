import { describe, expect, test } from 'bun:test'
import type { ManagedFileEntry } from '@shared/types'
import {
  movablePaths,
  rebasePath,
  relativePath,
  renameSelectionEnd,
  topLevelPaths,
  validateEntryName,
} from '../components/explorer/explorerPaths'
import { iconFor } from '../components/explorer/fileIcons'
import { osFileDropEffect } from '../components/explorer/ExplorerRow'
import { ExplorerCache } from '../components/explorer/explorerCache'

const file = (path: string): ManagedFileEntry => ({
  name: path.slice(path.lastIndexOf('/') + 1),
  path,
  kind: 'file',
  size: 1,
  modifiedAt: '',
  hidden: false,
})

describe('E1 copy relative path', () => {
  test('nested path is relative to the project root', () => {
    expect(relativePath('/proj/src/a/b.ts', '/proj')).toBe('src/a/b.ts')
    expect(relativePath('/proj/README.md', '/proj/')).toBe('README.md')
  })
  test('the root itself is "."', () => {
    expect(relativePath('/proj', '/proj')).toBe('.')
  })
})

describe('E2 moving', () => {
  test('cannot move into itself or its own descendant', () => {
    expect(movablePaths(['/p/a'], '/p/a')).toEqual([])
    expect(movablePaths(['/p/a'], '/p/a/b/c')).toEqual([])
    expect(movablePaths(['/p/a', '/p/x'], '/p/a/b')).toEqual(['/p/x'])
  })
  test('sibling folder with shared name prefix is not treated as descendant', () => {
    expect(movablePaths(['/p/a'], '/p/ab')).toEqual(['/p/a'])
  })
  test('folder and its selected child: only top-level moves', () => {
    expect(topLevelPaths(['/p/a/b.ts', '/p/a', '/p/c.ts'])).toEqual(['/p/a', '/p/c.ts'])
    expect(movablePaths(['/p/a/b.ts', '/p/a'], '/p/dest')).toEqual(['/p/a'])
  })
})

describe('E3 name validation', () => {
  test('rejects empty, slash, dot names', () => {
    expect(validateEntryName('', [])).toBe('empty')
    expect(validateEntryName('   ', [])).toBe('empty')
    expect(validateEntryName('a/b', [])).toBe('invalid')
    expect(validateEntryName('.', [])).toBe('invalid')
    expect(validateEntryName('..', [])).toBe('invalid')
  })
  test('rejects names already in the folder, accepts new ones', () => {
    expect(validateEntryName('a.ts', ['a.ts', 'b.ts'])).toBe('exists')
    expect(validateEntryName('c.ts', ['a.ts', 'b.ts'])).toBeNull()
  })
  test('renaming to its own current name is not a conflict', () => {
    expect(validateEntryName('a.ts', ['a.ts'], 'a.ts')).toBeNull()
  })
  test('rename pre-selects the name without extension', () => {
    expect(renameSelectionEnd('index.test.ts', 'file')).toBe('index.test'.length)
    expect(renameSelectionEnd('Makefile', 'file')).toBe('Makefile'.length)
    expect(renameSelectionEnd('.gitignore', 'file')).toBe('.gitignore'.length)
    expect(renameSelectionEnd('v1.2', 'directory')).toBe(4)
  })
})

describe('E4 rebase after rename or move', () => {
  test('paths under the old folder move to the new location', () => {
    expect(rebasePath('/p/old/x/y.ts', '/p/old', '/p/new')).toBe('/p/new/x/y.ts')
    expect(rebasePath('/p/old', '/p/old', '/p/new')).toBe('/p/new')
  })
  test('unrelated paths are untouched', () => {
    expect(rebasePath('/p/older/y.ts', '/p/old', '/p/new')).toBeNull()
    expect(rebasePath('/p/other', '/p/old', '/p/new')).toBeNull()
  })
})

describe('E5 icons', () => {
  test('well-known names get specific icons', () => {
    const icons = ['package.json', 'Dockerfile', 'a.ts', 'README.md'].map((n) => iconFor(n, 'file'))
    for (const icon of icons) expect(icon).not.toBe('file')
    expect(new Set(icons).size).toBe(4)
    expect(iconFor('dockerfile', 'file')).toBe(iconFor('Dockerfile', 'file'))
  })
  test('unknown extension falls back to generic file icon', () => {
    expect(iconFor('data.zzzunknown', 'file')).toBe('file')
  })
  test('folder vs open folder', () => {
    expect(iconFor('whatever-dir', 'directory')).toBe('folder')
    expect(iconFor('whatever-dir', 'directory', true)).toBe('folder-open')
  })
})

describe('E6 ExplorerCache', () => {
  const make = (list: (p: string) => Promise<ManagedFileEntry[]>) => {
    const errors: unknown[] = []
    let changes = 0
    const cache = new ExplorerCache('/p', list, () => changes++, (e) => errors.push(e))
    return { cache, errors, changes: () => changes }
  }

  test('listing caches the folder and reload refreshes it', async () => {
    let calls = 0
    let listing = [file('/p/a.ts')]
    const { cache } = make(async () => {
      calls++
      return listing
    })
    expect(cache.has('/p')).toBe(false)
    expect(await cache.load('/p')).toBe(true)
    expect(cache.childNames('/p')).toEqual(['a.ts'])
    cache.ensure('/p')
    expect(calls).toBe(1)
    listing = [file('/p/b.ts')]
    expect(await cache.load('/p')).toBe(true)
    expect(calls).toBe(2)
    expect(cache.childNames('/p')).toEqual(['b.ts'])
    expect(cache.knows('/p/b.ts')).toBe(true)
  })

  test('an upload finishing while the folder\'s first listing is in flight still shows up', async () => {
    // Regression: dropping a file on a collapsed folder expands it; a fast upload settled
    // before that listing returned, so the folder was not reloaded and the file stayed hidden.
    const replies: Array<(entries: ManagedFileEntry[]) => void> = []
    const { cache } = make(() => new Promise((resolve) => { replies.push(resolve) }))
    cache.ensure('/p/docs')
    cache.refreshIfListed('/p/docs')
    expect(replies).toHaveLength(2)
    replies[1]([file('/p/docs/a.md'), file('/p/docs/new.txt')])
    replies[0]([file('/p/docs/a.md')])
    await Promise.resolve()
    await Promise.resolve()
    expect(cache.childNames('/p/docs')).toEqual(['a.md', 'new.txt'])
  })

  test('refreshIfListed leaves folders the tree never listed alone', () => {
    let calls = 0
    const { cache } = make(async () => {
      calls++
      return []
    })
    cache.refreshIfListed('/p/elsewhere')
    expect(calls).toBe(0)
  })

  test('a failing load reports once, marks folder listed and is not retried by ensure', async () => {
    let calls = 0
    const { cache, errors } = make(async () => {
      calls++
      throw new Error('boom')
    })
    expect(await cache.load('/p')).toBe(false)
    expect(errors).toHaveLength(1)
    expect(cache.has('/p')).toBe(true)
    expect(cache.childPaths('/p')).toEqual([])
    cache.ensure('/p')
    cache.ensure('/p')
    expect(calls).toBe(1)
    expect(cache.isLoading('/p')).toBe(false)
  })

  test('explicit reload retries after a failure', async () => {
    let fail = true
    const { cache } = make(async () => {
      if (fail) throw new Error('x')
      return [file('/p/a.ts')]
    })
    await cache.load('/p')
    fail = false
    expect(await cache.load('/p')).toBe(true)
    expect(cache.childNames('/p')).toEqual(['a.ts'])
  })
})

describe('E7 desktop file drop effect', () => {
  test('copies when the source allows copying', () => {
    for (const allowed of ['all', 'uninitialized', 'copy', 'copyMove', 'copyLink'] as const) {
      expect(osFileDropEffect(allowed)).toBe('copy')
    }
  })

  test('uses an effect the source offers when copy is not one of them', () => {
    // Regression: always asking for copy made Edge refuse drops from move-only sources.
    expect(osFileDropEffect('move')).toBe('move')
    expect(osFileDropEffect('linkMove')).toBe('move')
    expect(osFileDropEffect('link')).toBe('link')
  })
})
