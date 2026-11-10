import { describe, expect, test } from 'bun:test'
import { detectUrls } from '../lib/urlDetection'

function texts(line: string): string[] {
  return detectUrls(line).map((url) => url.text)
}

describe('detectUrls', () => {
  test('finds http and https URLs with offsets into the original line', () => {
    const line = 'see http://a.com/x and https://b.org/y?z=1 now'
    const urls = detectUrls(line)
    expect(urls.map((url) => url.text)).toEqual(['http://a.com/x', 'https://b.org/y?z=1'])
    for (const url of urls) {
      expect(line.slice(url.start, url.end)).toBe(url.text)
    }
  })

  test('finds localhost:port and IPv4:port addresses', () => {
    expect(texts('open localhost:3000 now')).toEqual(['localhost:3000'])
    expect(texts('dev server 192.168.100.121:8080/api/v1 ready')).toEqual(['192.168.100.121:8080/api/v1'])
  })

  test('returns every URL on a line', () => {
    expect(texts('https://a.com and https://b.com and localhost:5173')).toEqual([
      'https://a.com',
      'https://b.com',
      'localhost:5173',
    ])
  })

  test.each([
    ['whitespace', 'https://a.com/x next'],
    ['double quote', '"https://a.com/x"'],
    ['single quote', "'https://a.com/x'"],
    ['angle brackets', '<https://a.com/x>'],
  ])('stops at %s', (_label, line) => {
    expect(texts(line)).toEqual(['https://a.com/x'])
  })

  test.each([
    ['ideographic full stop', 'https://a.com/x.msi。', 'https://a.com/x.msi'],
    ['full-width comma', 'https://a.com/x，rest', 'https://a.com/x'],
    ['full-width parenthesis', '（https://a.com/x）', 'https://a.com/x'],
    ['CJK corner brackets', '「https://a.com/x」', 'https://a.com/x'],
    ['full-width exclamation', 'https://a.com/x！', 'https://a.com/x'],
  ])('stops at %s', (_label, line, expected) => {
    expect(texts(line)).toEqual([expected])
  })

  test.each(['.', ',', ';', ':', '!', '?', '.!?', '...'])('trims trailing %s', (punctuation) => {
    expect(texts(`https://a.com/x${punctuation} done`)).toEqual(['https://a.com/x'])
  })

  test('trims an unbalanced closing parenthesis, bracket or brace', () => {
    expect(texts('(see https://a.com/x)')).toEqual(['https://a.com/x'])
    expect(texts('[https://a.com/x]')).toEqual(['https://a.com/x'])
    expect(texts('{https://a.com/x}')).toEqual(['https://a.com/x'])
  })

  test('keeps balanced parentheses inside the URL', () => {
    expect(texts('https://en.wikipedia.org/wiki/A_(b)')).toEqual(['https://en.wikipedia.org/wiki/A_(b)'])
    expect(texts('(https://en.wikipedia.org/wiki/A_(b))')).toEqual(['https://en.wikipedia.org/wiki/A_(b)'])
  })

  test('skips a URL immediately followed by an ellipsis', () => {
    expect(texts('loading https://example.com/aaaa…')).toEqual([])
    expect(texts('https://example.com/aaaa… and https://ok.com/b')).toEqual(['https://ok.com/b'])
  })

  test('returns nothing for prose without a URL', () => {
    expect(detectUrls('Loading… done, no link here')).toEqual([])
    expect(detectUrls('')).toEqual([])
  })
})
