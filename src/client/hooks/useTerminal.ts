import { useEffect, useRef, useCallback, useLayoutEffect, useState } from 'react'
import { Terminal } from '@xterm/xterm'
import { FitAddon } from '@xterm/addon-fit'
import { WebglAddon } from '@xterm/addon-webgl'
import { ClipboardAddon, type ClipboardSelectionType, type IClipboardProvider } from '@xterm/addon-clipboard'
import { SearchAddon } from '@xterm/addon-search'
import { SerializeAddon } from '@xterm/addon-serialize'
import { ProgressAddon } from '@xterm/addon-progress'
import { UnicodeGraphemesAddon } from '@xterm/addon-unicode-graphemes'
import type { AgentType, ClipboardOfferSource, SendClientMessage, ServerMessageWithDiagnostics, SubscribeServerMessage } from '@shared/types'
import { clientLog } from '../utils/clientLog'
import type { ConnectionStatus } from '../stores/sessionStore'
import { useSettingsStore } from '../stores/settingsStore'
import { copyText } from '../utils/copyText'
import { getEffectiveModifier, matchesModifier } from '../utils/device'
import { bracketedPaste, sanitizeImagePath } from '../utils/paste'
import { detectFilePaths } from '../lib/filePathDetection'
import { detectUrls } from '../lib/urlDetection'
import { parseLocalhostPortUrl } from '@shared/portForward'
import { openPortInNewTab, resolvePortDisplayUrl } from '../lib/portForwardApi'
import { usePortForwardStore } from '../stores/portForwardStore'
import { collectLinkRows, type LinkRow } from '../lib/terminalLinkRows'
import { createInputLatencyProbe } from '../lib/inputLatencyProbe'

// Module-level snapshot cache: sessionId → serialized terminal content.
// Survives component remounts and avoids stale-closure issues in effects.
const snapshotCache = new Map<string, string>()
const MAX_SNAPSHOT_ENTRIES = 20

/** Remove a single session's cached terminal snapshot. */
export function invalidateSnapshotCache(sessionId: string): void {
  snapshotCache.delete(sessionId)
}

/** Clear all cached terminal snapshots (e.g. on reconnect). */
export function clearSnapshotCache(): void {
  snapshotCache.clear()
}

// URL regex that matches standard URLs and IP:port patterns
const TRAILING_PUNCTUATION_REGEX = /[.,;:!?]+$/
const BRACKET_PAIRS: Array<[string, string]> = [
  ['(', ')'],
  ['[', ']'],
  ['{', '}'],
]

const countOccurrences = (text: string, char: string) => text.split(char).length - 1

export function sanitizeLink(text: string): string {
  let result = text.trim()
  if (!result) return result

  const stripTrailingPunctuation = () => {
    result = result.replace(TRAILING_PUNCTUATION_REGEX, '')
  }

  stripTrailingPunctuation()

  let trimmed = true
  while (trimmed) {
    trimmed = false
    for (const [open, close] of BRACKET_PAIRS) {
      if (!result.endsWith(close)) continue
      const openCount = countOccurrences(result, open)
      const closeCount = countOccurrences(result, close)
      if (closeCount > openCount) {
        result = result.slice(0, -1)
        trimmed = true
      }
    }
  }

  stripTrailingPunctuation()
  return result
}

/**
 * Translate a wheel event's client position into a 1-based terminal cell,
 * for the SGR mouse report sent to tmux/the in-pane app. Falls back to the
 * terminal's center when the screen element isn't measurable yet.
 */
export function wheelEventToCell(
  ev: { clientX: number; clientY: number },
  container: HTMLElement,
  cols: number,
  rows: number
): { col: number; row: number } {
  const fallback = { col: Math.floor(cols / 2), row: Math.floor(rows / 2) }
  if (!Number.isFinite(ev.clientX) || !Number.isFinite(ev.clientY)) return fallback
  const screen = container.querySelector('.xterm-screen') as HTMLElement | null
  const rect = screen?.getBoundingClientRect()
  if (!rect || rect.width <= 0 || rect.height <= 0) return fallback

  const cellW = rect.width / cols
  const cellH = rect.height / rows
  if (cellW <= 0 || cellH <= 0) return fallback

  return {
    col: Math.min(cols, Math.max(1, Math.floor((ev.clientX - rect.left) / cellW) + 1)),
    row: Math.min(rows, Math.max(1, Math.floor((ev.clientY - rect.top) / cellH) + 1)),
  }
}

type XtermLinkProvider = Parameters<Terminal['registerLinkProvider']>[0]
const MAX_WRAPPED_FILE_LINK_ROWS = 64
// Wheel steps within one frame are sent to tmux as a single input write.
const WHEEL_COALESCE_MS = 16
// How often keystroke-to-echo latency samples are summarized to the server log.
const INPUT_LATENCY_REPORT_MS = 30_000
// TUIs pad their right margin by a cell or two before breaking a long path.
const HARD_WRAP_EDGE_TOLERANCE = 2

interface JoinedLinkMatch {
  start: number
  end: number
  /** What the link opens; shown by xterm as the link text. */
  text: string
}

/**
 * Links over rows joined into one logical line, so a URL or path that a TUI
 * broke with a real newline (not xterm's soft wrap) is still one link.
 */
function createJoinedLinkProvider<T extends JoinedLinkMatch>(
  terminal: Terminal,
  detect: (text: string) => T[],
  activate: (event: MouseEvent, match: T) => void,
  hover: (event: MouseEvent, match: T) => void,
  leave: () => void
): XtermLinkProvider {
  return {
    provideLinks(bufferLineNumber, callback) {
      const buffer = terminal.buffer.active
      const requestedLineIndex = bufferLineNumber - 1
      const linkRowAt = (lineIndex: number): LinkRow | undefined => {
        const line = buffer.getLine(lineIndex)
        if (!line) return undefined
        let lastFilledCell = -1
        for (let cellIndex = line.length - 1; cellIndex >= 0; cellIndex -= 1) {
          const chars = line.getCell(cellIndex)?.getChars() ?? ''
          if (chars && chars.trim()) {
            lastFilledCell = cellIndex
            break
          }
        }
        return {
          text: line.translateToString(true),
          isWrapped: line.isWrapped,
          reachesEdge: lastFilledCell >= terminal.cols - 1 - HARD_WRAP_EDGE_TOLERANCE,
        }
      }

      const joined = collectLinkRows(linkRowAt, requestedLineIndex, MAX_WRAPPED_FILE_LINK_ROWS)
      if (!joined) {
        callback(undefined)
        return
      }
      const { text } = joined
      const lines = joined.segments.flatMap((segment, position) => {
        const line = buffer.getLine(segment.index)
        if (!line) return []
        const end = joined.segments[position + 1]?.start ?? text.length
        return [{ lineIndex: segment.index, line, start: segment.start, offset: segment.offset, length: end - segment.start }]
      })

      const matches = detect(text)
      if (matches.length === 0) {
        callback(undefined)
        return
      }

      const cellAtStringIndex = (
        line: NonNullable<ReturnType<typeof buffer.getLine>>,
        targetIndex: number
      ): number => {
        let stringIndex = 0
        for (let cellIndex = 0; cellIndex < line.length; cellIndex += 1) {
          const cell = line.getCell(cellIndex)
          if (!cell || cell.getWidth() === 0) continue
          const length = cell.getChars().length || 1
          if (stringIndex + length > targetIndex) return cellIndex
          stringIndex += length
        }
        return Math.max(0, line.length - 1)
      }

      const bufferPositionAt = (targetIndex: number): { x: number; y: number } | null => {
        for (const candidate of lines) {
          const end = candidate.start + candidate.length
          if (targetIndex < candidate.start || targetIndex >= end) continue
          return {
            x: cellAtStringIndex(candidate.line, targetIndex - candidate.start + candidate.offset) + 1,
            y: candidate.lineIndex + 1,
          }
        }
        return null
      }

      const links = matches.flatMap((match) => {
        const start = bufferPositionAt(match.start)
        const end = bufferPositionAt(match.end - 1)
        if (!start || !end) return []
        return [{
          range: { start, end },
          text: match.text,
          activate: (event: MouseEvent) => activate(event, match),
          hover: (event: MouseEvent) => hover(event, match),
          leave,
        }]
      })
      callback(links.length > 0 ? links : undefined)
    },
  }
}

/**
 * Unmasked WebGL renderer string (e.g. "ANGLE (NVIDIA ...)" or a software
 * fallback such as SwiftShader), so slow-rendering reports can be traced to
 * a missing GPU. Uses a throwaway canvas; null when unavailable.
 */
function describeGpuRenderer(): string | null {
  try {
    const gl = document.createElement('canvas').getContext('webgl2') as WebGL2RenderingContext | null
    if (!gl) return null
    const info = gl.getExtension('WEBGL_debug_renderer_info')
    const renderer = info ? gl.getParameter(info.UNMASKED_RENDERER_WEBGL) : gl.getParameter(gl.RENDERER)
    gl.getExtension('WEBGL_lose_context')?.loseContext()
    return typeof renderer === 'string' ? renderer.slice(0, 160) : null
  } catch {
    return null
  }
}

const getIsMac = () => typeof navigator !== 'undefined' && /Mac|iPhone|iPad|iPod/.test(navigator.platform)

