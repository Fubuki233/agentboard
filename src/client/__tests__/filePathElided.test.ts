import { describe, expect, test } from 'bun:test'
import { detectFilePaths } from '../lib/filePathDetection'

describe('detectFilePaths with elided middles', () => {
  test('keeps a leading …/ segment inside the path', () => {
    const line = 'Update(…/client/hooks/useTerminal.ts)'
    const [match] = detectFilePaths(line)
    expect(match?.path).toBe('…/client/hooks/useTerminal.ts')
    expect(match?.display).toBe('…/client/hooks/useTerminal.ts')
  })

  test('keeps an inner …/ segment and the line/column location', () => {
    const line = 'Read(src/…/hooks/x.ts:12)'
    const [match] = detectFilePaths(line)
    expect(match?.path).toBe('src/…/hooks/x.ts')
    expect(match?.line).toBe(12)
    expect(match?.display).toBe('src/…/hooks/x.ts:12')
  })

  test('strips a trailing sentence period after an elided home path', () => {
    const [match] = detectFilePaths('see ~/…/x/y.md.')
    expect(match?.path).toBe('~/…/x/y.md')
  })

  test('plain prose with an ellipsis is not a path', () => {
    expect(detectFilePaths('Loading… done')).toEqual([])
    expect(detectFilePaths('wait… and see…')).toEqual([])
  })

  test('start and end index the original line, so slicing yields the display text', () => {
    const lines = [
      'Update(…/client/hooks/useTerminal.ts)',
      'Read(src/…/hooks/x.ts:12) and more',
      'see ~/…/x/y.md.',
      'two: …/a/b.ts and src/…/c/d.tsx end',
    ]
    for (const line of lines) {
      const matches = detectFilePaths(line)
      expect(matches.length).toBeGreaterThan(0)
      for (const match of matches) {
        expect(line.slice(match.start, match.end)).toBe(match.display)
      }
    }
  })

  test('finds several elided references on one line', () => {
    const matches = detectFilePaths('…/a/b.ts and src/…/c/d.tsx')
    expect(matches.map((match) => match.path)).toEqual(['…/a/b.ts', 'src/…/c/d.tsx'])
  })

  test('does not turn an elided URL into a file path', () => {
    expect(detectFilePaths('https://example.com/…/page.html')).toEqual([])
  })
})

describe('detectFilePaths with a name cut short at the end', () => {
  test('keeps the trailing … on an absolute path whose last name was cut', () => {
    const line = '• Ran python3 /a/b/reports/truth-au…'
    const [match] = detectFilePaths(line)
    expect(match?.path).toBe('/a/b/reports/truth-au…')
    expect(match?.display).toBe('/a/b/reports/truth-au…')
    expect(line.slice(match!.start, match!.end)).toBe('/a/b/reports/truth-au…')
  })

  test('keeps both ellipses when the directory is elided and the name is cut', () => {
    const line = 'Ran …/reports/truth-au…'
    const [match] = detectFilePaths(line)
    expect(match?.path).toBe('…/reports/truth-au…')
    expect(line.slice(match!.start, match!.end)).toBe('…/reports/truth-au…')
  })

  test('a bare word with no slash and a trailing … is just the file name', () => {
    const line = 'opened foo.ts… now'
    const [match] = detectFilePaths(line)
    expect(match?.path).toBe('foo.ts')
    expect(match?.display).toBe('foo.ts')
    expect(line.slice(match!.start, match!.end)).toBe('foo.ts')
  })

  test('prose ending in … is not a path', () => {
    expect(detectFilePaths('and so on…')).toEqual([])
    expect(detectFilePaths('Loading…')).toEqual([])
  })

  test('a location followed by … opens the whole file name at that line, without the ellipsis', () => {
    // After a line number the file name is complete; only the location may be
    // cut, so the link opens src/a.ts at line 12 instead of searching a stem.
    const line = 'see src/a.ts:12…'
    const [match] = detectFilePaths(line)
    expect(match?.path).toBe('src/a.ts')
    expect(match?.line).toBe(12)
    expect(line.slice(match!.start, match!.end)).toBe(match!.display)
  })
})
