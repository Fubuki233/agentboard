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
      topScripts: [
        { script: 'WebSocket.onmessage index-abc.js', ms: 150 },
        { script: 'FrameRequestCallback render index-abc.js', ms: 70 },
      ],
    })
  })

  test('returns null without entries', () => {
    expect(summarizeJank([])).toBeNull()
  })
})
