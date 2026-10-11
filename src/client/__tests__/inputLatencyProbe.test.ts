import { describe, expect, test } from 'bun:test'
import { createInputLatencyProbe } from '../lib/inputLatencyProbe'

describe('input latency probe', () => {
  test('measures from the first key of a burst to output arrival and write', () => {
    let clock = 0
    const probe = createInputLatencyProbe(() => clock)
    for (let i = 0; i < 5; i += 1) {
      clock += 1000
      const start = clock
      probe.noteInput()
      clock += 10
      probe.noteInput()
      clock += 40 + i
      const sample = probe.noteOutput()
      expect(sample).toBe(start)
      clock += 5
      probe.noteWritten(sample)
      clock += 16
      probe.notePainted(sample)
    }
    expect(probe.takeSummary()).toEqual({
      count: 5, arriveP50: 52, arriveP90: 54, arriveMax: 54, writeP50: 57, writeP90: 59, writeMax: 59,
      paintP50: 73, paintP90: 75, paintMax: 75,
    })
    expect(probe.takeSummary()).toBeNull()
  })

  test('reports at most once per interval', () => {
    let clock = 0
    const probe = createInputLatencyProbe(() => clock)
    const sample = () => {
      probe.noteInput()
      clock += 20
      probe.noteWritten(probe.noteOutput())
    }
    for (let i = 0; i < 5; i += 1) sample()
    expect(probe.takeSummaryIfDue(30_000)).toBeNull()
    clock = 30_000
    expect(probe.takeSummaryIfDue(30_000)?.count).toBe(5)
    for (let i = 0; i < 5; i += 1) sample()
    expect(probe.takeSummaryIfDue(30_000)).toBeNull()
    for (let i = 0; i < 15; i += 1) sample()
    expect(probe.takeSummaryIfDue(30_000)?.count).toBe(20)
  })

  test('ignores output without a pending key and stale keys', () => {
    let clock = 0
    const probe = createInputLatencyProbe(() => clock)
    expect(probe.noteOutput()).toBeNull()
    probe.noteInput()
    clock += 6000
    expect(probe.noteOutput()).toBeNull()
    expect(probe.takeSummary(1)).toBeNull()
  })
})
