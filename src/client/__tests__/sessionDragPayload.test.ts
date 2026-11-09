import { afterAll, beforeAll, describe, expect, mock, test } from 'bun:test'
import { SESSION_DRAG_TYPE, readSessionDragFromEvent, startSessionDrag } from '../lib/sessionDrag'

const globalAny = globalThis as Record<string, unknown>
const originalDocument = globalAny.document
const originalWindow = globalAny.window

beforeAll(() => {
  globalAny.document = {
    body: { appendChild: () => {} },
    createElement: () => ({ className: '', textContent: '', remove: () => {} }),
  }
  globalAny.window = { setTimeout: (callback: () => void) => setTimeout(callback, 0) }
})

afterAll(() => {
  globalAny.document = originalDocument
  globalAny.window = originalWindow
})

function fakeDataTransfer(stored: Record<string, string> = {}) {
  return {
    types: [] as string[],
    effectAllowed: 'none',
    setData: mock((type: string, value: string) => {
      stored[type] = value
    }),
    getData: (type: string) => stored[type] ?? '',
    setDragImage: mock((_element: unknown, _x: number, _y: number) => {}),
  }
}

describe('startSessionDrag', () => {
  test('writes the session id under the session drag type', () => {
    const dataTransfer = fakeDataTransfer()
    startSessionDrag({ dataTransfer } as never, 's1', 'alpha')
    expect(dataTransfer.setData).toHaveBeenCalledWith(SESSION_DRAG_TYPE, 's1')
  })

  test('allows a move effect', () => {
    const dataTransfer = fakeDataTransfer()
    startSessionDrag({ dataTransfer } as never, 's1', 'alpha')
    expect(dataTransfer.effectAllowed).toBe('move')
  })

  test('replaces the drag image with a chip', () => {
    const dataTransfer = fakeDataTransfer()
    startSessionDrag({ dataTransfer } as never, 's1', 'alpha')
    expect(dataTransfer.setDragImage).toHaveBeenCalledTimes(1)
    expect(dataTransfer.setDragImage.mock.calls[0]?.[1]).toBe(14)
    expect(dataTransfer.setDragImage.mock.calls[0]?.[2]).toBe(14)
  })
})

describe('readSessionDragFromEvent', () => {
  test('returns the session id from the drag payload', () => {
    const stored = { [SESSION_DRAG_TYPE]: 's1' }
    expect(readSessionDragFromEvent({ dataTransfer: fakeDataTransfer(stored) as never })).toBe('s1')
  })

  test('returns null for an empty payload', () => {
    expect(readSessionDragFromEvent({ dataTransfer: fakeDataTransfer() as never })).toBeNull()
  })

  test('returns null when there is no dataTransfer', () => {
    expect(readSessionDragFromEvent({})).toBeNull()
  })

  test('returns null when dataTransfer is explicitly null', () => {
    expect(readSessionDragFromEvent({ dataTransfer: null })).toBeNull()
  })
})
