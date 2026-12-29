/**
 * TerminalControls - On-screen control strip for mobile terminal interaction
 * Provides quick access to ESC, numbers (for Claude prompts), arrows, Enter, and Ctrl+C.
 * Phones get two rows of six keys with a wide Enter; tablets keep every key in one row.
 * Top row shows session switcher buttons to quickly jump between sessions
 */

import { useState, useRef, useEffect } from 'react'
import type { TouchEvent as ReactTouchEvent } from 'react'
import type { AgentType, Session } from '@shared/types'
import {
  Attachment01Icon,
  ClipboardIcon,
  CornerDownLeftIcon,
  DeleteIcon,
  Keyboard01Icon,
  TextInputIcon,
} from '@untitledui-icons/react/line'
import DPad from './DPad'
import NumPad from './NumPad'
import { TERMINAL_KEY_CLASS } from './terminalKeyClass'
import { isIOSDevice } from '../utils/device'
import { imagePathInput } from '../utils/paste'
import { useAppTranslation } from '../i18n/useAppTranslation'

interface SessionInfo {
  id: string
  name: string
  status: Session['status']
}

interface TerminalControlsProps {
  onSendKey: (key: string) => void
  /**
   * Deliver pasted text as an explicit paste (bracketed via tmux) instead of raw
   * keystrokes, so multi-line content isn't auto-submitted line-by-line. Falls
   * back to onSendKey when not provided.
   */
  onPasteText?: (text: string) => void
  disabled?: boolean
  sessions: SessionInfo[]
  currentSessionId: string | null
  /** Agent type of the attached session — controls image-paste delivery. */
  agentType?: AgentType
  onSelectSession: (sessionId: string) => void
  hideSessionSwitcher?: boolean
  onRefocus?: () => void
  isKeyboardVisible?: () => boolean
  onEnterTextMode?: () => void
  /** Open a natively selectable text view of the terminal (touch copy). */
  onSelectText?: () => void
  /** Upload images or files from the device and inject their paths into the terminal. */
  onUploadFiles?: (files: File[]) => Promise<void> | void
}

interface ControlKey {
  label: string | JSX.Element
  key: string
  ariaLabel?: string
}

// Keys before the numpad (Ctrl toggle handled separately)
const CONTROL_KEYS_LEFT: ControlKey[] = [
  { label: 'esc', key: '\x1b' },
  { label: 'tab', key: '\t' },
]

// Keys after the d-pad
const CONTROL_KEYS_RIGHT: ControlKey[] = [
  { label: <DeleteIcon width={20} height={20} />, key: '\x17', ariaLabel: 'Delete word' }, // Ctrl+W: delete word backward
  { label: <CornerDownLeftIcon width={20} height={20} />, key: '\r', ariaLabel: 'Enter' },
]

const ENTER_SPAN: Record<number, string> = { 2: 'col-span-2', 3: 'col-span-3', 4: 'col-span-4' }

function triggerHaptic() {
  if ('vibrate' in navigator) {
    navigator.vibrate(10)
  }
}

/**
 * Applies Ctrl modifier to a single character input.
 * Converts A-Z to Ctrl+A through Ctrl+Z (0x01-0x1A).
 * Other characters pass through unchanged.
 */
function applyCtrlModifier(
  input: string,
  ctrlActive: boolean
): { output: string; consumeCtrl: boolean } {
  if (!ctrlActive || input.length !== 1) {
    return { output: input, consumeCtrl: false }
  }
  const code = input.toUpperCase().charCodeAt(0)
  if (code >= 65 && code <= 90) {
    return { output: String.fromCharCode(code - 64), consumeCtrl: true }
  }
  // Non-letter characters pass through unchanged but consume ctrl
  return { output: input, consumeCtrl: true }
}

const statusDot: Record<Session['status'], string> = {
  working: 'bg-working',
  waiting: 'bg-waiting',
  permission: 'bg-approval',
  unknown: 'bg-muted',
}

/**
 * Uploads a clipboard image to the server. Returns the stored file path, or
 * the failure message (e.g. the server's "Image too large" / "Unsupported
 * image type") so callers can show it instead of dropping the paste silently.
 */
async function uploadPasteImage(
  blob: Blob,
  filename: string
): Promise<{ path: string } | { error: string }> {
  try {
    const formData = new FormData()
    formData.append('image', blob, filename)
    const res = await fetch('/api/paste-image', { method: 'POST', body: formData })
    if (res.ok) {
      const { path } = (await res.json()) as { path: string }
      return { path }
    }
    let error = 'Image upload failed'
    try {
      const body = (await res.json()) as { error?: unknown }
      if (typeof body.error === 'string') error = body.error
    } catch {
      // non-JSON error response; keep the generic message
    }
    return { error }
  } catch {
    return { error: 'Image upload failed' }
  }
}

