// statusInference.ts - Shared status inference logic
// Used by both SessionManager and sessionRefreshWorker

import type { SessionStatus } from '../shared/types'
import { paneOutput } from './terminal/paneOutput'
import {
  stripAnsi,
  TMUX_DECORATIVE_LINE_PATTERN,
  TMUX_METADATA_STATUS_PATTERNS,
  TMUX_TIMER_PATTERN,
  TMUX_UI_GLYPH_PATTERN,
} from './terminal/tmuxText'

// Permission prompt patterns for Claude Code and Codex CLI
export const PERMISSION_PATTERNS: RegExp[] = [
  // Claude Code: numbered selection menu with navigation hint (AskUserQuestion)
  /❯\s*\d+\.\s+\S+[\s\S]*?Esc to cancel/,
  // Claude Code: numbered options like "❯ 1. Yes" or "1. Yes"
  // Requires start of line to avoid matching "1. Allow" in mid-sentence text
  /(?:^|\n)\s*[❯>]?\s*1\.\s*(Yes|Allow)(?!\s+\w+\s+\w+\s+\w+\s+\w+)/im,
  // Claude Code: "Do you want to proceed?" or similar
  /do you want to (proceed|continue|allow|run)\?/i,
  // Claude Code: "Yes, and don't ask again" style options
  /yes,?\s*(and\s+)?(don't|do not|never)\s+ask\s+again/i,
  // Claude Code: permission prompt with session option
  /yes,?\s*(for|during)\s+this\s+session/i,
  // Codex CLI: approve/reject inline prompts
  /\[(approve|accept)\].*\[(reject|deny)\]/i,
  // Codex CLI: "approve this" prompts
  /approve\s+this\s+(command|change|action)/i,
  // Generic: "allow" / "deny" choice pattern
  /\[allow\].*\[deny\]/i,
  // Generic: "y/n" or "[Y/n]" prompts at end of question
  /\?\s*\[?[yY](es)?\/[nN](o)?\]?\s*$/m,
]

// Detects if terminal content shows a permission prompt
export function detectsPermissionPrompt(content: string): boolean {
  const cleaned = stripAnsi(content)
  // Focus on the last ~10 lines where active prompts appear at the bottom
  // Narrow window avoids false positives from permission text quoted in earlier output
  // First strip trailing blank lines (terminal buffer often has many)
  const lines = cleaned.split('\n')
  while (lines.length > 0 && lines[lines.length - 1]?.trim() === '') {
    lines.pop()
  }
  const recentContent = lines.slice(-10).join('\n')
  return PERMISSION_PATTERNS.some((pattern) => pattern.test(recentContent))
}

// Normalize content for comparison - strips noise from terminal output
export function normalizeContent(content: string): string {
  const lines = paneOutput(content).split('\n')
  return lines
    .slice(-20)
    .map((line) => line.trim())
    .filter(Boolean)
    .filter((line) => !TMUX_DECORATIVE_LINE_PATTERN.test(line))
    .filter(
      (line) =>
        !TMUX_METADATA_STATUS_PATTERNS.some((pattern) => pattern.test(line))
    )
    .map((line) => line.replace(TMUX_TIMER_PATTERN, '').trim())
    .map((line) => line.replace(TMUX_UI_GLYPH_PATTERN, ' ').trim())
    .filter(Boolean)
    .join(' ')
    .replace(/\s+/g, ' ')
    .trim()
}

export function tokenizeNormalized(content: string): string[] {
  return content
    .split(/\s+/)
    .map((token) => token.trim())
    .filter(Boolean)
}

export interface TokenOverlapStats {
  overlap: number
  leftSize: number
  rightSize: number
  ratioMin: number
  ratioMax: number
}

export function getTokenOverlapStats(left: string, right: string): TokenOverlapStats {
  const leftTokens = tokenizeNormalized(left)
  const rightTokens = tokenizeNormalized(right)
  const leftSet = new Set(leftTokens)
  const rightSet = new Set(rightTokens)
  let overlap = 0
  for (const token of leftSet) {
    if (rightSet.has(token)) {
      overlap += 1
    }
  }
  const leftSize = leftSet.size
  const rightSize = rightSet.size
  const minSize = Math.min(leftSize, rightSize)
  const maxSize = Math.max(leftSize, rightSize)
  const ratioMin = minSize === 0 ? 1 : overlap / minSize
  const ratioMax = maxSize === 0 ? 1 : overlap / maxSize
  return { overlap, leftSize, rightSize, ratioMin, ratioMax }
}

export interface ResizeChangeResult extends TokenOverlapStats {
  changed: boolean
}

// A shrink truncates lines at the right edge before the agent redraws, leaving
// a prefix of the original word ("failed" -> "fa"); map it back to that word.
function restoreTruncatedTokens(oldNormalized: string, newNormalized: string): string {
  const oldTokens = tokenizeNormalized(oldNormalized)
  const oldSet = new Set(oldTokens)
  return tokenizeNormalized(newNormalized)
    .map((token) =>
      oldSet.has(token) ? token : (oldTokens.find((old) => old.startsWith(token)) ?? token)
    )
    .join(' ')
}

export function isMeaningfulResizeChange(
  oldNormalized: string,
  newNormalized: string
): ResizeChangeResult {
  if (oldNormalized === newNormalized) {
    return { changed: false, ...getTokenOverlapStats(oldNormalized, newNormalized) }
  }
  const stats = getTokenOverlapStats(
    oldNormalized,
    restoreTruncatedTokens(oldNormalized, newNormalized)
  )
  const maxSize = Math.max(stats.leftSize, stats.rightSize)
  if (maxSize < 8) {
    return { changed: true, ...stats }
  }
  const changed = stats.ratioMin < 0.9
  return { changed, ...stats }
}

// Shared types for session status inference
export interface PaneSnapshot {
  content: string
  width: number
  height: number
}

// After a resize the agent redraws over the next poll or two (SIGWINCH, then
// partial frames). Switching sessions resizes a window whenever another client
// with a different size viewed it last, so those redraws must not read as work.
export const RESIZE_SETTLE_MS = 5000

export interface PaneCacheState {
  content: string
  width: number
  height: number
  lastChanged: number
  hasEverChanged: boolean
  // Pre-resize content that redraw frames are fuzzily compared against until `until`
  resizeSettle?: { baseline: string; until: number }
}

export interface InferSessionStatusArgs {
  prev: PaneCacheState | undefined
  next: PaneSnapshot
  now: number
  workingGracePeriodMs: number
}

export interface InferSessionStatusResult {
  status: SessionStatus
  lastChanged: number
  nextCache: PaneCacheState
}

export interface InferCachedSessionStatusArgs {
  prev: PaneCacheState | undefined
  now: number
  workingGracePeriodMs: number
}

/**
 * Shared, pure function for inferring session status from pane content.
 * Used by both SessionManager (main thread) and sessionRefreshWorker.
 */
export function inferSessionStatus(args: InferSessionStatusArgs): InferSessionStatusResult {
  const { prev, next, now, workingGracePeriodMs } = args
  const { content, width, height } = next

  // Determine if content has meaningfully changed
  let contentChanged = false
  let resizeSettle: PaneCacheState['resizeSettle']
  if (prev !== undefined) {
    const dimensionsChanged = prev.width !== width || prev.height !== height
    const activeSettle =
      prev.resizeSettle && now < prev.resizeSettle.until ? prev.resizeSettle : undefined
    if (dimensionsChanged || activeSettle) {
      // Compare redraw frames against the content from before the first resize,
      // so a blank mid-redraw capture cannot become the next poll's baseline
      const baseline = activeSettle?.baseline ?? prev.content
      contentChanged = isMeaningfulResizeChange(
        normalizeContent(baseline),
        normalizeContent(content)
      ).changed
      if (!contentChanged) {
        resizeSettle = dimensionsChanged
          ? { baseline, until: now + RESIZE_SETTLE_MS }
          : activeSettle
      }
    } else {
      contentChanged = paneOutput(prev.content) !== paneOutput(content)
    }
  }

  const hasEverChanged = contentChanged || prev?.hasEverChanged === true
  const lastChanged = contentChanged ? now : (prev?.lastChanged ?? now)

  // Build next cache state
  const nextCache: PaneCacheState = {
    content,
    width,
    height,
    lastChanged,
    hasEverChanged,
    ...(resizeSettle ? { resizeSettle } : {}),
  }

  const hasPermissionPrompt = detectsPermissionPrompt(paneOutput(content))

  // If no previous content, assume waiting (just started monitoring)
  if (prev === undefined && !hasPermissionPrompt) {
    return { status: 'waiting', lastChanged, nextCache }
  }

  // Working takes precedence over permission prompts
  if (contentChanged) {
    return { status: 'working', lastChanged, nextCache }
  }

  if (hasPermissionPrompt) {
    return { status: 'permission', lastChanged, nextCache }
  }

  // Grace period: stay "working" if content changed recently
  // This prevents status flicker during Claude's micro-pauses
  const timeSinceLastChange = now - lastChanged
  if (hasEverChanged && timeSinceLastChange < workingGracePeriodMs) {
    return { status: 'working', lastChanged, nextCache }
  }

  // Content unchanged and grace period expired
  return { status: 'waiting', lastChanged, nextCache }
}

export function inferCachedSessionStatus(
  args: InferCachedSessionStatusArgs
): InferSessionStatusResult | null {
  const { prev, now, workingGracePeriodMs } = args
  if (!prev) {
    return null
  }

  return inferSessionStatus({
    prev,
    next: {
      content: prev.content,
      width: prev.width,
      height: prev.height,
    },
    now,
    workingGracePeriodMs,
  })
}
