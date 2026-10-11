// Reports main-thread jank from the browser: long animation frames (Chrome's
// LoAF API, with the scripts that ran in them) or, where unsupported, long
// tasks. Summaries go to the server log as client_frame_jank so "rendering
// is laggy" reports can be traced to the code holding the main thread.
import { clientLog } from '../utils/clientLog'

export interface JankEntry {
  duration: number
  blockingDuration?: number
  scripts?: Array<{ invoker?: string; sourceURL?: string; sourceFunctionName?: string; duration?: number }>
}

export interface JankSummary {
  count: number
  totalMs: number
  maxMs: number
  p50Ms: number
  topScripts: Array<{ script: string; ms: number }>
}

export function summarizeJank(entries: JankEntry[], topN = 5): JankSummary | null {
  if (entries.length === 0) return null
  const durations = entries.map((entry) => entry.duration).sort((a, b) => a - b)
  const byScript = new Map<string, number>()
  for (const entry of entries) {
    for (const script of entry.scripts ?? []) {
      const file = (script.sourceURL ?? '').split('/').at(-1) ?? ''
      const key = [script.invoker, script.sourceFunctionName, file].filter(Boolean).join(' ') || 'unknown'
      byScript.set(key, (byScript.get(key) ?? 0) + (script.duration ?? 0))
    }
  }
  return {
    count: entries.length,
    totalMs: Math.round(durations.reduce((sum, value) => sum + value, 0)),
    maxMs: Math.round(durations.at(-1) ?? 0),
    p50Ms: Math.round(durations[Math.floor(durations.length / 2)] ?? 0),
    topScripts: [...byScript.entries()]
      .sort((a, b) => b[1] - a[1])
      .slice(0, topN)
      .map(([script, ms]) => ({ script, ms: Math.round(ms) })),
  }
}

const REPORT_INTERVAL_MS = 30_000
const REPORT_BURST = 20

export function installFrameJankMonitor(): void {
  if (typeof PerformanceObserver === 'undefined') return
  const supported = PerformanceObserver.supportedEntryTypes ?? []
  const type = supported.includes('long-animation-frame')
    ? 'long-animation-frame'
    : supported.includes('longtask') ? 'longtask' : null
  if (!type) return

  let pending: JankEntry[] = []
  let lastReportAt = performance.now()
  const report = () => {
    const summary = summarizeJank(pending)
    pending = []
    lastReportAt = performance.now()
    if (summary) clientLog('frame_jank', { type, visible: document.visibilityState === 'visible', ...summary }, 'info')
  }

  try {
    new PerformanceObserver((list) => {
      if (document.visibilityState !== 'visible') return
      for (const entry of list.getEntries()) pending.push(entry as unknown as JankEntry)
      if (pending.length >= REPORT_BURST || performance.now() - lastReportAt >= REPORT_INTERVAL_MS) report()
    }).observe({ type, buffered: false })
  } catch {
    // Observer types can be listed yet unavailable in some embedded browsers.
  }
}
