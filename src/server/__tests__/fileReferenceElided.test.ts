import { afterAll, beforeAll, describe, expect, test } from 'bun:test'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import {
  matchesReference,
  referenceSearchSuffix,
  REMOTE_REFERENCE_SEARCH_PY,
  searchFileReference,
  tailElision,
} from '../fileReferenceSearch'

let root = ''
let scratch = ''

const ELIDED_QUERIES = [
  '…/client/hooks/useTerminal.ts',
  'src/…/hooks/useTerminal.ts',
  'src/…/other/useTerminal.ts',
  'lib/…/hooks/useTerminal.ts',
  '/home/u/…/hooks/useTerminal.ts',
  '~/…/useTerminal.ts',
  'src/…/hooks/',
  'hooks/useTerminal.ts',
  'src/client/hooks/useTerminal.ts',
  '…/',
  'src/…/..',
  'src/…/../hooks/useTerminal.ts',
  '../hooks/useTerminal.ts',
]

beforeAll(() => {
  root = fs.mkdtempSync(path.join(os.tmpdir(), 'reference-search-'))
  // Scratch lives outside the searched tree; it holds the generated Python script.
  scratch = fs.mkdtempSync(path.join(os.tmpdir(), 'reference-search-script-'))
  for (const file of ['src/client/hooks/useTerminal.ts', 'lib/other/useTerminal.ts']) {
    fs.mkdirSync(path.dirname(path.join(root, file)), { recursive: true })
    fs.writeFileSync(path.join(root, file), '')
  }
})

afterAll(() => {
  fs.rmSync(root, { recursive: true, force: true })
  fs.rmSync(scratch, { recursive: true, force: true })
})

describe('referenceSearchSuffix with elided segments', () => {
  test('a leading …/ leaves an unanchored tail', () => {
    expect(referenceSearchSuffix('…/client/hooks/useTerminal.ts')).toEqual({
      suffix: 'client/hooks/useTerminal.ts',
      prefix: null,
      directoryOnly: false,
    })
  })

  test('a visible prefix before the ellipsis is kept as the required prefix', () => {
    expect(referenceSearchSuffix('src/…/hooks/useTerminal.ts')).toEqual({
      suffix: 'hooks/useTerminal.ts',
      prefix: 'src',
      directoryOnly: false,
    })
  })

  test('an absolute prefix is dropped and only the visible tail is used', () => {
    expect(referenceSearchSuffix('/home/u/…/hooks/useTerminal.ts')).toEqual({
      suffix: 'hooks/useTerminal.ts',
      prefix: null,
      directoryOnly: false,
    })
  })

  test('a home-relative elided reference resolves by its tail only', () => {
    expect(referenceSearchSuffix('~/…/x')).toEqual({ suffix: 'x', prefix: null, directoryOnly: false })
  })

  test('a trailing slash marks the query as directory-only', () => {
    expect(referenceSearchSuffix('src/…/hooks/')).toEqual({
      suffix: 'hooks',
      prefix: 'src',
      directoryOnly: true,
    })
  })

  test.each([
    ['…/ alone', '…/'],
    ['.. in the tail', 'src/…/..'],
    ['.. in the prefix', 'src/../…/x.ts'],
    ['a ..-only tail after a prefix', 'lib/…/../'],
  ])('is null for %s', (_label, requested) => {
    expect(referenceSearchSuffix(requested)).toBeNull()
  })

  test('without an ellipsis, absolute and ..-containing paths stay unsearchable', () => {
    expect(referenceSearchSuffix('/etc/hosts')).toBeNull()
    expect(referenceSearchSuffix('../hooks/useTerminal.ts')).toBeNull()
  })
})

describe('matchesReference', () => {
  const query = { suffix: 'hooks/useTerminal.ts', prefix: 'src', directoryOnly: false }

  test('requires the prefix and at least one segment between it and the tail', () => {
    expect(matchesReference('src/client/hooks/useTerminal.ts', query)).toBe(true)
    expect(matchesReference('lib/client/hooks/useTerminal.ts', query)).toBe(false)
    expect(matchesReference('src/hooks/useTerminal.ts', query)).toBe(false)
  })

  test('an unprefixed query matches any tail at a segment boundary', () => {
    const open = { suffix: 'hooks/useTerminal.ts', prefix: null, directoryOnly: false }
    expect(matchesReference('a/b/hooks/useTerminal.ts', open)).toBe(true)
    expect(matchesReference('a/xhooks/useTerminal.ts', open)).toBe(false)
  })
})

