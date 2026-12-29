// Spinners and pulses share one time origin, so their steps fall on the same frame.
import { describe, expect, test } from 'bun:test'
import { keepAnimationsInStep } from '../lib/animationBeat'

function start(animationName: string, animations: Array<{ animationName?: string; startTime: number }>) {
  let listener!: (event: unknown) => void
  keepAnimationsInStep({
    addEventListener: (_type: string, added: typeof listener) => {
      listener = added
    },
  } as unknown as Document)
  listener({ animationName, target: { getAnimations: () => animations } })
  return animations.map((animation) => animation.startTime)
}

describe('keepAnimationsInStep', () => {
  test('moves a spinner to the shared origin, but nothing else on the element', () => {
    expect(start('spin', [{ animationName: 'spin', startTime: 731 }, { startTime: 90 }])).toEqual([0, 90])
  })

  test('leaves one-off animations alone', () => {
    expect(start('ab-pane-flash', [{ animationName: 'ab-pane-flash', startTime: 731 }])).toEqual([731])
  })
})
