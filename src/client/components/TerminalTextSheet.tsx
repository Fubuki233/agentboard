/**
 * TerminalTextSheet - Full-screen, natively selectable text view of the terminal.
 * Touch devices cannot drag-select inside the xterm canvas (touches scroll tmux
 * or go to the app), so this sheet renders a plain-text snapshot where the OS
 * long-press selection and copy menu work, plus a one-tap "Copy all".
 */

import { useCallback, useEffect, useRef, useState } from 'react'
import { XCloseIcon } from '@untitledui-icons/react/line'
import Copy01Icon from '@untitledui-icons/react/line/esm/Copy01Icon'
import { copyText } from '../utils/copyText'
import { useEscapeToClose } from '../hooks/useEscapeToClose'
import { useAppTranslation } from '../i18n/useAppTranslation'

interface TerminalTextSheetProps {
  text: string
  fontFamily?: string
  onClose: () => void
}

const COPIED_FEEDBACK_MS = 1500

export default function TerminalTextSheet({ text, fontFamily, onClose }: TerminalTextSheetProps) {
  const { t } = useAppTranslation()
  const bodyRef = useRef<HTMLDivElement>(null)
  const [copied, setCopied] = useState(false)

  useEscapeToClose(true, onClose)

  // Stay at the bottom, where the latest output is, including when the
  // scrollback capture replaces the initial on-screen snapshot.
  useEffect(() => {
    const body = bodyRef.current
    if (body) body.scrollTop = body.scrollHeight
  }, [text])

  useEffect(() => {
    if (!copied) return
    const timer = setTimeout(() => setCopied(false), COPIED_FEEDBACK_MS)
    return () => clearTimeout(timer)
  }, [copied])

  const handleCopyAll = useCallback(() => {
    copyText(text)
    setCopied(true)
  }, [text])

  return (
    <div
      role="dialog"
      aria-modal="true"
      aria-label={t('terminal.selectText')}
      className="fixed inset-0 z-50 flex flex-col bg-base"
      style={{ paddingTop: 'env(safe-area-inset-top)', paddingBottom: 'env(safe-area-inset-bottom)' }}
    >
      <div className="flex shrink-0 items-center gap-2 border-b border-border bg-elevated px-3 py-2">
        <div className="min-w-0 flex-1">
          <h3 className="truncate text-sm font-medium text-primary">{t('terminal.selectText')}</h3>
          <p className="truncate text-xs text-muted">{t('terminal.selectTextHelp')}</p>
        </div>
        <button
          type="button"
          onClick={handleCopyAll}
          className="flex h-9 shrink-0 items-center gap-1.5 rounded-md bg-accent px-3 text-sm font-medium text-accent-foreground active:scale-95 transition-transform"
        >
          <Copy01Icon width={16} height={16} />
          {copied ? t('header.copied') : t('terminal.copyAll')}
        </button>
        <button
          type="button"
          onClick={onClose}
          aria-label={t('common.close')}
          title={t('common.close')}
          className="flex size-9 shrink-0 items-center justify-center rounded-md border border-border text-secondary active:scale-95 transition-transform"
        >
          <XCloseIcon width={18} height={18} />
        </button>
      </div>
      <div ref={bodyRef} className="min-h-0 flex-1 overflow-auto overscroll-contain">
        <pre
          data-testid="terminal-text-sheet-body"
          className="m-0 whitespace-pre-wrap break-words p-3 text-[13px] leading-snug text-primary select-text"
          style={{ fontFamily, WebkitUserSelect: 'text', userSelect: 'text', WebkitTouchCallout: 'default' }}
        >
          {text || t('terminal.selectTextEmpty')}
        </pre>
      </div>
    </div>
  )
}
