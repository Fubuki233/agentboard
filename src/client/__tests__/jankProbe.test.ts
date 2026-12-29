// The jank probe names parts of the page by test id and tag and counts them.
import { afterAll, beforeAll, describe, expect, test } from 'bun:test'
import { partName, tally } from '../lib/jankProbe'

const globalAny = globalThis as typeof globalThis & { Element?: typeof Element }
const originalElement = globalAny.Element

class FakeElement {
  constructor(public tagName: string, private testId?: string, public parentElement: FakeElement | null = null) {}
  getAttribute() {
    return this.testId ?? null
  }
  closest(): FakeElement | null {
    return this.testId ? this : this.parentElement?.closest() ?? null
  }
}

beforeAll(() => {
  globalAny.Element = FakeElement as unknown as typeof Element
})
afterAll(() => {
  globalAny.Element = originalElement
})

describe('partName', () => {
  const tab = new FakeElement('DIV', 'file-tab')
  const name = (node: unknown) => partName(node as Node | null)

  test('names a part by its nearest test id, without its text', () => {
    expect(name(tab)).toBe('file-tab')
    expect(name(new FakeElement('SPAN', undefined, tab))).toBe('file-tab span')
    expect(name({ data: 'secret.txt', parentElement: tab })).toBe('file-tab')
  })

  test('leaves out which chat, port or session it is', () => {
    expect(name(new FakeElement('SPAN', 'sidebar-chat-status-413ac829-f528-4ba4-9eb2-2e843426a4b2'))).toBe('sidebar-chat-status')
    expect(name(new FakeElement('DIV', 'port-row-8080'))).toBe('port-row')
    expect(name(new FakeElement('DIV', 'bottom-tab-agentboard:@241'))).not.toContain('241')
  })

  test('falls back to the tag, or to the document', () => {
    expect(name(new FakeElement('SVG'))).toBe('svg')
    expect(name(null)).toBe('document')
  })
})

test('tally keeps the most frequent names', () => {
  expect(tally(['a', 'b', 'a', 'c', 'b', 'a'], 2)).toEqual(['3 a', '2 b'])
})
