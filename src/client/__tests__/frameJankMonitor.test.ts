import { describe, expect, test } from 'bun:test'
import { summarizeJank } from '../lib/frameJankMonitor'

describe('summarizeJank', () => {
  test('aggregates frame durations and attributes time to scripts', () => {
    expect(summarizeJank([
      { duration: 60, scripts: [{ invoker: 'FrameRequestCallback', sourceURL: 'https://x/assets/index-abc.js', sourceFunctionName: 'render', duration: 40 }] },
      { duration: 200, scripts: [{ invoker: 'WebSocket.onmessage', sourceURL: 'https://x/assets/index-abc.js', duration: 150 }] },
      { duration: 80, scripts: [{ invoker: 'FrameRequestCallback', sourceURL: 'https://x/assets/index-abc.js', sourceFunctionName: 'render', duration: 30 }] },
    ])).toEqual({
      count: 3,
      totalMs: 340,
      maxMs: 200,
      p50Ms: 80,
      p50WaitMs: 0,
      topScripts: [
        { script: 'WebSocket.onmessage index-abc.js', ms: 150 },
        { script: 'FrameRequestCallback render index-abc.js', ms: 70 },
      ],
    })
  })

  test('reports how long frames waited to be drawn with no script running', () => {
    const summary = summarizeJank([
      { duration: 400, startTime: 1000, renderStart: 1398, scripts: [] },
      { duration: 410, startTime: 2000, renderStart: 2405, scripts: [{ invoker: 'TimerHandler:setTimeout', duration: 15 }] },
      { duration: 90, startTime: 3000, renderStart: 0, scripts: [{ invoker: 'TimerHandler:setTimeout', duration: 90 }] },
    ])
    expect(summary?.p50WaitMs).toBe(390)
  })

  test('returns null without entries', () => {
    expect(summarizeJank([])).toBeNull()
  })
})
