import { describe, expect, test } from 'bun:test'
import { collectLinkRows, type LinkRow } from '../lib/terminalLinkRows'
import { detectUrls } from '../lib/urlDetection'

function rowsOf(rows: LinkRow[]) {
  return (index: number) => rows[index]
}

describe('joining TUI-broken rows for URL detection', () => {
  test('a URL that fills the row and continues on an indented row is one URL', () => {
    const rows: LinkRow[] = [
      { text: '  open https://example.com/aaaa', isWrapped: false, reachesEdge: true },
      { text: '     /continued/page.html', isWrapped: false, reachesEdge: false },
    ]
    const joined = collectLinkRows(rowsOf(rows), 0)
    expect(joined).not.toBeNull()
    expect(joined!.segments.map((segment) => segment.index)).toEqual([0, 1])

    const urls = detectUrls(joined!.text)
    expect(urls.map((url) => url.text)).toEqual(['https://example.com/aaaa/continued/page.html'])
    expect(joined!.text.slice(urls[0]!.start, urls[0]!.end)).toBe(urls[0]!.text)
  })

  test('the same joined URL is found when the link is requested from the continuation row', () => {
    const rows: LinkRow[] = [
      { text: '  open https://example.com/aaaa', isWrapped: false, reachesEdge: true },
      { text: '     /continued/page.html', isWrapped: false, reachesEdge: false },
    ]
    const joined = collectLinkRows(rowsOf(rows), 1)
    expect(detectUrls(joined!.text).map((url) => url.text)).toEqual([
      'https://example.com/aaaa/continued/page.html',
    ])
  })

  test('a row that ends with an ellipsis is not joined, so a cut-off URL stays unlinked', () => {
    const rows: LinkRow[] = [
      { text: '  open https://example.com/aaaa…', isWrapped: false, reachesEdge: true },
      { text: '     /continued/page.html', isWrapped: false, reachesEdge: false },
    ]
    const joined = collectLinkRows(rowsOf(rows), 0)
    expect(joined!.segments.map((segment) => segment.index)).toEqual([0])
    expect(detectUrls(joined!.text)).toEqual([])
  })

  test('soft-wrapped rows join without trimming or offsets', () => {
    const rows: LinkRow[] = [
      { text: 'curl https://example.com/aaaa', isWrapped: false, reachesEdge: true },
      { text: '/bbbb/cccc', isWrapped: true, reachesEdge: false },
    ]
    const joined = collectLinkRows(rowsOf(rows), 0)
    expect(joined!.text).toBe('curl https://example.com/aaaa/bbbb/cccc')
    expect(joined!.segments[1]).toMatchObject({ index: 1, offset: 0 })
    expect(detectUrls(joined!.text).map((url) => url.text)).toEqual([
      'https://example.com/aaaa/bbbb/cccc',
    ])
  })

  test('a soft-wrapped row keeps its own trailing content instead of trimming it', () => {
    const rows: LinkRow[] = [
      { text: 'https://example.com/aaaa   ', isWrapped: false, reachesEdge: true },
      { text: 'tail', isWrapped: true, reachesEdge: false },
    ]
    const joined = collectLinkRows(rowsOf(rows), 0)
    expect(joined!.text).toBe('https://example.com/aaaa   tail')
  })

  test('a row that does not reach the right edge is not joined', () => {
    const rows: LinkRow[] = [
      { text: '  open https://example.com/aaaa', isWrapped: false, reachesEdge: false },
      { text: '     /continued/page.html', isWrapped: false, reachesEdge: false },
    ]
    const joined = collectLinkRows(rowsOf(rows), 0)
    expect(joined!.segments.map((segment) => segment.index)).toEqual([0])
    expect(detectUrls(joined!.text).map((url) => url.text)).toEqual(['https://example.com/aaaa'])
  })

  test('a row with no URL-like token is not joined even at the edge', () => {
    const rows: LinkRow[] = [
      { text: 'plain prose that fills the width', isWrapped: false, reachesEdge: true },
      { text: '     /continued/page.html', isWrapped: false, reachesEdge: false },
    ]
    const joined = collectLinkRows(rowsOf(rows), 0)
    expect(joined!.segments.map((segment) => segment.index)).toEqual([0])
  })

  test('returns null for a row index that does not exist', () => {
    expect(collectLinkRows(rowsOf([]), 0)).toBeNull()
  })
})