describe('searchFileReference on a project tree', () => {
  test('…/ tail resolves to the matching file', async () => {
    expect(await searchFileReference(root, '…/client/hooks/useTerminal.ts')).toBe(
      path.join(root, 'src/client/hooks/useTerminal.ts'),
    )
  })

  test('src/…/hooks resolves only under src', async () => {
    expect(await searchFileReference(root, 'src/…/hooks/useTerminal.ts')).toBe(
      path.join(root, 'src/client/hooks/useTerminal.ts'),
    )
    expect(await searchFileReference(root, 'src/…/other/useTerminal.ts')).toBeNull()
  })

  test('lib/…/hooks does not resolve, since the hooks file lives under src', async () => {
    expect(await searchFileReference(root, 'lib/…/hooks/useTerminal.ts')).toBeNull()
  })

  test('an absolute elided path resolves by its visible tail', async () => {
    expect(await searchFileReference(root, '/home/u/…/hooks/useTerminal.ts')).toBe(
      path.join(root, 'src/client/hooks/useTerminal.ts'),
    )
  })

  test('~/…/name resolves to the shortest match for the tail', async () => {
    expect(await searchFileReference(root, '~/…/useTerminal.ts')).toBe(
      path.join(root, 'lib/other/useTerminal.ts'),
    )
  })

  test('a trailing-slash elided directory resolves to a directory', async () => {
    expect(await searchFileReference(root, 'src/…/hooks/')).toBe(path.join(root, 'src/client/hooks'))
  })

  test('…/ alone and ..-containing tails resolve to null', async () => {
    expect(await searchFileReference(root, '…/')).toBeNull()
    expect(await searchFileReference(root, 'src/…/..')).toBeNull()
    expect(await searchFileReference(root, 'src/…/../hooks/useTerminal.ts')).toBeNull()
  })
})

describe('REMOTE_REFERENCE_SEARCH_PY agrees with searchFileReference', () => {
  const pythonAvailable = Bun.which('python3') !== null

  test.skipIf(!pythonAvailable)('the Python twin returns the same result for every query', async () => {
    const script = path.join(scratch, 'search_reference_check.py')
    fs.writeFileSync(
      script,
      [
        'import os',
        'import json',
        `root = ${JSON.stringify(root)}`,
        REMOTE_REFERENCE_SEARCH_PY,
        `queries = ${JSON.stringify(ELIDED_QUERIES)}`,
        'print(json.dumps({q: search_reference(q) for q in queries}))',
        '',
      ].join('\n'),
    )

    const proc = Bun.spawn({
      cmd: ['python3', '-I', script],
      stdout: 'pipe',
      stderr: 'pipe',
    })
    const stdout = await new Response(proc.stdout).text()
    const stderr = await new Response(proc.stderr).text()
    expect(await proc.exited).toBe(0)
    expect(stderr).toBe('')

    const python = JSON.parse(stdout) as Record<string, string | null>
    for (const query of ELIDED_QUERIES) {
      const ts = await searchFileReference(root, query)
      expect({ query, result: python[query] ?? null }).toEqual({ query, result: ts })
    }
  })
})

describe('tailElision', () => {
  test('splits the directory and the visible stem of a name cut short with …', () => {
    expect(tailElision('reports/truth-au…')).toEqual({ directory: 'reports', stem: 'truth-au' })
    expect(tailElision('/a/b/reports/truth-au…')).toEqual({ directory: '/a/b/reports', stem: 'truth-au' })
    expect(tailElision('/truth…')).toEqual({ directory: '/', stem: 'truth' })
  })

  test('is null when the name is not cut at the end', () => {
    expect(tailElision('truth-au…')).toBeNull()
    expect(tailElision('reports/truth-au')).toBeNull()
    expect(tailElision('reports/…')).toBeNull()
    expect(tailElision('reports/a…b…')).toBeNull()
    expect(tailElision('…/reports/truth-au')).toBeNull()
  })
})

const pythonTwinAvailable = Bun.which('python3') !== null

async function pythonResults(
  treeRoot: string,
  queries: string[],
  env: Record<string, string | undefined> = process.env,
): Promise<Record<string, string | null>> {
  const script = path.join(scratch, `tail-check-${queries.length}-${Math.random().toString(36).slice(2)}.py`)
  fs.writeFileSync(
    script,
    [
      'import os',
      'import json',
      `root = ${JSON.stringify(treeRoot)}`,
      REMOTE_REFERENCE_SEARCH_PY,
      `queries = ${JSON.stringify(queries)}`,
      'print(json.dumps({q: search_reference(q) for q in queries}))',
      '',
    ].join('\n'),
  )
  const proc = Bun.spawn({ cmd: ['python3', '-I', script], env, stdout: 'pipe', stderr: 'pipe' })
  const stdout = await new Response(proc.stdout).text()
  expect(await proc.exited).toBe(0)
  return JSON.parse(stdout) as Record<string, string | null>
}

