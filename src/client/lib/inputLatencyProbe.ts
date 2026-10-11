// Measures keystroke-to-echo latency in the browser: from a typed key being
// sent over the WebSocket to the next terminal output arriving (network +
// server + tmux + app) and to xterm finishing the write (adds client render).
// Samples are summarized periodically so lag reports can be traced to a hop.
export interface InputLatencySummary {
  count: number
  arriveP50: number
  arriveP90: number
  arriveMax: number
  writeP50: number
  writeP90: number
  writeMax: number
  /** Until the next animation frame after the write, i.e. roughly on screen. */
  paintP50: number
  paintP90: number
  paintMax: number
}

const MAX_PENDING_MS = 5000

function percentile(sorted: number[], fraction: number): number {
  if (sorted.length === 0) return 0
  return Math.round(sorted[Math.min(sorted.length - 1, Math.floor(sorted.length * fraction))])
}

export function createInputLatencyProbe(now: () => number = () => performance.now()) {
  let pendingSince: number | null = null
  let lastReportAt = now()
  let arrivedFor: number | null = null
  const arrive: number[] = []
  const write: number[] = []
  const paint: number[] = []

  return {
    /** A typed key was sent; only the first key of a burst starts a sample. */
    noteInput() {
      if (pendingSince === null || now() - pendingSince > MAX_PENDING_MS) pendingSince = now()
    },
    /** Terminal output for the attached session reached the browser. */
    noteOutput(): number | null {
      if (pendingSince === null) return null
      const started = pendingSince
      pendingSince = null
      const elapsed = now() - started
      if (elapsed > MAX_PENDING_MS) return null
      arrive.push(elapsed)
      arrivedFor = started
      return started
    },
    /** xterm finished writing output that answered the sample started at `started`. */
    noteWritten(started: number | null) {
      if (started === null || started !== arrivedFor) return
      arrivedFor = null
      write.push(now() - started)
    },
    /** The frame after that write was produced. */
    notePainted(started: number | null) {
      if (started === null) return
      paint.push(now() - started)
    },
    /**
     * Like takeSummary, but only once `intervalMs` has passed since the last
     * report or `burstSamples` keys have been measured (no timer needed).
     */
    takeSummaryIfDue(intervalMs: number, minSamples = 5, burstSamples = 20): InputLatencySummary | null {
      if (now() - lastReportAt < intervalMs && arrive.length < burstSamples) return null
      const summary = this.takeSummary(minSamples)
      if (summary) lastReportAt = now()
      return summary
    },
    /** Returns and clears the collected samples, or null when too few. */
    takeSummary(minSamples = 5): InputLatencySummary | null {
      if (arrive.length < minSamples) return null
      const a = [...arrive].sort((x, y) => x - y)
      const w = [...write].sort((x, y) => x - y)
      const p = [...paint].sort((x, y) => x - y)
      arrive.length = 0
      write.length = 0
      paint.length = 0
      return {
        count: a.length,
        arriveP50: percentile(a, 0.5),
        arriveP90: percentile(a, 0.9),
        arriveMax: percentile(a, 1),
        writeP50: percentile(w, 0.5),
        writeP90: percentile(w, 0.9),
        writeMax: percentile(w, 1),
        paintP50: percentile(p, 0.5),
        paintP90: percentile(p, 0.9),
        paintMax: percentile(p, 1),
      }
    },
  }
}
