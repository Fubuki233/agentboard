import { describe, expect, test } from 'bun:test'
import { CompletionEventBroker } from '../completionEventBroker'
import { inferSessionStatus, type PaneCacheState } from '../statusInference'
import { paneOutput } from '../terminal/paneOutput'

describe('terminal input status inference', () => {
  for (const prompt of ['❯', '›']) {
    test(`${prompt} typing, wrapping, deleting and pausing do not emit completion events`, () => {
      let prev: PaneCacheState | undefined
      const broker = new CompletionEventBroker()
      const drafts = ['', 'fix', 'fix the bug\n  and add tests', '', 'do you want to proceed?', 'do you want to proceed?']
      for (const [index, draft] of drafts.entries()) {
        const result = inferSessionStatus({
          prev,
          next: {
            content: `• Previous reply\n──────────\n${prompt} ${draft}\n──────────\n  ? for shortcuts\n`,
            width: index === 2 ? 60 : 80,
            height: 24,
          },
          now: index * 5000,
          workingGracePeriodMs: 4000,
        })
        expect(result.status).toBe('waiting')
        expect(result.lastChanged).toBe(0)
        broker.observeSession({
          id: 'test', name: 'test', tmuxWindow: 'agentboard:1',
          projectPath: '/tmp/test', status: result.status,
          lastActivity: new Date(result.lastChanged).toISOString(),
          createdAt: new Date(0).toISOString(), source: 'managed',
        }, 'alice')
        prev = result.nextCache
      }
      expect(broker.read('alice', 0).events).toEqual([])
    })
  }

  test('agent output still enters working and then waiting', () => {
    const initial = inferSessionStatus({
      next: { content: '• Old reply\n› draft', width: 80, height: 24 },
      prev: undefined, now: 0, workingGracePeriodMs: 4000,
    })
    const next = { content: '• New reply\n› draft', width: 80, height: 24 }
    const working = inferSessionStatus({ prev: initial.nextCache, next, now: 5000, workingGracePeriodMs: 4000 })
    expect(working.status).toBe('working')
    expect(inferSessionStatus({ prev: working.nextCache, next, now: 10000, workingGracePeriodMs: 4000 }).status).toBe('waiting')
  })

  test('preserves responses after historical prompts and permission menus', () => {
    for (const content of [
      '› Previous question\n\n• Response',
      '❯ Previous question\n  ⏺ Response',
      '› Previous question\nPlain response',
      '❯ 1. Yes\n  2. No\nEsc to cancel',
    ]) expect(paneOutput(content)).toBe(content)
  })

  test('ignores ANSI styled draft edits', () => {
    expect(paneOutput('Reply\n\x1b[1m›\x1b[0m draft\n  continuation')).toBe('Reply')
  })
})
