import { describe, expect, test } from 'bun:test'
import { cursorViewportRow, voiceButtonPosition } from '../components/VoiceFloatingButton'

const screen = { top: 110, left: 20, right: 520, height: 240 }
const parent = { top: 10, left: 20 }

describe('voiceButtonPosition (B7)', () => {
  test('centres on the cursor row and sits flush right', () => {
    // cell 20px, row 3: 100 + 60 + (20 - 22) / 2 = 159
    expect(voiceButtonPosition({ screen, parent, rows: 12, cursorRow: 3 })).toEqual({ top: 159, left: 500 - 22 - 2 })
  })
  test('clamps the row to the screen', () => {
    const first = voiceButtonPosition({ screen, parent, rows: 12, cursorRow: -4 })
    const last = voiceButtonPosition({ screen, parent, rows: 12, cursorRow: 99 })
    expect(first.top).toBe(100 + -1)
    expect(last.top).toBe(100 + 11 * 20 - 1)
  })
  test('custom size changes centring', () => {
    expect(voiceButtonPosition({ screen, parent, rows: 12, cursorRow: 0, size: 20 }).top).toBe(100)
  })
})

describe('cursorViewportRow', () => {
  test('baseY + cursorY - viewportY', () => {
    const t = { rows: 24, buffer: { active: { baseY: 100, cursorY: 5, viewportY: 98 } } } as never
    expect(cursorViewportRow(t)).toBe(7)
  })
})
