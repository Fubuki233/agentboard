// Contract v1 unit 1: progressRingSummary (the collapsed progress ring's numbers).
import { describe, expect, test } from 'bun:test'
import { progressRingSummary, type ChatProgressJob } from '../chatProgress'

const NOW = 1_800_000_000

function job(over: Partial<ChatProgressJob> & { key: string }): ChatProgressJob {
  return {
    name: over.key,
    unit: '',
    state: 'running',
    done: 0,
    total: 100,
    percent: 50,
    rate: null,
    etaSeconds: null,
    message: '',
    label: '',
    current: '',
    details: [],
    startedAt: NOW - 100,
    progressAt: NOW - 1,
    heartbeatAt: NOW - 1,
    finishedAt: null,
    ...over,
  }
}
const done = (key: string): ChatProgressJob =>
  job({ key, state: 'done', percent: 100, finishedAt: NOW - 5 })
const failed = (key: string): ChatProgressJob =>
  job({ key, state: 'failed', finishedAt: NOW - 5 })
const cancelled = (key: string): ChatProgressJob =>
  job({ key, state: 'cancelled', finishedAt: NOW - 5 })
// Finished long ago: not a bar job any more.
const old = (key: string): ChatProgressJob =>
  job({ key, state: 'done', percent: 100, finishedAt: NOW - 3 * 3600, heartbeatAt: NOW - 3 * 3600 })

describe('progressRingSummary', () => {
  test('returns null for no jobs and for jobs the bar would not show', () => {
    expect(progressRingSummary([], NOW)).toBeNull()
    expect(progressRingSummary([old('a'), old('b')], NOW)).toBeNull()
  })

  test('percent is the mean of live percents, count counts only bar jobs; null when every live percent is null', () => {
    const summary = progressRingSummary(
      [
        job({ key: 'a', percent: 20 }),
        job({ key: 'b', percent: 60 }),
        job({ key: 'c', percent: null, total: null }),
        old('gone'),
      ],
      NOW
    )
    expect(summary?.percent).toBe(40)
    expect(summary?.count).toBe(3)

    const unknown = progressRingSummary(
      [job({ key: 'a', percent: null, total: null }), job({ key: 'b', percent: null, total: null })],
      NOW
    )
    expect(unknown?.percent).toBeNull()
    expect(unknown?.count).toBe(2)
  })

  test('percent is 100 when nothing is live', () => {
    const summary = progressRingSummary([done('a'), done('b')], NOW)
    expect(summary?.percent).toBe(100)
    expect(summary?.count).toBe(2)
  })

  test('tone is the most severe: danger > warning > normal > success', () => {
    expect(progressRingSummary([done('a'), job({ key: 'b' }), cancelled('c'), failed('d')], NOW)?.tone).toBe('danger')
    expect(progressRingSummary([done('a'), job({ key: 'b' }), cancelled('c')], NOW)?.tone).toBe('warning')
    expect(progressRingSummary([done('a'), job({ key: 'b' })], NOW)?.tone).toBe('normal')
    expect(progressRingSummary([done('a'), done('b')], NOW)?.tone).toBe('success')
  })
})
