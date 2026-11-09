import { describe, expect, test } from 'bun:test'
import { newlyFinished, paneIsDone, playPaneAnimation } from '../lib/completionHighlight'

describe('newlyFinished', () => {
  test('returns ids finished now that were not finished before', () => {
    expect(newlyFinished(new Set(['a']), new Set(['a', 'b', 'c'])).sort()).toEqual(['b', 'c'])
  })

  test('returns nothing when no new ids appear', () => {
    expect(newlyFinished(new Set(['a', 'b']), new Set(['a']))).toEqual([])
  })

  test('empty previous set makes every current id new', () => {
    expect(newlyFinished(new Set(), new Set(['x']))).toEqual(['x'])
  })
})

describe('paneIsDone', () => {
  test('an unread active session is done', () => {
    expect(paneIsDone('a', new Set(['a']))).toBe(true)
  })

  test('a read active session is not done', () => {
    expect(paneIsDone('a', new Set(['b']))).toBe(false)
  })

  test('no active session is not done', () => {
    expect(paneIsDone(undefined, new Set(['a']))).toBe(false)
  })
})

interface FakeElement {
  classList: { add: (name: string) => void; remove: (name: string) => void; contains: (name: string) => boolean }
  offsetWidth: number
  log: string[]
}

function fakeElement(): FakeElement {
  const classes = new Set<string>()
  const log: string[] = []
  return {
    log,
    offsetWidth: 100,
    classList: {
      add: (name: string) => {
        classes.add(name)
        log.push(`add:${name}`)
      },
      remove: (name: string) => {
        classes.delete(name)
        log.push(`remove:${name}`)
      },
      contains: (name: string) => classes.has(name),
    },
  }
}

const wait = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms))

describe('playPaneAnimation', () => {
  test('adds the class, then removes it after ms', async () => {
    const element = fakeElement()
    playPaneAnimation(element, 'ab-pane-flash', 10)
    expect(element.classList.contains('ab-pane-flash')).toBe(true)
    await wait(30)
    expect(element.classList.contains('ab-pane-flash')).toBe(false)
  })

  test('restarts the class: removes it before adding it back', () => {
    const element = fakeElement()
    playPaneAnimation(element, 'ab-pane-flash', 1000)
    element.log.length = 0
    playPaneAnimation(element, 'ab-pane-flash', 1000)
    expect(element.log.indexOf('remove:ab-pane-flash')).toBeLessThan(element.log.indexOf('add:ab-pane-flash'))
  })

  test('the returned function cancels and removes the class immediately', async () => {
    const element = fakeElement()
    const cancel = playPaneAnimation(element, 'ab-pane-flash', 1000)
    cancel()
    expect(element.classList.contains('ab-pane-flash')).toBe(false)
    await wait(20)
    expect(element.classList.contains('ab-pane-flash')).toBe(false)
  })
})