/** Empty bracket paste sequence — signals a paste event without text content. */
const BRACKET_PASTE_EMPTY = '\x1b[200~\x1b[201~'
const CTRL_V = '\x16'
const ENABLE_MOUSE_TRACKING = '\x1b[?1000h\x1b[?1002h\x1b[?1006h'
const DISABLE_MOUSE_TRACKING = '\x1b[?1000l\x1b[?1002l\x1b[?1003l\x1b[?1006l'
// eslint-disable-next-line no-control-regex
const MOUSE_TRACKING_ENABLE_PATTERN = /\x1b\[\?(?:1000|1002|1003|1006)h/

/**
 * Upload an image blob to the server and return the stored file path.
 * Returns null on any failure. Bun derives the multipart File.type from the
 * filename extension (not the declared blob type), so the filename carries the
 * real extension.
 */
async function uploadImageBlob(blob: Blob): Promise<string | null> {
  try {
    const ext = (blob.type.split('/')[1] || 'png').toLowerCase()
    const form = new FormData()
    form.append('image', blob, `paste.${ext}`)
    const res = await fetch('/api/paste-image', { method: 'POST', body: form })
    if (!res.ok) return null
    const data = (await res.json()) as { path?: unknown }
    return typeof data.path === 'string' ? data.path : null
  } catch {
    return null
  }
}

/**
 * Ask the server to read the macOS pasteboard and return a file path for an
 * image (a Finder file URL, or a temp file the server wrote from raw clipboard
 * image data). Returns null when the clipboard holds no image.
 */
async function fetchClipboardImagePath(): Promise<string | null> {
  try {
    const res = await fetch('/api/clipboard-file-path')
    if (!res.ok) return null
    const data = (await res.json()) as { path?: unknown; isImage?: unknown }
    if (data.isImage === true && typeof data.path === 'string') return data.path
    return null
  } catch {
    return null
  }
}

/**
 * Resolve the terminal-input payload that makes the attached agent attach a
 * pasted image.
 *
 * Claude Code attaches an image when it receives the image's file PATH inside a
 * bracketed paste — not as raw-typed text, and not via an empty bracket paste.
 * The old empty-bracket signal relied on Claude reading the macOS system
 * clipboard itself, which its fullscreen/no-flicker renderer no longer does, so
 * we now deliver an explicit path: upload the clipboard blob when we have it,
 * otherwise ask the server to resolve a pasteboard path. Codex keeps its
 * literal Ctrl+V signal (its own native image-paste path).
 */
async function resolveImagePasteData(
  agentType: AgentType | undefined,
  source: { blob?: Blob | null; path?: string | null }
): Promise<string | null> {
  let path = source.path ?? null
  if (!path && source.blob) path = await uploadImageBlob(source.blob)
  if (!path) path = await fetchClipboardImagePath()

  // Codex normally handles Ctrl+V itself, but that requires the Codex
  // process to access the same desktop clipboard as the browser. In remote
  // or headless setups (for example a browser connected without X11), that
  // lookup fails even though the browser already gave us the image. Prefer
  // the uploaded/resolved path whenever one is available and only fall back
  // to native clipboard handling when the path cannot be resolved.
  if (agentType === 'codex') return path ? sanitizeImagePath(path) : CTRL_V

  // Fall back to the empty-bracket signal so the classic renderer's native
  // clipboard read still works when no path could be resolved.
  return path ? bracketedPaste(sanitizeImagePath(path)) : BRACKET_PASTE_EMPTY
}

const MAC_SHARED_PASTEBOARD_PATH_PATTERN =
  /\/Users\/[^/\n]+\/Library\/Group Containers\/group\.com\.apple\.coreservices\.useractivityd\/shared-pasteboard\/items\//

function isMacSharedPasteboardPathText(text: string): boolean {
  return MAC_SHARED_PASTEBOARD_PATH_PATTERN.test(text)
}

interface PastePayload {
  text: string
  hasImage: boolean
  imageBlob: Blob | null
}

interface PendingClipboardOffer {
  id: number
  text: string
  source: ClipboardOfferSource
}

interface SafeClipboardCallbacks {
  onWriteFailed?: (text: string, source: ClipboardOfferSource) => void
}

function clipboardHasImage(clipboardData: DataTransfer | null | undefined): boolean {
  if (!clipboardData) return false

  for (const file of Array.from(clipboardData.files ?? [])) {
    if (file?.type?.startsWith('image/')) return true
  }

  for (const item of Array.from(clipboardData.items ?? [])) {
    if (item?.type?.startsWith('image/')) return true
  }
  return false
}

/**
 * Extract the first image blob from clipboard data, if one is present and
 * directly readable. Returns null when the image can't be pulled as a File
 * (e.g. metadata-only items), in which case callers fall back to a
 * server-side pasteboard read.
 */
function getClipboardImageBlob(
  clipboardData: DataTransfer | null | undefined
): Blob | null {
  if (!clipboardData) return null

  for (const file of Array.from(clipboardData.files ?? [])) {
    if (file?.type?.startsWith('image/')) return file
  }

  for (const item of Array.from(clipboardData.items ?? [])) {
    if (item?.kind === 'file' && item.type?.startsWith('image/')) {
      const file = item.getAsFile?.()
      if (file) return file
    }
  }
  return null
}

/**
 * Custom clipboard provider that prevents empty writes (matching Ghostty's behavior).
 * OSC 52 with empty base64 data clears clipboard in reference xterm, but this can
 * accidentally wipe images or other non-text content the user has copied.
 */
class SafeClipboardProvider implements IClipboardProvider {
  constructor(private callbacks: SafeClipboardCallbacks = {}) {}

  async readText(selection: ClipboardSelectionType): Promise<string> {
    if (selection !== 'c') return ''
    try {
      return await navigator.clipboard.readText()
    } catch {
      return ''
    }
  }

  async writeText(selection: ClipboardSelectionType, text: string): Promise<void> {
    // Only write to system clipboard, and only if there's actual non-whitespace content
    // This prevents OSC 52 sequences from clearing images/rich content from the clipboard
    if (selection !== 'c' || !text?.trim()) return
    const startedAt = performance.now()
    try {
      if (!navigator.clipboard?.writeText) {
        throw new Error('navigator.clipboard.writeText unavailable')
      }
      await navigator.clipboard.writeText(text)
      clientLog('clipboard_write_success', {
        source: 'osc52',
        chars: text.length,
        durationMs: Math.round(performance.now() - startedAt),
      })
    } catch (error) {
      clientLog('clipboard_write_failed', {
        source: 'osc52',
        chars: text.length,
        error: error instanceof Error ? error.message : String(error),
      }, 'warn')
      this.callbacks.onWriteFailed?.(text, 'osc52')
    }
  }
}
import type { ITheme } from '@xterm/xterm'
import { isIOSDevice } from '../utils/device'

// Text presentation selector - forces text rendering instead of emoji
const TEXT_VS = '\uFE0E'

// Characters that iOS Safari renders as emoji but should be text
// Only add characters here that are verified to cause issues
const EMOJI_TO_TEXT_CHARS = [
  '\u23FA', // ⏺ Black Circle for Record (Claude's bullet)
] as const
const escapeRegExp = (value: string) =>
  value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
const EMOJI_TO_TEXT_REGEX = new RegExp(
  EMOJI_TO_TEXT_CHARS.map(escapeRegExp).join('|'),
  'g'
)

/**
 * Add text presentation selector after characters that iOS renders as emoji.
 * This forces the browser to render them as text glyphs instead.
 */
export function forceTextPresentation(data: string): string {
  // Hot path: most terminal output doesn't contain emoji-like glyphs.
  // Avoid per-character concatenation (expensive) and skip work when not needed.
  for (const char of EMOJI_TO_TEXT_CHARS) {
    if (data.indexOf(char) === -1) {
      continue
    }
    return data.replace(EMOJI_TO_TEXT_REGEX, `$&${TEXT_VS}`)
  }
  return data
}

interface UseTerminalOptions {
  enabled?: boolean
  sessionId: string | null
  tmuxTarget: string | null
  agentType?: AgentType
  allowAttach?: boolean
  connectionStatus?: ConnectionStatus
  connectionEpoch?: number
  sendMessage: SendClientMessage
  subscribe: SubscribeServerMessage
  theme: ITheme
  fontSize: number
  lineHeight: number
  letterSpacing: number
  fontFamily: string
  useWebGL: boolean
  onScrollChange?: (isAtBottom: boolean) => void
  onFilePathOpen?: (path: string, line?: number, column?: number) => void
  filePathHint?: string
  /**
   * Whether this terminal may take keyboard focus once a newly selected session
   * is ready. Multi-pane callers pass their selection state so a background pane
   * never steals focus. Defaults to true for the single terminal.
   */
  focusOnAttach?: boolean
}

/**
 * Fits the terminal to its container. xterm runs with scrollback off, and rewrapping
 * then leaves its buffer base past the last line, which pushes the bottom row out of
 * view. Clearing resets that and keeps tmux's modes; tmux repaints after the resize.
 */
export function fitWithoutGhostRow(
  terminal: Pick<Terminal, 'buffer' | 'clear'>,
  fitAddon: Pick<FitAddon, 'fit'>
) {
  fitAddon.fit()
  if (terminal.buffer.active.baseY > 0) terminal.clear()
}

export function useTerminal({
  enabled = true,
  sessionId,
  tmuxTarget,
  agentType,
  allowAttach: requestedAllowAttach = true,
  connectionStatus = 'connected',
  connectionEpoch = 0,
  sendMessage,
  subscribe,
  theme,
  fontSize,
  lineHeight,
  letterSpacing,
  fontFamily,
  useWebGL,
  onScrollChange,
  onFilePathOpen,
  filePathHint = 'Click to preview',
  focusOnAttach = true,
}: UseTerminalOptions) {
  const allowAttach = enabled && requestedAllowAttach
  const isiOS = isIOSDevice()
  const containerRef = useRef<HTMLDivElement | null>(null)
  const terminalRef = useRef<Terminal | null>(null)
  const hasLoggedInitRef = useRef(false)
  const fitAddonRef = useRef<FitAddon | null>(null)
  const webglAddonRef = useRef<WebglAddon | null>(null)
  const urlLinkProviderRef = useRef<ReturnType<Terminal['registerLinkProvider']> | null>(null)
  const filePathLinkProviderRef = useRef<ReturnType<Terminal['registerLinkProvider']> | null>(null)
  const linkTooltipRef = useRef<HTMLDivElement | null>(null)
  const searchAddonRef = useRef<SearchAddon | null>(null)
  const serializeAddonRef = useRef<SerializeAddon | null>(null)
  const progressAddonRef = useRef<ProgressAddon | null>(null)
  const resizeTimer = useRef<number | null>(null)
  const fitTimer = useRef<number | null>(null)
  const attachDebounceRef = useRef<number | null>(null)

  // Wheel event handling for tmux scrollback
  const wheelAccumRef = useRef<number>(0)
  const pendingWheelRef = useRef('')
  const wheelFlushTimerRef = useRef<number | null>(null)
  const inTmuxCopyModeRef = useRef<boolean>(false)
  const [isTmuxCopyMode, setIsTmuxCopyMode] = useState(false)
  const [scrollback, setScrollback] = useState({ sessionId: '', historySize: 0, scrollPosition: 0, paneHeight: 24, appMouse: false, inCopyMode: false })
  const appMouseRef = useRef<boolean>(false)
  const hasCopyModeStatusRef = useRef<boolean>(false)
  const altScreenRef = useRef<boolean>(false)
  const copyModeCheckTimer = useRef<number | null>(null)
  const copyModeCheckInFlight = useRef(false)
  const copyModeCheckAgain = useRef(false)
  const clipboardOfferIdRef = useRef(0)
  const [pendingClipboardOffer, setPendingClipboardOffer] = useState<PendingClipboardOffer | null>(null)

  const offerClipboardCopy = useCallback((text: string, source: ClipboardOfferSource) => {
    if (!text?.trim()) return
    clipboardOfferIdRef.current += 1
    setPendingClipboardOffer({
      id: clipboardOfferIdRef.current,
      text,
      source,
    })
  }, [])

  const copyPendingClipboardOffer = useCallback(() => {
    if (!pendingClipboardOffer) return
    copyText(pendingClipboardOffer.text)
    clientLog('clipboard_manual_copy', {
      source: pendingClipboardOffer.source,
      chars: pendingClipboardOffer.text.length,
    }, 'info')
    setPendingClipboardOffer(null)
  }, [pendingClipboardOffer])

  const dismissPendingClipboardOffer = useCallback(() => {
    setPendingClipboardOffer(null)
  }, [])

  // Track the currently attached session to prevent race conditions
  const attachedSessionRef = useRef<string | null>(null)
  // During a session transition, input is allowed only after the server
  // acknowledges the same attachment. Initial mount retains the existing
  // startup behavior; every later selection/reconnect revokes readiness first.
  const readySessionRef = useRef<string | null>(
    sessionId && allowAttach && connectionStatus === 'connected' ? sessionId : null
  )
  const attachedTargetRef = useRef<string | null>(null)
  const attachedConnectionEpochRef = useRef<number>(-1)
  // Post-attach focus is armed only when the session itself changes. Reconnects
  // clear attachedSessionRef, so the last attached session is kept separately to
  // tell a reconnect or re-target re-attach apart from a genuine switch.
  const focusAfterAttachSessionRef = useRef<string | null>(null)
  const lastAttachedSessionRef = useRef<string | null>(null)
  const focusOnAttachRef = useRef(focusOnAttach)
  focusOnAttachRef.current = focusOnAttach
  const switchStartRef = useRef<number | null>(null)
  const sendMessageRef = useRef(sendMessage)
  const agentTypeRef = useRef(agentType)
  const onScrollChangeRef = useRef(onScrollChange)
  const onFilePathOpenRef = useRef(onFilePathOpen)
  const filePathHintRef = useRef(filePathHint)
  const useWebGLRef = useRef(useWebGL)

  onFilePathOpenRef.current = onFilePathOpen
  filePathHintRef.current = filePathHint

  // Output buffering with idle-based flushing
  const outputBufferRef = useRef<string[]>([])
  const idleTimerRef = useRef<number | null>(null)
  const maxTimerRef = useRef<number | null>(null)

  // Deferred reset: defer terminal.reset() until history arrives to avoid blank flash
  const needsResetRef = useRef(false)
  const [isSwitching, setIsSwitching] = useState(false)
  // True once xterm is opened and fitted (after fonts load). Until then its
  // size is xterm's 80x24 default, so attaching waits for it.
  const [terminalOpened, setTerminalOpened] = useState(false)

  const inputLatencyProbeRef = useRef<ReturnType<typeof createInputLatencyProbe> | null>(null)
  if (!inputLatencyProbeRef.current) inputLatencyProbeRef.current = createInputLatencyProbe()
  const wheelLatencyProbeRef = useRef<ReturnType<typeof createInputLatencyProbe> | null>(null)
  if (!wheelLatencyProbeRef.current) wheelLatencyProbeRef.current = createInputLatencyProbe()

  // Tuning: flush when idle for 2ms, or at most every 16ms
  const IDLE_FLUSH_MS = 2
  const MAX_FLUSH_MS = 16

  // iOS compositor repaint state — shared by visibility and subscriber effects.
  // Unified so only one repaint can be in-flight at a time.
  const iosRepaintTimerRef = useRef<number | null>(null)
  const iosRepaintRafRef = useRef<number | null>(null)
  const iosRepaintPrevRef = useRef<string | null>(null) // non-null when mid-toggle

  // Cancel any pending iOS repaint, restoring display if mid-toggle.
  const cancelIosRepaint = () => {
    if (iosRepaintTimerRef.current !== null) {
      window.clearTimeout(iosRepaintTimerRef.current)
      iosRepaintTimerRef.current = null
    }
    if (iosRepaintRafRef.current !== null) {
      cancelAnimationFrame(iosRepaintRafRef.current)
      iosRepaintRafRef.current = null
    }
    if (iosRepaintPrevRef.current !== null) {
      const container = containerRef.current
      if (container) container.style.display = iosRepaintPrevRef.current
      iosRepaintPrevRef.current = null
    }
  }

  // Schedule an iOS compositor repaint after delayMs.
  // Cancels any in-flight repaint first (safely restoring display).
  const scheduleIosRepaint = (delayMs: number, trigger?: string) => {
    const container = containerRef.current
    if (!container) return

    cancelIosRepaint()

    clientLog('ios_repaint_schedule', { delayMs, trigger, sessionId: attachedSessionRef.current })

    iosRepaintTimerRef.current = window.setTimeout(() => {
      iosRepaintTimerRef.current = null
      // Force xterm.js to re-render all visible rows so the DOM has
      // fresh content before the compositor is forced to repaint.
      const terminal = terminalRef.current
      if (terminal) terminal.refresh(0, terminal.rows - 1)

      const hasContent = terminal ? terminal.buffer.active.length > 0 : false
      clientLog('ios_repaint_exec', {
        trigger,
        hasContent,
        bufferLines: terminal?.buffer.active.length ?? 0,
        sessionId: attachedSessionRef.current,
      })

      iosRepaintPrevRef.current = container.style.display
      container.style.display = 'none'
      // Split restore across two animation frames so the compositor
      // registers the removal before we restore.
      iosRepaintRafRef.current = requestAnimationFrame(() => {
        iosRepaintRafRef.current = requestAnimationFrame(() => {
          iosRepaintRafRef.current = null
          container.style.display = iosRepaintPrevRef.current ?? ''
          iosRepaintPrevRef.current = null
        })
      })
    }, delayMs)
  }

  useEffect(() => {
    sendMessageRef.current = sendMessage
  }, [sendMessage])

  useEffect(() => {
    agentTypeRef.current = agentType
  }, [agentType])

  useEffect(() => {
    onScrollChangeRef.current = onScrollChange
  }, [onScrollChange])

  // Check if terminal is scrolled to bottom
  const checkScrollPosition = useCallback(() => {
    const terminal = terminalRef.current
    if (!terminal || !onScrollChangeRef.current) return

    const buffer = terminal.buffer.active
    const isAtBottom = !inTmuxCopyModeRef.current && buffer.viewportY >= buffer.baseY
    onScrollChangeRef.current(isAtBottom)
  }, [])

  const setTmuxCopyMode = useCallback((nextValue: boolean) => {
    if (inTmuxCopyModeRef.current === nextValue) return
    inTmuxCopyModeRef.current = nextValue
    setIsTmuxCopyMode(nextValue)

    // Disable mouse tracking when entering copy-mode so xterm.js does local selection
    // instead of generating mouse sequences. When exiting copy-mode, tmux will refresh
    // and re-enable mouse tracking automatically via its output.
    const terminal = terminalRef.current
    if (terminal && nextValue) {
      // Disable all mouse tracking modes (1000=X10, 1002=button-event, 1003=any-event, 1006=SGR)
      terminal.write(DISABLE_MOUSE_TRACKING)
    }

    checkScrollPosition()
  }, [checkScrollPosition])

  // Coalesce updates without waiting for scrolling/output to stop. Keep at
  // most one event-driven query in flight, including on slow remote hosts.
  const requestCopyModeCheck = useCallback(() => {
    const attached = readySessionRef.current
    if (!attached) return
    if (copyModeCheckInFlight.current) {
      copyModeCheckAgain.current = true
      return
    }
    if (copyModeCheckTimer.current !== null) return
    copyModeCheckTimer.current = window.setTimeout(() => {
      copyModeCheckTimer.current = null
      if (readySessionRef.current !== attached) return
      copyModeCheckInFlight.current = true
      sendMessageRef.current({ type: 'tmux-check-copy-mode', sessionId: attached })
    }, 32)
  }, [])

  useEffect(() => {
    copyModeCheckInFlight.current = false
    copyModeCheckAgain.current = false
    hasCopyModeStatusRef.current = false
    return () => {
      if (copyModeCheckTimer.current !== null) {
        window.clearTimeout(copyModeCheckTimer.current)
        copyModeCheckTimer.current = null
      }
    }
  }, [sessionId, connectionEpoch, connectionStatus])

  const fitAndResize = useCallback(() => {
    const terminal = terminalRef.current
    const fitAddon = fitAddonRef.current
    if (!terminal || !fitAddon) return

    fitWithoutGhostRow(terminal, fitAddon)

    const attached = attachedSessionRef.current
    if (attached) {
      sendMessageRef.current({
        type: 'terminal-resize',
        sessionId: attached,
        cols: terminal.cols,
        rows: terminal.rows,
      })
    }
  }, [])

  // Terminal initialization - only once on mount
  useEffect(() => {
    if (!enabled) return
    const container = containerRef.current
    if (!container) return

    // Already initialized
    if (terminalRef.current) return

    // Track if effect has been cleaned up (for async font loading)
    let cancelled = false

    // Clear container
    container.innerHTML = ''

    // Calculate lineHeight that produces integer cell height for any fontSize
    // This keeps cell sizing stable across fractional line-height rendering
    const calcLineHeight = (size: number, lh: number) => Math.round(size * lh) / size
    const computedLineHeight = calcLineHeight(fontSize, lineHeight)

    const terminal = new Terminal({
      fontFamily,
      fontSize,
      lineHeight: computedLineHeight,
      letterSpacing,
      scrollback: 0, // Disabled - we use tmux scrollback instead
      cursorBlink: false,
      cursorStyle: 'underline',
      // PTY/tmux output already carries cursor movement. Rewriting LF as CRLF
      // corrupts cursor-column state for fullscreen applications.
      convertEol: false,
      theme,
      screenReaderMode: isiOS,
      // Ensure text is readable even when apps use true color (24-bit RGB) sequences
      // that bypass our theme colors (e.g., Pi using black text on dark backgrounds)
      minimumContrastRatio: 4.5,
      // Required by the unicode graphemes addon below.
      allowProposedApi: true,
    })

    // tmux lays out emoji (✨ ✅ 🚀, VS16 sequences like ⚠️) as two columns.
    // xterm's default Unicode 6 table counts them as one, so every redraw after
    // such a character lands one column off and rows appear to overlap.
    // Grapheme-aware widths match tmux.
    terminal.loadAddon(new UnicodeGraphemesAddon())

    const fitAddon = new FitAddon()
    terminal.loadAddon(fitAddon)
    terminal.loadAddon(new ClipboardAddon(undefined, new SafeClipboardProvider({
      onWriteFailed: offerClipboardCopy,
    })))

    // Load search addon for terminal buffer search
    const searchAddon = new SearchAddon()
    terminal.loadAddon(searchAddon)
    searchAddonRef.current = searchAddon

    // Load serialize addon for exporting terminal state
    const serializeAddon = new SerializeAddon()
    terminal.loadAddon(serializeAddon)
    serializeAddonRef.current = serializeAddon

    // Load progress addon for OSC 9;4 progress sequences
    const progressAddon = new ProgressAddon()
    terminal.loadAddon(progressAddon)
    progressAddonRef.current = progressAddon

    // Function to complete terminal initialization after fonts are ready
    // This ensures the WebGL renderer builds its texture atlas with correct font metrics
    const openTerminal = () => {
      if (cancelled) return

      if (useWebGLRef.current) {
        try {
          const webglAddon = new WebglAddon()
          // Dispose on context loss so xterm falls back to canvas renderer
          // instead of trying to render through a dead WebGL context (causes artifacts)
          webglAddon.onContextLoss(() => {
            clientLog('webgl_context_loss', { sessionId }, 'info')
            try { webglAddon.dispose() } catch { /* ignore */ }
            webglAddonRef.current = null
          })
          terminal.loadAddon(webglAddon)
          webglAddonRef.current = webglAddon
        } catch {
          // WebGL addon is optional
        }
      }

      terminal.open(container)
      fitWithoutGhostRow(terminal, fitAddon)

      if (!hasLoggedInitRef.current) {
        hasLoggedInitRef.current = true
        clientLog('terminal_init', {
          isiOS,
          useWebGL: useWebGLRef.current,
          hasWebGL: !!webglAddonRef.current,
          gpu: describeGpuRenderer(),
          userAgent: navigator.userAgent.slice(0, 120),
          platform: navigator.platform,
          maxTouchPoints: navigator.maxTouchPoints,
        }, 'info')
      }

      // Append tooltip after terminal.open() sets terminal.element
      if (tooltip && terminal.element) {
        terminal.element.appendChild(tooltip)
      }

      setTerminalOpened(true)
    }

    // Wait for fonts to be ready before opening terminal to ensure WebGL
    // texture atlas is built with correct glyph metrics for all font weights
    if (document.fonts?.ready) {
      document.fonts.ready.then(openTerminal).catch(openTerminal)
    } else {
      // Fallback for environments without document.fonts
      openTerminal()
    }

    // Create tooltip element inside terminal (with xterm-hover class to prevent interference)
    // Guard for test environments where document.createElement may not be available
    let tooltip: HTMLDivElement | null = null
    let tooltipUrl: HTMLDivElement | null = null
    let tooltipHint: HTMLDivElement | null = null
    if (typeof document !== 'undefined' && document.createElement) {
      tooltip = document.createElement('div')
      tooltip.className = 'xterm-hover'
      tooltip.style.cssText = `
        position: absolute;
        display: none;
        z-index: 20;
        padding: 4px 8px;
        font-size: 12px;
        border-radius: 4px;
        background: var(--bg-surface);
        border: 1px solid var(--border);
        box-shadow: 0 2px 8px rgba(0,0,0,0.15);
        color: var(--text-primary);
        pointer-events: none;
        max-width: 400px;
        word-break: break-all;
      `
      tooltipUrl = document.createElement('div')
      tooltip.appendChild(tooltipUrl)

      tooltipHint = document.createElement('div')
      tooltipHint.style.color = 'var(--text-muted)'
      tooltipHint.style.marginTop = '2px'
      tooltipHint.style.fontSize = '11px'
      tooltip.appendChild(tooltipHint)

      linkTooltipRef.current = tooltip
    }

    const showTooltip = (event: MouseEvent, text: string, hint?: string) => {
      if (!terminal.element || !tooltip || !tooltipUrl || !tooltipHint) return
      const sanitized = hint ? text.trim() : sanitizeLink(text)
      if (!sanitized) return
      const rect = terminal.element.getBoundingClientRect()
      // Shorten long links in the middle so the file name or last path part stays visible.
      const displayUrl = sanitized.length > 60 ? `${sanitized.slice(0, 24)}…${sanitized.slice(-35)}` : sanitized
      tooltipUrl.textContent = displayUrl
      tooltipHint.textContent = hint ?? `${getIsMac() ? '⌘' : 'Ctrl'}+click to open`
      tooltip.style.maxWidth = `${Math.max(120, rect.width - 8)}px`
      tooltip.style.left = '0px'
      tooltip.style.top = '0px'
      tooltip.style.display = 'block'
      // Keep the tooltip inside the pane, which clips anything past its edges.
      const width = tooltip.offsetWidth
      const height = tooltip.offsetHeight
      const pointerX = event.clientX - rect.left
      const pointerY = event.clientY - rect.top
      const left = Math.min(pointerX + 10, rect.width - width - 4)
      const top = pointerY + 10 + height > rect.height ? pointerY - height - 10 : pointerY + 10
      tooltip.style.left = `${Math.max(4, left)}px`
      tooltip.style.top = `${Math.max(4, top)}px`
    }

    const hideTooltip = () => {
      if (tooltip) tooltip.style.display = 'none'
    }

    // Track the currently hovered link URL so we can open it on mousedown
    // before xterm.js sends mouse sequences to tmux that exit copy-mode
    let hoveredLinkUrl: string | null = null
    let hoveredFilePath: { path: string; line?: number; column?: number } | null = null
    let linkOpenedOnMouseDown = false
    let linkOpenedResetTimer: ReturnType<typeof setTimeout> | null = null

    const openTerminalUrl = (rawUrl: string) => {
      const localTarget = parseLocalhostPortUrl(rawUrl)
      if (localTarget) {
        const { config } = usePortForwardStore.getState()
        if (localTarget.port !== config.selfPort) {
          const resolved = resolvePortDisplayUrl(
            localTarget.port,
            localTarget.protocol,
            config,
            window.location,
            localTarget.nextPath
          )
          if (resolved.mode === 'subdomain') {
            if (!config.authRequired) {
              window.open(resolved.url, '_blank', 'noopener')
              return
            }
            void openPortInNewTab(localTarget.port, {
              nextPath: localTarget.nextPath,
              protocol: localTarget.protocol,
              autoForward: true,
            }).catch(() => {
              window.open(rawUrl, '_blank', 'noopener')
            })
            return
          }
        }
      }
      window.open(rawUrl, '_blank', 'noopener')
    }

    // Link handler with hover/leave callbacks - used for both OSC 8 and detected URLs
    const linkHandler = {
      activate: (event: MouseEvent, text: string) => {
        // Skip if already opened by mousedown handler (prevents double-open)
        if (linkOpenedOnMouseDown) return
        // Fallback for cases where mousedown didn't intercept
        if (event.metaKey || event.ctrlKey) {
          const sanitized = sanitizeLink(text)
          if (!sanitized) return
          openTerminalUrl(sanitized)
        }
      },
      hover: (event: MouseEvent, text: string) => {
        const sanitized = sanitizeLink(text)
        hoveredLinkUrl = sanitized || null
        showTooltip(event, text)
      },
      leave: () => {
        hoveredLinkUrl = null
        hideTooltip()
      },
    }

    // Open links on mousedown instead of click to beat the race condition where
    // xterm.js sends mouse sequences to tmux (exiting copy-mode) before the
    // link addon's click handler fires
    const handleLinkMouseDown = (e: MouseEvent) => {
      if (hoveredFilePath) {
        e.preventDefault()
        e.stopPropagation()
        linkOpenedOnMouseDown = true
        onFilePathOpenRef.current?.(
          hoveredFilePath.path,
          hoveredFilePath.line,
          hoveredFilePath.column
        )
        if (linkOpenedResetTimer) clearTimeout(linkOpenedResetTimer)
        linkOpenedResetTimer = setTimeout(() => { linkOpenedOnMouseDown = false }, 100)
        return
      }
      if (hoveredLinkUrl && (e.metaKey || e.ctrlKey)) {
        e.preventDefault()
        e.stopPropagation()
        linkOpenedOnMouseDown = true
        openTerminalUrl(hoveredLinkUrl)
        // Reset flag after a short delay (in case click event still fires)
        if (linkOpenedResetTimer) clearTimeout(linkOpenedResetTimer)
        linkOpenedResetTimer = setTimeout(() => { linkOpenedOnMouseDown = false }, 100)
      }
    }
    container.addEventListener('mousedown', handleLinkMouseDown, true)

    // Set linkHandler for OSC 8 hyperlinks
    terminal.options.linkHandler = linkHandler

    // Auto-detected URLs, joined across TUI-broken rows like file paths.
    if (typeof terminal.registerLinkProvider === 'function') {
      urlLinkProviderRef.current = terminal.registerLinkProvider(createJoinedLinkProvider(
        terminal,
        detectUrls,
        (event, match) => linkHandler.activate(event, match.text),
        (event, match) => linkHandler.hover(event, match.text),
        () => linkHandler.leave()
      ))
    }

    if (onFilePathOpenRef.current && typeof terminal.registerLinkProvider === 'function') {
      const filePathLinkProvider = terminal.registerLinkProvider(createJoinedLinkProvider(
        terminal,
        (text) => detectFilePaths(text).map((match) => ({ ...match, text: match.path })),
        (event, { path, line, column }) => {
          if (linkOpenedOnMouseDown) return
          event.preventDefault()
          onFilePathOpenRef.current?.(path, line, column)
        },
        (event, { path, line, column }) => {
          hoveredFilePath = { path, line, column }
          const location = line ? `${path}:${line}${column ? `:${column}` : ''}` : path
          showTooltip(event, location, filePathHintRef.current)
        },
        () => {
          hoveredFilePath = null
          hideTooltip()
        }
      ))
      filePathLinkProviderRef.current = filePathLinkProvider
    }

    // Paste interception state: each keydown creates a resolver that the
    // capture-phase paste listener fulfills with clipboardData text/metadata.
    // This per-request model prevents race conditions with rapid pastes
    // and avoids double-paste without depending on the async Clipboard API.
    let pasteResolver: ((payload: PastePayload) => void) | null = null
    let pasteTimeoutId: ReturnType<typeof setTimeout> | null = null

    const pasteModifier = getIsMac() ? 'metaKey' : 'ctrlKey' as const

    // Paste delivery often resolves after async work (clipboard read, image
    // upload). Only forward input if the session captured when the paste began
    // is still the attached one, so a mid-paste session switch can't deliver to
    // the wrong (or a no-longer-viewed) session.
    const sendInputIfStillAttached = (expected: string, data: string | null) => {
      if (
        data &&
        attachedSessionRef.current === expected &&
        readySessionRef.current === expected
      ) {
        sendMessageRef.current({ type: 'terminal-input', sessionId: expected, data })
      }
    }

    terminal.attachCustomKeyEventHandler((event) => {
      // Let Agentboard's window-level direct-navigation handler receive the
      // configured modifier + 1..9 before xterm translates or cancels it.
      // Read the store synchronously so modifier changes take effect without
      // recreating the terminal instance.
      if (
        event.type === 'keydown' &&
        /^Digit[1-9]$/.test(event.code) &&
        matchesModifier(
          event,
          getEffectiveModifier(useSettingsStore.getState().shortcutModifier)
        )
      ) {
        return false
      }

      // Cmd/Ctrl+C: copy selection (only non-whitespace to avoid clearing images from clipboard)
      if ((event.ctrlKey || event.metaKey) && event.key.toLowerCase() === 'c') {
        if (terminal.hasSelection()) {
          const selection = terminal.getSelection()
          if (selection?.trim()) copyText(selection)
          return false
        }
      }

      // Ctrl+V on macOS desktop: dedicated image-paste shortcut. There's no
      // browser paste event (so no clipboard blob), so we ask the server to
      // resolve a pasteboard image path and deliver it as a bracketed paste for
      // Claude to attach natively; Codex gets a literal Ctrl+V byte.
      // Ctrl+V doesn't trigger a browser paste event, so there's no double-paste risk.
      // Excluded on iOS: no Finder/osascript, and Ctrl+V with hardware keyboard
      // should not trigger desktop image paste behavior.
      if (getIsMac() && !isiOS && event.ctrlKey && !event.metaKey && event.key.toLowerCase() === 'v' && event.type === 'keydown') {
        const attached = readySessionRef.current
        if (attached) {
          if (inTmuxCopyModeRef.current) {
            sendMessageRef.current({ type: 'tmux-cancel-copy-mode', sessionId: attached })
            setTmuxCopyMode(false)
          }
          void (async () => {
            const data = await resolveImagePasteData(agentTypeRef.current, {})
            sendInputIfStillAttached(attached, data)
          })()
        }
        return !attached // Only swallow when attached
      }

      // Cmd+V on macOS / Ctrl+V on other platforms: intercept paste to handle
      // Finder file copies and normal text paste.
      // We use a capture-phase paste listener (installed below) to grab
      // clipboardData synchronously and suppress ClipboardAddon, avoiding
      // double-paste without any Clipboard API permission dependency.
      if (event[pasteModifier] && event.key.toLowerCase() === 'v' && event.type === 'keydown') {
        // Create a per-request promise so the capture-phase paste listener
        // can deliver clipboardData text directly to this paste attempt.
        // Timeout ensures we don't hang if the paste event never fires.
        // Cancel any pending paste request to prevent overlapping resolvers
        if (pasteTimeoutId !== null) {
          clearTimeout(pasteTimeoutId)
          pasteTimeoutId = null
        }
        pasteResolver = null
        const pastePromise = new Promise<PastePayload | null>((resolve) => {
          pasteTimeoutId = setTimeout(() => {
            pasteTimeoutId = null
            pasteResolver = null
            resolve(null)
          }, 100)
          pasteResolver = (payload: PastePayload) => {
            if (pasteTimeoutId !== null) {
              clearTimeout(pasteTimeoutId)
              pasteTimeoutId = null
            }
            resolve(payload)
          }
        })
        void (async () => {
          try {
            const attached = readySessionRef.current
            if (!attached) return

            // Wait for the paste event to deliver text (up to 100ms timeout).
            // Falls back to clipboard API if paste event didn't fire.
            const payload = await pastePromise
            let text = payload?.text ?? null
            if (text === null) {
              try { text = await navigator.clipboard.readText() } catch { text = '' }
            }

            // A readable image blob can be uploaded on any desktop platform
            // (Windows/Linux browsers included); without one, only macOS has a
            // server-side pasteboard fallback to resolve the image from.
            if (payload?.hasImage && !isiOS && (payload.imageBlob || getIsMac())) {
              // Upload the clipboard image and deliver its path as a bracketed
              // paste so Claude attaches it natively (works in both renderers).
              const data = await resolveImagePasteData(agentTypeRef.current, { blob: payload.imageBlob })
              sendInputIfStillAttached(attached, data)
              return
            }

            // If paste text is empty and on macOS desktop, check for Finder file copy.
            // Only hits the server when needed (no latency cost for normal text pastes).
            if (!text && getIsMac() && !isiOS) {
              try {
                const res = await fetch('/api/clipboard-file-path')
                if (res.ok) {
                  const { path, isImage } = (await res.json()) as { path: string | null; isImage?: boolean }
                  if (path) {
                    if (isImage) {
                      // Deliver the resolved image path as a bracketed paste.
                      const data = await resolveImagePasteData(agentTypeRef.current, { path })
                      sendInputIfStillAttached(attached, data)
                      return
                    }
                    // Send as raw input (no bracket paste) so Claude Code
                    // doesn't detect a paste and read the system clipboard
                    sendInputIfStillAttached(attached, path)
                    return
                  }
                }
              } catch { /* not on macOS or endpoint unavailable */ }
            }

            if (text && !isMacSharedPasteboardPathText(text)) {
              // Deliver as an explicit paste so the server can bracket it via
              // tmux (paste-buffer -p). Relying on xterm's terminal.paste()
              // would only bracket when the browser's own bracketedPasteMode is
              // on — which it isn't when we attach to an already-running app
              // (e.g. Claude Code in no-flicker/fullscreen), causing multi-line
              // pastes to auto-submit on the first newline. Guard on the live
              // ref (like sendInputIfStillAttached) so a session switch during
              // the async clipboard read doesn't paste into the wrong session.
              if (
                attachedSessionRef.current === attached &&
                readySessionRef.current === attached
              ) {
                // Exit tmux copy-mode first (as onData does for typed input):
                // paste-buffer into a pane still in copy-mode is swallowed by
                // the copy-mode key table instead of reaching the program.
                if (inTmuxCopyModeRef.current) {
                  sendMessageRef.current({ type: 'tmux-cancel-copy-mode', sessionId: attached })
                  setTmuxCopyMode(false)
                }
                sendMessageRef.current({ type: 'terminal-paste', sessionId: attached, data: text })
              }
              return
            }

            // Shared Mac clipboard image pastes can expose only a protected
            // useractivityd path to the browser. Sending that path to an agent
            // is useless; ask the server to resolve a real pasteboard image path
            // (falling back to the empty-bracket signal) so the CLI can attach it.
            if (getIsMac() && !isiOS) {
              const data = await resolveImagePasteData(agentTypeRef.current, {})
              sendInputIfStillAttached(attached, data)
            }
          } finally {
            pasteResolver = null
          }
        })()
        return false // Prevent xterm.js native paste handling
      }

      // Ctrl+Backspace: delete word backward (browser eats this otherwise)
      if (event.ctrlKey && event.key === 'Backspace' && event.type === 'keydown') {
        const attached = readySessionRef.current
        if (attached) {
          sendMessageRef.current({ type: 'terminal-input', sessionId: attached, data: '\x17' })
        }
        return false
      }

      return true
    })

    // Capture-phase paste listener: when our keydown handler has an active
    // pasteResolver, grab the clipboard text synchronously from clipboardData
    // (no permissions needed) and suppress the event so ClipboardAddon doesn't
    // also paste (preventing double-paste).
    const handlePaste = (e: ClipboardEvent) => {
      if (!pasteResolver) return
      e.preventDefault()
      e.stopPropagation()
      const text = e.clipboardData?.getData('text/plain') ?? ''
      const imageBlob = getClipboardImageBlob(e.clipboardData)
      const hasImage = imageBlob !== null || clipboardHasImage(e.clipboardData)
      const resolver = pasteResolver
      pasteResolver = null
      resolver({ text, hasImage, imageBlob })
    }
    container.addEventListener('paste', handlePaste, { capture: true })

    // Handle input - only send to attached session
    terminal.onData((data) => {
      const attached = readySessionRef.current
      if (attached) {
        // When in copy-mode, filter out mouse sequences so clicks don't exit copy-mode
        // This prevents accidental copy-mode exit when clicking in scrollback (Safari desktop)
        // Mouse sequence formats:
        // - SGR extended: ESC [ < Ps ; Ps ; Ps M/m (most common with tmux)
        // - URXVT: ESC [ Ps ; Ps ; Ps M
        // - Normal/UTF-8: ESC [ M followed by exactly 3 encoded bytes
        // eslint-disable-next-line no-control-regex
        const isMouseSequence = /^\x1b\[(<[\d;]+[Mm]|[\d;]+M|M[\x20-\xff]{3})$/.test(data)
        if (inTmuxCopyModeRef.current && isMouseSequence) {
          return // Drop mouse event, let xterm handle selection locally
        }

        // If we scrolled in tmux copy-mode, exit it before sending keyboard input
        if (inTmuxCopyModeRef.current) {
          sendMessageRef.current({ type: 'tmux-cancel-copy-mode', sessionId: attached })
          setTmuxCopyMode(false)
        }
        // Typed keys (not pastes) start a keystroke-to-echo latency sample.
        if (data.length <= 8) inputLatencyProbeRef.current?.noteInput()
        sendMessageRef.current({ type: 'terminal-input', sessionId: attached, data })
      }
    })

    // Forward wheel events to tmux for scrollback (like Blink terminal)
    // This enters tmux copy-mode instead of using xterm.js local scrollback
    terminal.attachCustomWheelEventHandler((ev) => {
      const attached = readySessionRef.current
      if (!attached) return true // Let xterm handle it

      // Don't intercept wheel over HTML inputs (like Claude Code's text box)
      const target = ev.target as HTMLElement | null
      if (target?.closest('input, textarea, [contenteditable="true"], .xterm-hover')) {
        return true
      }

      // If user has active selection, let them scroll to extend it
      if (terminal.hasSelection()) return true

      // Shift+scroll = horizontal scroll intent, let browser handle
      if (ev.shiftKey) return true

      // Accumulate wheel delta to avoid spamming on trackpads
      const STEP = 30
      wheelAccumRef.current += ev.deltaY

      // Cell position under the pointer for the SGR mouse event. Apps that own
      // the mouse (e.g. Claude Code's fullscreen renderer) may only scroll the
      // widget under the cursor, so a fixed mid-screen guess can silently miss.
      const { col, row } = wheelEventToCell(ev, container, terminal.cols, terminal.rows)

      let scrolledUp = false
      let didScroll = false
      while (Math.abs(wheelAccumRef.current) >= STEP) {
        didScroll = true
        const down = wheelAccumRef.current > 0
        wheelAccumRef.current += down ? -STEP : STEP

        // SGR mouse wheel: button 64 = scroll up, 65 = scroll down
        const button = down ? 65 : 64
        if (!down) scrolledUp = true
        pendingWheelRef.current += `\x1b[<${button};${col};${row}M`
      }
      // Coalesce a swipe's steps into one message per frame: tmux (or an app
      // that owns the mouse, like Claude Code) then reads them in one go and
      // redraws once, instead of queueing a full redraw + round trip per step.
      if (didScroll && wheelFlushTimerRef.current === null) {
        wheelFlushTimerRef.current = window.setTimeout(() => {
          wheelFlushTimerRef.current = null
          const data = pendingWheelRef.current
          pendingWheelRef.current = ''
          if (data && readySessionRef.current === attached) {
            wheelLatencyProbeRef.current?.noteInput()
            sendMessageRef.current({ type: 'terminal-input', sessionId: attached, data })
          }
        }, WHEEL_COALESCE_MS)
      }

      // Optimistically show button when scrolling up
      if (scrolledUp && !appMouseRef.current) {
        setTmuxCopyMode(true)
      }
      // Request actual copy-mode status while scrolling, not after it stops.
      if (didScroll && !appMouseRef.current) {
        requestCopyModeCheck()
      }
      return false // We handled it, prevent xterm local scroll
    })

    terminalRef.current = terminal
    fitAddonRef.current = fitAddon

    return () => {
      // Cancel any pending async operations (font loading)
      cancelled = true
      // Clean up link handling state
      if (linkOpenedResetTimer) clearTimeout(linkOpenedResetTimer)
      hoveredLinkUrl = null
      hoveredFilePath = null
      // Remove link mousedown handler
      container.removeEventListener('mousedown', handleLinkMouseDown, true)
      // Remove paste intercept handler
      container.removeEventListener('paste', handlePaste, true)
      if (pasteTimeoutId !== null) {
        clearTimeout(pasteTimeoutId)
        pasteTimeoutId = null
      }
      pasteResolver = null
      // Remove tooltip element
      if (linkTooltipRef.current) {
        linkTooltipRef.current.remove()
        linkTooltipRef.current = null
      }
      if (urlLinkProviderRef.current) {
        try {
          urlLinkProviderRef.current.dispose()
        } catch {
          // Ignore
        }
        urlLinkProviderRef.current = null
      }
      if (filePathLinkProviderRef.current) {
        try {
          filePathLinkProviderRef.current.dispose()
        } catch {
          // Ignore
        }
        filePathLinkProviderRef.current = null
      }
      if (webglAddonRef.current) {
        try {
          webglAddonRef.current.dispose()
        } catch {
          // Ignore
        }
        webglAddonRef.current = null
      }
      try {
        terminal.dispose()
      } catch {
        // Ignore
      }
      if (container) {
        container.innerHTML = ''
      }
      terminalRef.current = null
      setTerminalOpened(false)
      fitAddonRef.current = null
      searchAddonRef.current = null
      serializeAddonRef.current = null
      progressAddonRef.current = null
      if (fitTimer.current) {
        window.clearTimeout(fitTimer.current)
      }
      if (copyModeCheckTimer.current !== null) {
        window.clearTimeout(copyModeCheckTimer.current)
      }
    }
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [enabled, fitAndResize])

  // Update theme
  useEffect(() => {
    if (terminalRef.current) {
      terminalRef.current.options.theme = theme
    }
  }, [theme])

  // Update font size, lineHeight, letterSpacing, and fontFamily (maintaining integer cell height)
  useEffect(() => {
    const terminal = terminalRef.current
    const fitAddon = fitAddonRef.current
    if (terminal && fitAddon) {
      terminal.options.fontFamily = fontFamily
      terminal.options.fontSize = fontSize
      // Recalculate lineHeight for integer cell height
      terminal.options.lineHeight = Math.round(fontSize * lineHeight) / fontSize
      terminal.options.letterSpacing = letterSpacing
      fitWithoutGhostRow(terminal, fitAddon)
      // Notify server of new dimensions
      const attached = attachedSessionRef.current
      if (attached) {
        sendMessageRef.current({
          type: 'terminal-resize',
          sessionId: attached,
          cols: terminal.cols,
          rows: terminal.rows,
        })
      }
    }
  }, [fontSize, lineHeight, letterSpacing, fontFamily])

  // Handle WebGL toggle at runtime
  useEffect(() => {
    const terminal = terminalRef.current
    if (!terminal) return

    const wasEnabled = useWebGLRef.current
    useWebGLRef.current = useWebGL

    // Skip on first render (initialization handles it)
    if (wasEnabled === useWebGL) return

    if (useWebGL) {
      // Enable WebGL
      if (!webglAddonRef.current) {
        try {
          const webglAddon = new WebglAddon()
          webglAddon.onContextLoss(() => {
            try { webglAddon.dispose() } catch { /* ignore */ }
            webglAddonRef.current = null
          })
          terminal.loadAddon(webglAddon)
          webglAddonRef.current = webglAddon
        } catch {
          // WebGL addon is optional
        }
      }
    } else {
      // Disable WebGL - dispose addon to fall back to canvas
      if (webglAddonRef.current) {
        try {
          webglAddonRef.current.dispose()
        } catch {
          // Ignore disposal errors
        }
        webglAddonRef.current = null
      }
    }
  }, [useWebGL])

  // Revoke input synchronously when selection or connection intent changes.
  // The full attach routine remains passive because xterm is initialized in a
  // passive effect, but this layout effect closes the old-pane input window
  // before the browser can deliver another user event.
  useLayoutEffect(() => {
    if (
      readySessionRef.current !== sessionId ||
      !allowAttach ||
      connectionStatus !== 'connected' ||
      (attachedConnectionEpochRef.current >= 0 &&
        attachedConnectionEpochRef.current !== connectionEpoch)
    ) {
      readySessionRef.current = null
      if (sessionId && allowAttach && connectionStatus === 'connected') {
        setIsSwitching(true)
      }
    }
  }, [sessionId, allowAttach, connectionStatus, connectionEpoch])

  // Handle session changes and websocket reconnects - attach/detach.
  // Runs only on an opened terminal, so the attach carries its fitted size.
  useEffect(() => {
    const terminal = terminalRef.current
    if (!terminal || !terminalOpened) return

    const prevAttached = attachedSessionRef.current
    const prevTarget = attachedTargetRef.current
    // Deselecting forgets the session, so selecting it again counts as a switch.
    if (!sessionId) lastAttachedSessionRef.current = null

    if (!allowAttach) {
      readySessionRef.current = null
      if (attachDebounceRef.current !== null) {
        window.clearTimeout(attachDebounceRef.current)
        attachDebounceRef.current = null
      }
      if (prevAttached) {
        sendMessageRef.current({ type: 'terminal-detach', sessionId: prevAttached })
        attachedSessionRef.current = null
        attachedTargetRef.current = null
        attachedConnectionEpochRef.current = -1
        focusAfterAttachSessionRef.current = null
        setTmuxCopyMode(false)
      }
      terminal.reset()
      needsResetRef.current = false
      setIsSwitching(false)
      return
    }

    // Reattach when websocket comes back: server-side ws.currentSessionId is
    // cleared on disconnect, so input is ignored until a fresh terminal-attach.
    if (connectionStatus !== 'connected') {
      readySessionRef.current = null
      if (attachDebounceRef.current !== null) {
        window.clearTimeout(attachDebounceRef.current)
        attachDebounceRef.current = null
      }
      if (prevAttached) {
        clientLog('terminal_detach_on_disconnect', { connectionStatus, prevAttached })
        attachedSessionRef.current = null
        attachedTargetRef.current = null
        attachedConnectionEpochRef.current = -1
        focusAfterAttachSessionRef.current = null
        setTmuxCopyMode(false)
      }
      // Server state may have changed — all snapshots are potentially stale
      clearSnapshotCache()
      needsResetRef.current = false
      setIsSwitching(false)
      return
    }

    // Detach from previous session first
    if (prevAttached && prevAttached !== sessionId) {
      readySessionRef.current = null
      // Capture terminal snapshot before detach for instant restore on switch-back
      try {
        const serialized = serializeAddonRef.current?.serialize()
        if (serialized) {
          snapshotCache.set(prevAttached, serialized)
          // Evict oldest entry if over limit
          if (snapshotCache.size > MAX_SNAPSHOT_ENTRIES) {
            const oldest = snapshotCache.keys().next().value
            if (oldest) snapshotCache.delete(oldest)
          }
        }
      } catch {
        // serialize() can fail on a disposed terminal — ignore
      }
      sendMessageRef.current({ type: 'terminal-detach', sessionId: prevAttached })
      attachedSessionRef.current = null
      attachedTargetRef.current = null
      attachedConnectionEpochRef.current = -1
      focusAfterAttachSessionRef.current = null
      // Reset copy-mode state - each session has its own scroll position
      setTmuxCopyMode(false)
    }

    // Attach to new session
    const attachedEpoch = attachedConnectionEpochRef.current
    const needsReattachForConnection = connectionEpoch !== attachedEpoch

    if (sessionId && (sessionId !== prevAttached || tmuxTarget !== prevTarget || needsReattachForConnection)) {
      clientLog('terminal_attach', {
        sessionId,
        tmuxTarget,
        prevAttached,
        prevTarget,
        connectionStatus,
        connectionEpoch,
        attachedEpoch,
      })
      const switchStart = performance.now()

      // Defer reset until history arrives (no blank flash).
      // Drain stale output buffer first — prevents old session's data
      // from consuming the one-shot reset meant for new session's history.
      outputBufferRef.current = []
      if (idleTimerRef.current !== null) {
        window.clearTimeout(idleTimerRef.current)
        idleTimerRef.current = null
      }
      if (maxTimerRef.current !== null) {
        window.clearTimeout(maxTimerRef.current)
        maxTimerRef.current = null
      }
      needsResetRef.current = true
      setIsSwitching(true)
      if (prevAttached !== null) {
        readySessionRef.current = null
      }

      // Instantly show cached snapshot for the target session (if available)
      const cached = snapshotCache.get(sessionId)
      if (cached) {
        terminal.reset()
        terminal.write(cached)
        // needsResetRef stays true — live history will replace the snapshot
      }

      // Fit terminal first to get accurate dimensions
      const fitAddon = fitAddonRef.current
      if (fitAddon) {
        fitWithoutGhostRow(terminal, fitAddon)
      }
      const fitDone = performance.now()

      // Mark refs before sending so the output subscriber can match
      // incoming messages to the correct session. Input is naturally suppressed
      // because terminal-input uses attachedSessionRef which won't reach the
      // server until ws.data.currentSessionId is set by the server's handler.
      attachedSessionRef.current = sessionId
      attachedTargetRef.current = tmuxTarget ?? null
      attachedConnectionEpochRef.current = connectionEpoch
      // Reconnects and tmux re-targets re-attach the same session; only a new
      // session (including the first attach) earns focus once it is ready.
      if (sessionId !== lastAttachedSessionRef.current) {
        focusAfterAttachSessionRef.current = sessionId
      }
      lastAttachedSessionRef.current = sessionId

      // Store the start time so the output subscriber can measure end-to-end
      switchStartRef.current = switchStart

      // Cancel any pending attach from a rapid epoch change
      if (attachDebounceRef.current !== null) {
        window.clearTimeout(attachDebounceRef.current)
        attachDebounceRef.current = null
      }

      // Size is read when the message goes out, not when it is scheduled, so a
      // refit in between is not lost.
      const sendAttach = () => {
        sendMessageRef.current({
          type: 'terminal-attach',
          sessionId,
          tmuxTarget: tmuxTarget ?? undefined,
          cols: terminal.cols,
          rows: terminal.rows,
        })
        sendMessageRef.current({ type: 'tmux-check-copy-mode', sessionId })
      }

      const isSessionSwitch = prevAttached !== null && prevAttached !== sessionId

      // Session switch (e.g. after kill): use microtask so the message is sent
      // after the current React commit phase but before the browser yields to
      // new tasks — cannot be cancelled by effect cleanup unlike setTimeout.
      // Reconnection / epoch change: use 50ms debounce to deduplicate rapid
      // re-attaches from rapid epoch changes.
      if (isSessionSwitch) {
        const attachTarget = sessionId
        queueMicrotask(() => {
          // Guard: skip if a newer switch already changed the target
          if (attachedSessionRef.current !== attachTarget) return
          sendAttach()
        })
      } else {
        attachDebounceRef.current = window.setTimeout(() => {
          attachDebounceRef.current = null
          sendAttach()
        }, 50)
      }

      clientLog('switch_attach_sent', {
        sessionId,
        fitMs: Math.round(fitDone - switchStart),
        totalMs: Math.round(performance.now() - switchStart),
        from: prevAttached ?? null,
        immediate: isSessionSwitch,
      })
    }

    // No attach needed — already attached to this session+target
    if (
      sessionId &&
      sessionId === prevAttached &&
      tmuxTarget === prevTarget &&
      !needsReattachForConnection
    ) {
      clientLog('terminal_attach_skip', {
        sessionId,
        prevAttached,
        connectionStatus,
        connectionEpoch,
        attachedEpoch,
      })
    }
    // Handle deselection — cancel any pending debounced attach
    if (!sessionId && prevAttached) {
      if (attachDebounceRef.current !== null) {
        window.clearTimeout(attachDebounceRef.current)
        attachDebounceRef.current = null
      }
      attachedSessionRef.current = null
      attachedTargetRef.current = null
      attachedConnectionEpochRef.current = -1
      focusAfterAttachSessionRef.current = null
      readySessionRef.current = null
    }

    // Cancel pending debounced attach on effect re-run or unmount. The refs
    // already claim it was sent, so forget the epoch: the re-run attaches again.
    return () => {
      if (attachDebounceRef.current !== null) {
        clientLog('attach_debounce_cancelled', {
          sessionId,
          attachedSession: attachedSessionRef.current,
        }, 'info')
        window.clearTimeout(attachDebounceRef.current)
        attachDebounceRef.current = null
        attachedConnectionEpochRef.current = -1
      }
    }
  }, [sessionId, tmuxTarget, allowAttach, connectionStatus, connectionEpoch, terminalOpened, checkScrollPosition, setTmuxCopyMode])

  // Subscribe to terminal output with idle-based buffering
  // Batches chunks until the stream goes idle to avoid splitting escape sequences
  useEffect(() => {
    const probe = inputLatencyProbeRef.current!
    const wheelProbe = wheelLatencyProbeRef.current!
    let pendingEchoSample: number | null = null
    let pendingWheelSample: number | null = null

    const flush = () => {
      if (idleTimerRef.current !== null) {
        window.clearTimeout(idleTimerRef.current)
        idleTimerRef.current = null
      }
      if (maxTimerRef.current !== null) {
        window.clearTimeout(maxTimerRef.current)
        maxTimerRef.current = null
      }

      const terminal = terminalRef.current
      const chunks = outputBufferRef.current
      if (!terminal || chunks.length === 0) return

      outputBufferRef.current = []
      const rawData = chunks.join('')
      // When the in-pane app doesn't own the mouse (e.g. inline Agy or a plain shell),
      // tmux with `mouse on` still emits ?1000h/?1006h on attach and repaint, which
      // hijacks drag-selection in xterm.js into no-op tmux events until scroll-up.
      // Keep local xterm.js drag-selection active while wheel events continue to go
      // through attachCustomWheelEventHandler.
      const data =
        hasCopyModeStatusRef.current &&
        !appMouseRef.current &&
        MOUSE_TRACKING_ENABLE_PATTERN.test(rawData)
          ? rawData + DISABLE_MOUSE_TRACKING
          : rawData

      // Atomically swap: reset + write in same JS task = one rAF frame, no blank
      if (needsResetRef.current) {
        terminal.reset()
        needsResetRef.current = false
      }

      const writeStart = performance.now()
      const dataLen = data.length
      const echoSample = pendingEchoSample
      pendingEchoSample = null
      const wheelSample = pendingWheelSample
      pendingWheelSample = null

      terminal.write(data, () => {
        probe.noteWritten(echoSample)
        wheelProbe.noteWritten(wheelSample)
        if (echoSample !== null || wheelSample !== null) {
          window.requestAnimationFrame?.(() => {
            probe.notePainted(echoSample)
            wheelProbe.notePainted(wheelSample)
          })
        }
        const context = { sessionId: attachedSessionRef.current, agentType: agentTypeRef.current ?? null, platform: navigator.platform }
        const latency = probe.takeSummaryIfDue(INPUT_LATENCY_REPORT_MS)
        if (latency) clientLog('input_echo_latency', { ...context, ...latency }, 'info')
        const wheelLatency = wheelProbe.takeSummaryIfDue(INPUT_LATENCY_REPORT_MS)
        if (wheelLatency) clientLog('wheel_latency', { ...context, ...wheelLatency }, 'info')
        const writeMs = Math.round(performance.now() - writeStart)
        // Log slow writes (>50ms) to catch render bottlenecks
        if (writeMs > 50) {
          clientLog('switch_write_slow', {
            sessionId: attachedSessionRef.current,
            writeMs,
            bytes: dataLen,
          })
        }
        if (isiOS && writeMs > 50) {
          clientLog('ios_write_slow', {
            sessionId: attachedSessionRef.current,
            writeMs,
            bytes: dataLen,
          })
        }
        checkScrollPosition()
      })
    }

    const scheduleFlush = () => {
      // Reset idle timer on each new chunk
      if (idleTimerRef.current !== null) {
        window.clearTimeout(idleTimerRef.current)
      }
      idleTimerRef.current = window.setTimeout(flush, IDLE_FLUSH_MS)

      // Start max timer if not already running
      if (maxTimerRef.current === null) {
        maxTimerRef.current = window.setTimeout(flush, MAX_FLUSH_MS)
      }
    }

    const unsubscribe = subscribe((message) => {
      const attachedSession = attachedSessionRef.current

      if (message.type === 'terminal-debug-dump-request') {
        const terminal = terminalRef.current
        if (!terminal) return
        flush()
        // Wait for xterm to parse everything already received.
        terminal.write('', () => {
          const buffer = terminal.buffer.active
          const rows: string[] = []
          for (let y = 0; y < terminal.rows; y++) {
            rows.push(buffer.getLine(buffer.viewportY + y)?.translateToString(true) ?? '')
          }
          sendMessageRef.current({
            type: 'terminal-debug-dump',
            sessionId: attachedSessionRef.current,
            rows,
            cols: terminal.cols,
            cursorX: buffer.cursorX,
            cursorY: buffer.cursorY,
            bufferType: buffer.type,
            webgl: webglAddonRef.current !== null,
          })
        })
        return
      }

      // Log dropped terminal-output to diagnose missing history after kill
      if (
        message.type === 'terminal-output' &&
        (!attachedSession || message.sessionId !== attachedSession)
      ) {
        clientLog('terminal_output_dropped', {
          messageSessionId: message.sessionId,
          attachedSession,
          bytes: message.data.length,
          hasSwitchStart: switchStartRef.current !== null,
        }, 'info')
      }

      if (
        message.type === 'terminal-output' &&
        attachedSession &&
        message.sessionId === attachedSession
      ) {
        // Log time from attach-send to first output (server roundtrip)
        const switchStart = switchStartRef.current
        if (switchStart) {
          clientLog('switch_first_output', {
            sessionId: message.sessionId,
            serverRoundtripMs: Math.round(performance.now() - switchStart),
            bytes: message.data.length,
            parseMs: (message as ServerMessageWithDiagnostics)._parseMs ?? -1,
            rawLength: (message as ServerMessageWithDiagnostics)._rawLength ?? -1,
          })
          // Clear so we only log for the first output after a switch
          switchStartRef.current = null
        }

        const echoSample = probe.noteOutput()
        if (echoSample !== null) pendingEchoSample = echoSample
        const wheelSample = wheelProbe.noteOutput()
        if (wheelSample !== null) pendingWheelSample = wheelSample
        outputBufferRef.current.push(
          isiOS ? forceTextPresentation(message.data) : message.data
        )
        scheduleFlush()
        // No copy-mode query per output burst or on a timer: each one spawns a
        // tmux client on the server (50-80ms on a loaded host). The state only
        // changes through our own actions, so attach and scroll gestures query
        // it; tmux itself routes wheel input to apps that own the mouse.
      }

      if (
        message.type === 'terminal-ready' &&
        attachedSession &&
        message.sessionId === attachedSession
      ) {
        readySessionRef.current = message.sessionId
        // If output is buffered but unflushed, flush now so reset+write
        // stay atomic (avoids blank flash from resetting before flush fires).
        // If no output arrived at all (empty pane or server dedup), reset
        // to clear stale content from the previous session.
        if (needsResetRef.current && outputBufferRef.current.length > 0) {
          flush()
        } else if (needsResetRef.current) {
          terminalRef.current?.reset()
          needsResetRef.current = false
        }
        setIsSwitching(false)

        const readySwitchStart = switchStartRef.current
        // switchStartRef may already be cleared by terminal-output above; only log if still set
        if (readySwitchStart) {
          clientLog('switch_ready', {
            sessionId: message.sessionId,
            totalMs: Math.round(performance.now() - readySwitchStart),
          })
          switchStartRef.current = null
        }

        if (focusAfterAttachSessionRef.current === message.sessionId) {
          focusAfterAttachSessionRef.current = null
          // Read at ready time: a pane selected after attaching may take focus,
          // one deselected meanwhile must not.
          if (focusOnAttachRef.current) terminalRef.current?.focus()
        }

        // Force iOS compositor repaint after reconnect data delivery.
        // The visibilitychange repaint fires early and may only show stale
        // content; this second repaint catches the fresh data from reconnect.
        // Flush pending output first so the repaint captures fresh data.
        // Uses shared scheduleIosRepaint so it coalesces with any pending
        // visibility-triggered repaint (no double-flicker).
        if (isiOS) {
          flush()
          scheduleIosRepaint(50, 'terminal-ready')
        }
      }

      // Clear switching state on terminal-error so spinner doesn't get stuck
      if (
        message.type === 'terminal-error' &&
        attachedSession &&
        (!message.sessionId || message.sessionId === attachedSession)
      ) {
        readySessionRef.current = null
        needsResetRef.current = false
        setIsSwitching(false)
      }

      // Handle tmux copy-mode status response
      if (
        message.type === 'tmux-copy-mode-status' &&
        attachedSession &&
        message.sessionId === attachedSession
      ) {
        copyModeCheckInFlight.current = false
        if (copyModeCheckAgain.current) {
          copyModeCheckAgain.current = false
          requestCopyModeCheck()
        }
        if (message.historySize !== undefined && message.paneHeight !== undefined) {
          setScrollback({
            sessionId: message.sessionId,
            historySize: message.historySize,
            scrollPosition: message.inCopyMode ? (message.scrollPosition ?? 0) : 0,
            paneHeight: Math.max(1, message.paneHeight),
            // The scrollbar follows the pane's app even while tmux copy-mode is on top.
            appMouse: message.appMouse === true,
            inCopyMode: message.inCopyMode,
          })
        }
        const nextAppMouse = message.appMouse === true && !message.inCopyMode
        const wasAppMouse = appMouseRef.current
        const hadStatus = hasCopyModeStatusRef.current
        hasCopyModeStatusRef.current = true
        appMouseRef.current = nextAppMouse
        altScreenRef.current = message.altScreen === true

        if (!wasAppMouse && nextAppMouse) {
          terminalRef.current?.write(ENABLE_MOUSE_TRACKING)
        } else if (!nextAppMouse && (wasAppMouse || !hadStatus) && !message.inCopyMode) {
          // App doesn't request mouse tracking: disable tmux's client mouse reporting
          // so drag-selection works immediately without scrolling into copy-mode first.
          terminalRef.current?.write(DISABLE_MOUSE_TRACKING)
        }

        setTmuxCopyMode(message.inCopyMode)
      }
    })

    return () => {
      unsubscribe()
      // Flush any remaining buffer on cleanup
      flush()
      cancelIosRepaint()
    }
  }, [subscribe, checkScrollPosition, setTmuxCopyMode, offerClipboardCopy, requestCopyModeCheck])

  // Handle resize - with longer debounce to prevent flickering
  useEffect(() => {
    const container = containerRef.current
    const terminal = terminalRef.current
    const fitAddon = fitAddonRef.current

    if (!container || !terminal || !fitAddon) return

    const handleResize = () => {
      if (resizeTimer.current) {
        window.clearTimeout(resizeTimer.current)
      }

      // Longer debounce to prevent rapid resize events
      resizeTimer.current = window.setTimeout(() => {
        fitAndResize()
      }, 150)
    }

    const observer = new ResizeObserver(handleResize)
    observer.observe(container)

    // Initial fit
    handleResize()

    return () => {
      observer.disconnect()
      if (resizeTimer.current) {
        window.clearTimeout(resizeTimer.current)
      }
    }
  }, [])

  // Force iOS compositor repaint on visibility resume.
  // iOS WKWebView shows a stale cached snapshot after background/foreground.
  // Uses shared scheduleIosRepaint/cancelIosRepaint so the visibility and
  // terminal-ready repaint paths can't interfere with each other.
  //
  // Also recreate WebGL context — iOS can silently kill it during background.
  useEffect(() => {
    if (typeof document === 'undefined' || typeof document.addEventListener !== 'function') return

    // Log visibility changes unconditionally for diagnostics
    const handleVisibilityDiag = () => {
      if (document.visibilityState !== 'hidden') {
        clientLog('terminal_visibility_resume', {
          isiOS,
          hasWebGL: !!webglAddonRef.current,
          useWebGL: useWebGLRef.current,
          hasTerminal: !!terminalRef.current,
          bufferLines: terminalRef.current?.buffer.active.length ?? 0,
          sessionId: attachedSessionRef.current,
        }, 'info')
      }
    }
    document.addEventListener('visibilitychange', handleVisibilityDiag)

    if (!isiOS) {
      return () => {
        document.removeEventListener('visibilitychange', handleVisibilityDiag)
      }
    }

    // iOS can silently kill the WebGL context during background without
    // firing onContextLoss. Force-recreate the addon to get a fresh context.
    // Without this, xterm renders through a dead WebGL context → blank screen.
    // Called from multiple resume handlers because iOS doesn't reliably fire
    // visibilitychange (WebKit #202399) — focus is often the only event.
    const recreateWebGLIfNeeded = (trigger: string) => {
      const terminal = terminalRef.current
      if (terminal && webglAddonRef.current && useWebGLRef.current) {
        try {
          webglAddonRef.current.dispose()
        } catch { /* ignore */ }
        webglAddonRef.current = null
        try {
          const webglAddon = new WebglAddon()
          webglAddon.onContextLoss(() => {
            clientLog('webgl_context_loss', { sessionId: attachedSessionRef.current }, 'info')
            try { webglAddon.dispose() } catch { /* ignore */ }
            webglAddonRef.current = null
          })
          terminal.loadAddon(webglAddon)
          webglAddonRef.current = webglAddon
          clientLog('ios_webgl_recreated', { trigger }, 'info')
        } catch {
          clientLog('ios_webgl_recreate_failed', { trigger }, 'info')
        }
      }
    }

    const handleVisibility = () => {
      // Skip hidden transitions. Don't require 'visible' specifically —
      // visibilityState can be wrong in iOS PWA standalone (WebKit #202399).
      if (document.visibilityState === 'hidden') return
      recreateWebGLIfNeeded('visibilitychange')
      scheduleIosRepaint(200, 'visibilitychange')
    }

    const handlePageShow = (e: PageTransitionEvent) => {
      // pageshow fires on BFCache/freeze restore — more reliable than
      // visibilitychange in iOS PWA standalone mode.
      if (!e.persisted) return
      recreateWebGLIfNeeded('pageshow')
      scheduleIosRepaint(200, 'pageshow')
    }

    const handleFocus = () => {
      // Fallback: window 'focus' reliably fires when an iOS PWA returns
      // to the foreground, even when visibilitychange doesn't fire
      // (WebKit #202399) and the WebSocket stays alive (no reconnect).
      recreateWebGLIfNeeded('focus')
      scheduleIosRepaint(200, 'focus')
    }

    document.addEventListener('visibilitychange', handleVisibility)
    window.addEventListener('pageshow', handlePageShow)
    window.addEventListener('focus', handleFocus)
    return () => {
      document.removeEventListener('visibilitychange', handleVisibilityDiag)
      document.removeEventListener('visibilitychange', handleVisibility)
      window.removeEventListener('pageshow', handlePageShow)
      window.removeEventListener('focus', handleFocus)
      cancelIosRepaint()
    }
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [])

  const isInputReady =
    !!sessionId &&
    allowAttach &&
    connectionStatus === 'connected' &&
    readySessionRef.current === sessionId

  return {
    containerRef,
    terminalRef,
    searchAddonRef,
    serializeAddonRef,
    progressAddonRef,
    inTmuxCopyModeRef,
    isTmuxCopyMode,
    scrollback: scrollback.sessionId === sessionId ? scrollback : { historySize: 0, scrollPosition: 0, paneHeight: 24, appMouse: false, inCopyMode: false },
    appMouseRef,
    setTmuxCopyMode,
    isSwitching,
    isInputReady,
    pendingClipboardOffer,
    copyPendingClipboardOffer,
    dismissPendingClipboardOffer,
  }
}
