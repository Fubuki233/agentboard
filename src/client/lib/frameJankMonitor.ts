// Reports main-thread jank from the browser: long animation frames (Chrome's
// LoAF API, with the scripts that ran in them) or, where unsupported, long
// tasks. Summaries go to the server log as client_frame_jank so "rendering
// is laggy" reports can be traced to the code holding the main thread.
import { clientLog } from '../utils/clientLog'
import { probeJank } from './jankProbe'

export interface JankEntry {
  duration: number
  blockingDuration?: number
  startTime?: number
  renderStart?: number
  styleAndLayoutStart?: number
  paintTime?: number
  presentationTime?: number
  scripts?: Array<{ invoker?: string; sourceURL?: string; sourceFunctionName?: string; duration?: number }>
}

export interface JankSummary {
  count: number
  totalMs: number
  maxMs: number
  p50Ms: number
  /** Median time a frame waited to be drawn with no script running: high means the
      browser's compositor or GPU is the bottleneck, not our code. */
  p50WaitMs: number
  /** Median time to style, lay out and paint a frame on the main thread. */
  p50LayoutMs?: number
  /** Median time from there until it was on screen: the compositor and the GPU. */
  p50PresentMs?: number
  topScripts: Array<{ script: string; ms: number }>
}

function median(values: number[]): number {
  return [...values].sort((a, b) => a - b)[Math.floor(values.length / 2)] ?? 0
}

function waitBeforeRender({ startTime, renderStart, scripts }: JankEntry): number {
  // renderStart is 0 when the frame ended without drawing, absent for long tasks.
  if (startTime === undefined || !renderStart) return 0
  const scripted = (scripts ?? []).reduce((sum, script) => sum + (script.duration ?? 0), 0)
  return Math.max(0, renderStart - startTime - scripted)
}

/** Median of the frames that have the reading, or undefined when the browser gives none. */
function medianOf(entries: JankEntry[], read: (entry: JankEntry) => number | undefined): number | undefined {
  const values = entries.map(read).filter((value) => value !== undefined)
  return values.length > 0 ? Math.round(median(values)) : undefined
}

const layoutTime = ({ styleAndLayoutStart, paintTime }: JankEntry) =>
  styleAndLayoutStart && paintTime ? paintTime - styleAndLayoutStart : undefined
const presentTime = ({ paintTime, presentationTime }: JankEntry) =>
  paintTime && presentationTime ? presentationTime - paintTime : undefined

export function summarizeJank(entries: JankEntry[], topN = 5): JankSummary | null {
  if (entries.length === 0) return null
  const durations = entries.map((entry) => entry.duration)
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
    maxMs: Math.round(Math.max(...durations)),
    p50Ms: Math.round(median(durations)),
    p50WaitMs: Math.round(median(entries.map(waitBeforeRender))),
    p50LayoutMs: medianOf(entries, layoutTime),
    p50PresentMs: medianOf(entries, presentTime),
    topScripts: [...byScript.entries()]
      .sort((a, b) => b[1] - a[1])
      .slice(0, topN)
      .map(([script, ms]) => ({ script, ms: Math.round(ms) })),
  }
}

/** What was on screen, so a slow stretch can be matched to a dialog or a large window. */
function describeView() {
  return {
    width: window.innerWidth,
    height: window.innerHeight,
    dpr: window.devicePixelRatio,
    dialogs: Array.from(document.querySelectorAll('[role="dialog"]'), (el) => el.getAttribute('data-testid') ?? 'dialog'),
  }
}

const REPORT_INTERVAL_MS = 30_000
const REPORT_BURST = 20
/** A burst that fills up this fast means every frame is slow, not a few of them. */
const SUSTAINED_MS = 6_000
const PROBE_INTERVAL_MS = 60_000

export function installFrameJankMonitor(): void {
  if (typeof PerformanceObserver === 'undefined') return
  const supported = PerformanceObserver.supportedEntryTypes ?? []
  const type = supported.includes('long-animation-frame')
    ? 'long-animation-frame'
    : supported.includes('longtask') ? 'longtask' : null
  if (!type) return

  let pending: JankEntry[] = []
  let lastReportAt = performance.now()
  let lastProbeAt = -PROBE_INTERVAL_MS
  const report = () => {
    const summary = summarizeJank(pending)
    const now = performance.now()
    const sustained = pending.length >= REPORT_BURST && now - (pending[0]?.startTime ?? 0) < SUSTAINED_MS
    pending = []
    lastReportAt = now
    if (summary) clientLog('frame_jank', { type, visible: document.visibilityState === 'visible', ...summary, view: describeView() }, 'info')
    if (sustained && now - lastProbeAt >= PROBE_INTERVAL_MS) {
      lastProbeAt = now
      void probeJank().then((probe) => clientLog('frame_jank_probe', { ...probe }, 'info')).catch(() => {})
    }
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