describe('searchFileReference completes a name cut short at the end', () => {
  let tree = ''

  beforeAll(() => {
    tree = fs.mkdtempSync(path.join(os.tmpdir(), 'tail-elided-'))
    const files = [
      'reports/truth-au-2026.md',
      'reports/shared-a.md',
      'reports/shared-b/keep.txt',
      'reports/unique-dir/readme.md',
      'deep/x/logs/truth-au-final.log',
    ]
    for (const file of files) {
      fs.mkdirSync(path.dirname(path.join(tree, file)), { recursive: true })
      fs.writeFileSync(path.join(tree, file), '')
    }
  })

  afterAll(() => {
    fs.rmSync(tree, { recursive: true, force: true })
  })

  test('a unique stem resolves to that file', async () => {
    expect(await searchFileReference(tree, 'reports/truth-au…')).toBe(
      path.join(tree, 'reports/truth-au-2026.md'),
    )
  })

  test('a unique stem that names a directory resolves to the directory', async () => {
    expect(await searchFileReference(tree, 'reports/uniq…')).toBe(path.join(tree, 'reports/unique-dir'))
  })

  test('several entries sharing the stem resolve to the containing directory', async () => {
    expect(await searchFileReference(tree, 'reports/shared…')).toBe(path.join(tree, 'reports'))
  })

  test('no entry with the stem resolves to null', async () => {
    expect(await searchFileReference(tree, 'reports/nothing…')).toBeNull()
  })

  test('a directory elided in the middle is found and the cut name is completed inside it', async () => {
    expect(await searchFileReference(tree, '…/reports/truth-au…')).toBe(
      path.join(tree, 'reports/truth-au-2026.md'),
    )
    expect(await searchFileReference(tree, '…/logs/truth-au…')).toBe(
      path.join(tree, 'deep/x/logs/truth-au-final.log'),
    )
  })

  test.skipIf(!pythonTwinAvailable)('the Python twin completes the same cut names', async () => {
    const queries = [
      'reports/truth-au…',
      'reports/uniq…',
      'reports/shared…',
      'reports/nothing…',
      '…/reports/truth-au…',
      '…/logs/truth-au…',
      '…/',
    ]
    const python = await pythonResults(tree, queries)
    for (const query of queries) {
      const ts = await searchFileReference(tree, query)
      expect({ query, result: python[query] ?? null }).toEqual({ query, result: ts })
    }
  })
})

describe('searchFileReference with a home directory', () => {
  // os.homedir() is cached per process, so HOME is set in a child process
  // instead of mutating this test process.
  test('a home-relative cut name resolves under HOME, and the Python twin agrees', async () => {
    const home = fs.mkdtempSync(path.join(os.tmpdir(), 'tail-home-'))
    const tree = fs.mkdtempSync(path.join(os.tmpdir(), 'tail-home-tree-'))
    fs.mkdirSync(path.join(home, 'notes'))
    fs.writeFileSync(path.join(home, 'notes', 'truth-au-q3.md'), '')
    const expected = path.join(home, 'notes', 'truth-au-q3.md')
    const modulePath = path.resolve(import.meta.dir, '../fileReferenceSearch.ts')
    const childScript = path.join(scratch, `home-check-${Math.random().toString(36).slice(2)}.ts`)
    fs.writeFileSync(
      childScript,
      [
        `import { searchFileReference } from ${JSON.stringify(modulePath)}`,
        `console.log(JSON.stringify(await searchFileReference(${JSON.stringify(tree)}, '~/notes/truth-au…')))`,
        '',
      ].join('\n'),
    )
    try {
      const proc = Bun.spawn({
        cmd: [process.execPath, childScript],
        env: { ...process.env, HOME: home },
        stdout: 'pipe',
        stderr: 'pipe',
      })
      const stdout = await new Response(proc.stdout).text()
      expect(await proc.exited).toBe(0)
      expect(JSON.parse(stdout)).toBe(expected)

      if (pythonTwinAvailable) {
        const python = await pythonResults(tree, ['~/notes/truth-au…'], { ...process.env, HOME: home })
        expect(python['~/notes/truth-au…'] ?? null).toBe(expected)
      }
    } finally {
      fs.rmSync(home, { recursive: true, force: true })
      fs.rmSync(tree, { recursive: true, force: true })
    }
  })
})