export default function TerminalControls({
  onSendKey,
  onPasteText,
  disabled = false,
  sessions,
  currentSessionId,
  agentType,
  onSelectSession,
  hideSessionSwitcher = false,
  onRefocus,
  isKeyboardVisible,
  onEnterTextMode,
  onSelectText,
  onUploadFiles,
}: TerminalControlsProps) {
  const { t } = useAppTranslation()
  const [showPasteInput, setShowPasteInput] = useState(false)
  const [pasteValue, setPasteValue] = useState('')
  const [pasteError, setPasteError] = useState<string | null>(null)
  const [isUploading, setIsUploading] = useState(false)
  const [isUploadingFiles, setIsUploadingFiles] = useState(false)
  const [ctrlActive, setCtrlActive] = useState(false)
  const pasteInputRef = useRef<HTMLTextAreaElement>(null)
  const pasteZoneRef = useRef<HTMLDivElement>(null)
  const lastTouchTimeRef = useRef(0)
  const controlsRef = useRef<HTMLDivElement>(null)

  useEffect(() => {
    if (showPasteInput && pasteInputRef.current) {
      pasteInputRef.current.focus()
    }
  }, [showPasteInput])

  useEffect(() => {
    const controls = controlsRef.current
    if (!controls) return

    const handleTouchStartCapture = (event: TouchEvent) => {
      if (disabled) return
      if (!controls.contains(event.target as Node)) return
      if ((event.target as HTMLElement | null)?.closest?.('[data-allow-native-touch="true"]')) return
      if (isKeyboardVisible?.()) {
        event.preventDefault()
      }
    }

    controls.addEventListener('touchstart', handleTouchStartCapture, {
      passive: false,
      capture: true,
    })

    return () => {
      controls.removeEventListener('touchstart', handleTouchStartCapture, {
        capture: true,
      })
    }
  }, [disabled, isKeyboardVisible])

  // Intercept keyboard input when ctrl is active to send control characters
  useEffect(() => {
    if (!ctrlActive || disabled || typeof document === 'undefined') return

    const handleKeyDown = (e: KeyboardEvent) => {
      const { output, consumeCtrl } = applyCtrlModifier(e.key, true)
      if (consumeCtrl) {
        e.preventDefault()
        e.stopPropagation()
        triggerHaptic()
        onSendKey(output)
        setCtrlActive(false)
      }
    }

    // Use capture phase to intercept before the terminal gets it
    document.addEventListener('keydown', handleKeyDown, { capture: true })
    return () => {
      document.removeEventListener('keydown', handleKeyDown, { capture: true })
    }
  }, [ctrlActive, disabled, onSendKey])

  // Handle paste events in the modal (for images via native paste gesture)
  useEffect(() => {
    if (!showPasteInput) return
    const zone = pasteZoneRef.current
    if (!zone) return

    const handlePaste = async (e: ClipboardEvent) => {
      const items = e.clipboardData?.items
      if (!items) return

      for (const item of items) {
        if (item.type.startsWith('image/')) {
          e.preventDefault()
          const blob = item.getAsFile()
          if (!blob) continue

          setIsUploading(true)
          setPasteError(null)
          try {
            const result = await uploadPasteImage(
              blob,
              `paste.${item.type.split('/')[1] || 'png'}`
            )
            if ('path' in result) {
              onSendKey(imagePathInput(result.path, agentType))
              setShowPasteInput(false)
              setPasteValue('')
              onRefocus?.()
            } else {
              setPasteError(result.error)
            }
          } finally {
            setIsUploading(false)
          }
          return
        }
      }
    }

    zone.addEventListener('paste', handlePaste)
    return () => zone.removeEventListener('paste', handlePaste)
  }, [showPasteInput, onSendKey, onRefocus, agentType])

  const handlePress = (key: string) => {
    if (disabled) return
    // Check if keyboard was visible before we do anything
    const wasKeyboardVisible = isKeyboardVisible?.() ?? false
    triggerHaptic()

    const { output, consumeCtrl } = applyCtrlModifier(key, ctrlActive)
    if (consumeCtrl) {
      setCtrlActive(false)
    }

    onSendKey(output)
    // Only refocus if keyboard was already visible (don't bring it up if it wasn't)
    if (wasKeyboardVisible) {
      onRefocus?.()
    }
  }

  const handleCtrlToggle = () => {
    if (disabled) return
    triggerHaptic()
    setCtrlActive(!ctrlActive)
  }

  // Wrapper for child components (NumPad, DPad) to apply Ctrl modifier
  const handleSendKeyWithCtrl = (key: string) => {
    const { output, consumeCtrl } = applyCtrlModifier(key, ctrlActive)
    if (consumeCtrl) {
      setCtrlActive(false)
    }
    onSendKey(output)
  }

  // Route pasted text through the explicit paste path (bracketed via tmux) so
  // multi-line content isn't auto-submitted line-by-line; fall back to raw keys.
  const sendPasteText = (text: string) => {
    if (onPasteText) {
      onPasteText(text)
    } else {
      onSendKey(text)
    }
  }

  const handlePasteButtonClick = async () => {
    if (disabled) return
    // Check if keyboard was visible before we do anything
    const wasKeyboardVisible = isKeyboardVisible?.() ?? false
    triggerHaptic()
    setPasteError(null)

    // Try Clipboard API with image support
    try {
      const items = await navigator.clipboard.read()
      for (const item of items) {
        // Check for image first
        const imageType = item.types.find((t) => t.startsWith('image/'))
        if (imageType) {
          const blob = await item.getType(imageType)
          const result = await uploadPasteImage(
            blob,
            `paste.${imageType.split('/')[1] || 'png'}`
          )
          if ('path' in result) {
            // Deliver the uploaded path so the agent attaches the image:
            // bracketed paste for Claude ([Image #N]), raw path for Codex.
            onSendKey(imagePathInput(result.path, agentType))
            if (wasKeyboardVisible) {
              onRefocus?.()
            }
            return
          }
          // Surface the failure in the paste modal instead of dropping the paste
          setPasteError(result.error)
          setShowPasteInput(true)
          setPasteValue('')
          return
        }

        // Check for text
        if (item.types.includes('text/plain')) {
          const blob = await item.getType('text/plain')
          const text = await blob.text()
          if (text) {
            sendPasteText(text)
            if (wasKeyboardVisible) {
              onRefocus?.()
            }
            return
          }
        }
      }
    } catch {
      // Clipboard API not available - try text fallback
      try {
        const text = await navigator.clipboard.readText()
        if (text) {
          sendPasteText(text)
          if (wasKeyboardVisible) {
            onRefocus?.()
          }
          return
        }
      } catch {
        // Fall through to manual paste input
      }
    }

    // Show paste input for manual paste on iOS
    setShowPasteInput(true)
    setPasteValue('')
  }

  const handlePasteSubmit = () => {
    if (pasteValue) {
      triggerHaptic()
      sendPasteText(pasteValue)
    }
    setShowPasteInput(false)
    setPasteValue('')
    setPasteError(null)
    onRefocus?.()
  }

  const handlePasteCancel = () => {
    setShowPasteInput(false)
    setPasteValue('')
    setPasteError(null)
    onRefocus?.()
  }

  const handleSessionSelect = (sessionId: string) => {
    triggerHaptic()
    onSelectSession(sessionId)
  }

  // Copying is harmless, so this stays available for read-only sessions too.
  const handleSelectText = () => {
    triggerHaptic()
    onSelectText?.()
  }

  const handleKeyboardPress = () => {
    if (disabled) return
    triggerHaptic()
    if (isKeyboardVisible?.()) {
      // Blur to hide keyboard
      if (document.activeElement instanceof HTMLElement) {
        document.activeElement.blur()
      }
    } else {
      onEnterTextMode?.()
    }
  }

  // On phones Enter closes the second row and takes what the other keys leave of it.
  const secondRowKeys = 2 + (onUploadFiles ? 1 : 0) + (onSelectText ? 1 : 0)
  const enterKeyClass = `order-last md:order-none md:col-span-1 !border-accent text-accent ${ENTER_SPAN[6 - secondRowKeys]}`

  // Only show session row if there are multiple sessions and not hidden
  const showSessionRow = sessions.length > 1 && !hideSessionSwitcher

  const handleTouchAction = (handler: () => void) => (e: ReactTouchEvent) => {
    if (disabled) return
    e.preventDefault()
    e.stopPropagation()
    lastTouchTimeRef.current = Date.now()
    handler()
  }

  const handleClickAction = (handler: () => void) => () => {
    if (disabled) return
    if (Date.now() - lastTouchTimeRef.current < 700) {
      return
    }
    handler()
  }

  return (
    <div
      ref={controlsRef}
      className={`terminal-controls flex w-full min-w-0 flex-col gap-[6px] border-t border-border bg-elevated p-[6px] ${isIOSDevice() ? '' : 'md:hidden'}`}
    >
      {/* Session switcher row */}
      {showSessionRow && (
        <div className="relative -mx-[6px]">
          {/* Left fade indicator */}
          <div className="absolute left-0 top-0 bottom-0 w-3 bg-gradient-to-r from-elevated to-transparent z-10 pointer-events-none" />
          {/* Right fade indicator */}
          <div className="absolute right-0 top-0 bottom-0 w-3 bg-gradient-to-l from-elevated to-transparent z-10 pointer-events-none" />
          <div
            className="mobile-scroll-x flex items-center gap-[6px] overflow-x-auto px-[6px] scrollbar-none snap-x snap-proximity"
          >
            {sessions.map((session, index) => {
              const isActive = session.id === currentSessionId
              return (
                <button
                  key={session.id}
                  type="button"
                  className={`
                    terminal-key flex items-center justify-center gap-1.5 shrink-0 snap-start
                    h-[44px] min-w-[44px] px-2.5 text-xs font-medium rounded-md
                    active:scale-95 transition-transform duration-75
                    select-none touch-manipulation
                    ${isActive
                      ? 'bg-accent/20 text-accent border border-accent/40'
                      : 'bg-surface border border-border text-secondary'}
                  `}
                  onClick={() => handleSessionSelect(session.id)}
                >
                  <span className={`w-1.5 h-1.5 rounded-full shrink-0 ${statusDot[session.status]}`} />
                  <span className="truncate">{index + 1}</span>
                </button>
              )
            })}
          </div>
        </div>
      )}
      {/* On tablets the keys share the row width, and it only scrolls where they would
          get narrower than 26px. */}
      <div
        className="mobile-scroll-x scrollbar-none grid grid-cols-6 items-center gap-[6px] overflow-x-auto md:grid-flow-col md:auto-cols-[minmax(26px,1fr)] md:grid-cols-none md:gap-[4px]"
        data-testid="terminal-shortcuts"
      >
        {/* Ctrl toggle */}
        <button
          type="button"
          className={`${TERMINAL_KEY_CLASS} ${ctrlActive ? '!border-accent/40 !bg-accent/20 text-accent' : 'text-secondary'} ${disabled ? 'opacity-50' : ''}`}
          onMouseDown={(e) => e.preventDefault()}
          onTouchStart={handleTouchAction(handleCtrlToggle)}
          onClick={handleClickAction(handleCtrlToggle)}
          disabled={disabled}
        >
          ctrl
        </button>
        {/* Left controls */}
        {CONTROL_KEYS_LEFT.map((control, i) => (
          <button
            key={`left-${i}`}
            type="button"
            className={`${TERMINAL_KEY_CLASS} text-secondary ${disabled ? 'opacity-50' : ''}`}
            onMouseDown={(e) => e.preventDefault()}
            onTouchStart={handleTouchAction(() => handlePress(control.key))}
            onClick={handleClickAction(() => handlePress(control.key))}
            disabled={disabled}
          >
            {control.label}
          </button>
        ))}

        {/* NumPad for number input */}
        <NumPad
          onSendKey={handleSendKeyWithCtrl}
          disabled={disabled}
          onRefocus={onRefocus}
          isKeyboardVisible={isKeyboardVisible}
        />

        {/* D-pad for arrow keys */}
        <DPad
          onSendKey={handleSendKeyWithCtrl}
          disabled={disabled}
          onRefocus={onRefocus}
          isKeyboardVisible={isKeyboardVisible}
        />

        {/* Right controls */}
        {CONTROL_KEYS_RIGHT.map((control, i) => (
          <button
            key={`right-${i}`}
            type="button"
            aria-label={control.ariaLabel === 'Delete word' ? t('terminal.deleteWord') : t('terminal.enter')}
            className={`${TERMINAL_KEY_CLASS} ${control.key === '\r' ? enterKeyClass : 'text-secondary'} ${disabled ? 'opacity-50' : ''}`}
            onMouseDown={(e) => e.preventDefault()}
            onTouchStart={handleTouchAction(() => handlePress(control.key))}
            onClick={handleClickAction(() => handlePress(control.key))}
            disabled={disabled}
          >
            {control.label}
          </button>
        ))}
        {/* Upload image or file button (native photo/file picker on mobile) */}
        {onUploadFiles && (
          <label
            data-testid="terminal-upload-button"
            data-allow-native-touch="true"
            aria-label="上传图片或文件"
            title="上传图片或文件"
            className={`${TERMINAL_KEY_CLASS} cursor-pointer ${isUploadingFiles ? '!border-accent/50 !bg-accent/15 animate-pulse text-accent' : 'text-secondary'} ${disabled || isUploadingFiles ? 'pointer-events-none opacity-50' : ''}`}
          >
            <input
              type="file"
              multiple
              disabled={disabled || isUploadingFiles}
              data-testid="terminal-file-input"
              data-allow-native-touch="true"
              className="sr-only"
              onChange={(event) => {
                const picked = Array.from(event.target.files ?? [])
                event.target.value = ''
                if (picked.length === 0 || isUploadingFiles) return
                triggerHaptic()
                setIsUploadingFiles(true)
                void Promise.resolve(onUploadFiles(picked)).finally(() => {
                  setIsUploadingFiles(false)
                })
              }}
            />
            <Attachment01Icon width={20} height={20} />
          </label>
        )}
        {/* Paste button */}
        <button
          type="button"
          aria-label={t('terminal.paste')}
          className={`${TERMINAL_KEY_CLASS} text-secondary ${disabled ? 'opacity-50' : ''}`}
          onMouseDown={(e) => e.preventDefault()}
          onTouchStart={handleTouchAction(() => { void handlePasteButtonClick() })}
          onClick={handleClickAction(() => { void handlePasteButtonClick() })}
          disabled={disabled}
        >
          <ClipboardIcon width={20} height={20} />
        </button>
        {/* Select text button - open a selectable text view for copying */}
        {onSelectText && (
          <button
            type="button"
            aria-label={t('terminal.selectText')}
            className={`${TERMINAL_KEY_CLASS} text-secondary`}
            onMouseDown={(e) => e.preventDefault()}
            onTouchStart={(e) => {
              e.preventDefault()
              e.stopPropagation()
              lastTouchTimeRef.current = Date.now()
              handleSelectText()
            }}
            onClick={() => {
              if (Date.now() - lastTouchTimeRef.current < 700) return
              handleSelectText()
            }}
          >
            <TextInputIcon width={20} height={20} />
          </button>
        )}
        {/* Keyboard button - enter text mode (exit copy-mode and show keyboard) */}
        <button
          type="button"
          aria-label={t('terminal.showKeyboard')}
          className={`${TERMINAL_KEY_CLASS} text-secondary ${disabled ? 'opacity-50' : ''}`}
          onMouseDown={(e) => e.preventDefault()}
          onTouchStart={handleTouchAction(handleKeyboardPress)}
          onClick={handleClickAction(handleKeyboardPress)}
          disabled={disabled}
        >
          <Keyboard01Icon width={20} height={20} />
        </button>
      </div>

      {/* Paste modal - shown when Clipboard API unavailable (iOS) */}
      {showPasteInput && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/50">
          <div
            ref={pasteZoneRef}
            className="mx-4 w-full max-w-sm rounded-lg border border-border bg-elevated p-4 shadow-xl"
          >
            <h3 className="text-base font-medium text-primary mb-1 text-balance">{t('terminal.paste')}</h3>
            <p className="text-xs text-muted mb-3 text-pretty">{t('terminal.pasteHelp')}</p>
            {isUploading ? (
              <div className="w-full h-11 flex items-center justify-center bg-surface border border-border rounded-md text-secondary">
                {t('terminal.uploadingImage')}
              </div>
            ) : (
              <textarea
                ref={pasteInputRef}
                value={pasteValue}
                onChange={(e) => setPasteValue(e.target.value)}
                onKeyDown={(e) => {
                  if (e.key === 'Escape') {
                    e.preventDefault()
                    handlePasteCancel()
                  }
                }}
                placeholder={t('terminal.pasteHere')}
                aria-label={t('terminal.pasteText')}
                rows={4}
                className="block w-full min-h-24 resize-y px-3 py-2 text-[16px] bg-surface border border-border rounded-md text-primary placeholder:text-muted outline-none focus:border-accent"
                style={{ fontSize: '16px' }}
              />
            )}
            {pasteError && (
              <p className="mt-2 text-xs text-danger" role="alert">
                {pasteError}
              </p>
            )}
            <div className="flex justify-end gap-2 mt-4">
              <button
                type="button"
                onClick={handlePasteCancel}
                className="px-4 py-2 text-sm font-medium text-secondary bg-surface border border-border rounded-md active:scale-95 transition-transform"
              >
                {t('common.cancel')}
              </button>
              <button
                type="button"
                onClick={handlePasteSubmit}
                disabled={isUploading}
                className="px-4 py-2 text-sm font-medium bg-accent text-accent-foreground rounded-md active:scale-95 transition-transform disabled:opacity-50"
              >
                {t('terminal.send')}
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  )
}
