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

// Agent footers report work left running after a turn. Claude Code shows
// "· 2 shells ·" and one row per live subagent ("◯ reviewer  Checking… 1m 2s");
// Codex shows "1 background terminal running"; Agy shows "● [HH:MM:SS] ... running"
// and "● Agent(...)".
const BACKGROUND_WORK_PATTERN =
  /(?:^|·)\s*\d+\s+(?:shells?|bash(?:es)?)\s*(?:·|$)|\b\d+\s+background\s+(?:terminals?|tasks?)\b/im
const SUBAGENT_ROW_PATTERN = /^\s*[◯○◉●]\s+(?!main\s*$)\S+\s+\S.*\d+[smh]\b/m
const AGY_BACKGROUND_WORK_PATTERN =
  /^\s*[●○◉◯]\s+(?:\[\d{2}:\d{2}:\d{2}\]\s+.*\brunning\b|Agent\()/m
const INPUT_BOX_RULE = /^\s*─{3,}\s*$/
const AGY_PROMPT_LINE = /^\s*>(?:\s|$)/
// Braille spinner characters (U+2801..U+28FF) used by Agy for active progress rows
const ACTIVE_SPINNER_LINE_PATTERN = /^\s*[\u2801-\u28ff]\s+\S/m

/** Footer lines: below the agent's input box, or the last few without one. */
function footerText(content: string): string {
  const lines = stripAnsi(content).split('\n').filter((line) => line.trim() !== '')
  // Agy renders an extra divider below its background-task rows (above the hint line),
  // so anchor to the divider right below the active `>` prompt when present.
  const searchStart = Math.max(0, lines.length - 12)
  for (let i = lines.length - 1; i >= searchStart; i -= 1) {
    if (
      AGY_PROMPT_LINE.test(lines[i] ?? '') &&
      i > 0 &&
      INPUT_BOX_RULE.test(lines[i - 1] ?? '')
    ) {
      const closingRule = lines.findIndex(
        (line, idx) => idx > i && idx <= i + 4 && INPUT_BOX_RULE.test(line)
      )
      if (closingRule !== -1) {
        return lines.slice(closingRule + 1).join('\n')
      }
    }
  }
  const rule = lines.findLastIndex((line) => INPUT_BOX_RULE.test(line))
  return (rule === -1 ? lines.slice(-4) : lines.slice(rule + 1)).join('\n')
}

/** True when the agent's footer reports background commands or subagents. */
export function detectsBackgroundWork(content: string): boolean {
  const footer = footerText(content)
  return (
    BACKGROUND_WORK_PATTERN.test(footer) ||
    SUBAGENT_ROW_PATTERN.test(footer) ||
    AGY_BACKGROUND_WORK_PATTERN.test(footer)
  )
}

/** True when the pane shows an active in-progress agent spinner (e.g. Agy). */
export function detectsActiveAgentWork(content: string): boolean {
  const lines = stripAnsi(content)
    .split('\n')
    .filter((line) => line.trim() !== '' && !INPUT_BOX_RULE.test(line))
    .slice(-10)
    .join('\n')
  return ACTIVE_SPINNER_LINE_PATTERN.test(lines)
}

// Claude Code's choice dialogs (permissions, AskUserQuestion) end with a key hint.
// Option descriptions push a menu's first option well above the last ten lines.
const MENU_HINT_PATTERN = /\b(?:esc to cancel|enter to select)\b|↑\/↓ to navigate/i
const MENU_HINT_LINES = 6

/**
 * True when an open choice dialog sits at the bottom of the screen. Nothing else
 * draws while it is open, so it outranks changes such as ticking subagent timers.
 * A hint line followed by the input box is quoted transcript text instead.
 */
export function detectsBlockingMenu(content: string): boolean {
  const lines = stripAnsi(content)
    .split('\n')
    .filter((line) => line.trim() !== '')
    .slice(-MENU_HINT_LINES)
  const hint = lines.findLastIndex((line) => MENU_HINT_PATTERN.test(line))
  return hint !== -1 && !lines.slice(hint + 1).some((line) => INPUT_BOX_RULE.test(line))
}

// Detects if terminal content shows a permission prompt
export function detectsPermissionPrompt(content: string): boolean {
  if (detectsBlockingMenu(content)) return true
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

// Mouse wheel and clicks scroll an agent's own transcript view, redrawing the
// pane without any work. Changes within this long after such input are held.
export const VIEW_INPUT_HOLD_MS = 4000

export interface PaneCacheState {
  content: string
  width: number
  height: number
  lastChanged: number
  hasEverChanged: boolean
  // Pre-resize content that redraw frames are fuzzily compared against until `until`
  resizeSettle?: { baseline: string; until: number }
  // Status inferred from this content, held while the user scrolls the view
  status?: SessionStatus
}

export interface InferSessionStatusArgs {
  prev: PaneCacheState | undefined
  next: PaneSnapshot
  now: number
  workingGracePeriodMs: number
  // Last mouse input sent to the pane (wheel scroll, click), if any
  viewInputAt?: number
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
  const { prev, next, now, workingGracePeriodMs, viewInputAt } = args
  const { content, width, height } = next

  const output = paneOutput(content)
  const hasPermissionPrompt = detectsPermissionPrompt(output)
  const hasBlockingMenu = detectsBlockingMenu(output)
  const hasActiveWork = detectsActiveAgentWork(output) || detectsBackgroundWork(content)

  // Determine if content has meaningfully changed
  let contentChanged = false
  let resizeSettle: PaneCacheState['resizeSettle']
  if (prev !== undefined) {
    const dimensionsChanged = prev.width !== width || prev.height !== height
    const activeSettle =
      prev.resizeSettle && now < prev.resizeSettle.until ? prev.resizeSettle : undefined
    if (dimensionsChanged || activeSettle) {
      // Compare redraw frames against the content from before the first resize,
      // so a blank mid-redraw capture cannot become the next poll's baseline.
      // A prompt rewrapped to the new width is still the same prompt.
      const baseline = activeSettle?.baseline ?? prev.content
      contentChanged =
        !hasPermissionPrompt &&
        isMeaningfulResizeChange(normalizeContent(baseline), normalizeContent(content)).changed
      if (!contentChanged) {
        resizeSettle = dimensionsChanged
          ? { baseline, until: now + RESIZE_SETTLE_MS }
          : activeSettle
      }
    } else {
      contentChanged = paneOutput(prev.content) !== paneOutput(content)
    }
  }

  // A scrolled view cannot be told apart from output, so hold the previous
  // status instead: idle stays idle, and a busy agent is not called done
  const viewInputActive = viewInputAt !== undefined && now - viewInputAt < VIEW_INPUT_HOLD_MS
  const holdWorking = viewInputActive && prev?.status === 'working'
  if (viewInputActive) {
    contentChanged = false
  }

  const hasEverChanged = contentChanged || prev?.hasEverChanged === true
  const lastChanged = contentChanged ? now : (prev?.lastChanged ?? now)
  const status = pickStatus({
    contentChanged,
    hasPermissionPrompt,
    hasBlockingMenu,
    hasActiveWork,
    firstSight: prev === undefined,
    inGracePeriod: hasEverChanged && now - lastChanged < workingGracePeriodMs,
    holdWorking,
  })

  const nextCache: PaneCacheState = {
    content,
    width,
    height,
    lastChanged,
    hasEverChanged,
    ...(resizeSettle ? { resizeSettle } : {}),
    status,
  }
  return { status, lastChanged, nextCache }
}

function pickStatus(signals: {
  contentChanged: boolean
  hasPermissionPrompt: boolean
  hasBlockingMenu: boolean
  hasActiveWork: boolean
  firstSight: boolean
  inGracePeriod: boolean
  holdWorking: boolean
}): SessionStatus {
  if (signals.hasBlockingMenu) return 'permission'
  // Working takes precedence over prompts quoted in streaming output
  if (signals.contentChanged) return 'working'
  if (signals.hasPermissionPrompt) return 'permission'
  if (signals.hasActiveWork) return 'working'
  // If no previous content, assume waiting (just started monitoring)
  if (signals.firstSight) return 'waiting'
  // Grace period: stay "working" if content changed recently
  // This prevents status flicker during Claude's micro-pauses
  if (signals.inGracePeriod || signals.holdWorking) return 'working'
  // Content unchanged and grace period expired
  return 'waiting'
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
