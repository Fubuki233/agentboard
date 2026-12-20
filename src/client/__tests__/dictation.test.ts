import { describe, expect, test } from 'bun:test'
import { createDictationTyper, encodePcm16 } from '../lib/dictation'

function typer() {
  const sent: string[] = []
  return { sent, t: createDictationTyper((d) => sent.push(d)) }
}
const BS = '\x7f'

describe('createDictationTyper (B5)', () => {
  test('growing partials send only the new suffix, unchanged sends nothing', () => {
    const { sent, t } = typer()
    t.partial('he')
    t.partial('hello')
    t.partial('hello')
    expect(sent).toEqual(['he', 'llo'])
  })

  test('revision erases only the changed tail, one backspace per code point (CJK)', () => {
    const { sent, t } = typer()
    t.partial('我想吃饭')
    t.partial('我想吃面条')
    expect(sent).toEqual(['我想吃饭', BS + '面条'])
    const b = typer()
    b.t.partial('abc')
    b.t.partial('abX')
    expect(b.sent).toEqual(['abc', BS + 'X'])
  })

  test('final settles the sentence; the next one starts fresh without erasing it', () => {
    const { sent, t } = typer()
    t.partial('你好')
    t.final('你好。')
    t.partial('再见')
    expect(sent).toEqual(['你好', '。', '再见'])
  })

  test('English sentences get a separating space, Chinese do not, and no Enter is ever sent', () => {
    const { sent, t } = typer()
    t.final('Hello.')
    t.partial('World')
    t.final('World.')
    t.final('你好')
    t.final('再见')
    expect(sent).toEqual(['Hello.', ' World', '.', '你好', '再见'])
    expect(sent.join('')).not.toMatch(/[\r\n]/)
  })
})

describe('encodePcm16 (B6)', () => {
  test('values little-endian with clamping', () => {
    const out = new DataView(encodePcm16(new Float32Array([1, -1, 0, 2, -3]), 16000))
    expect(out.byteLength).toBe(10)
    expect(out.getInt16(0, true)).toBe(32767)
    expect(out.getInt16(2, true)).toBe(-32768)
    expect(out.getInt16(4, true)).toBe(0)
    expect(out.getInt16(6, true)).toBe(32767)
    expect(out.getInt16(8, true)).toBe(-32768)
  })
  test('downsampling averages and shortens by the rate ratio', () => {
    const input = new Float32Array(480).fill(0.5)
    const out = new DataView(encodePcm16(input, 48000))
    expect(out.byteLength / 2).toBe(160)
    expect(out.getInt16(0, true)).toBe(16383)
    const avg = new DataView(encodePcm16(new Float32Array([1, 0, 1, 0, 1, 0]), 48000))
    expect(avg.getInt16(0, true)).toBe(Math.trunc(((1 + 0 + 1) / 3) * 32767))
  })
})
