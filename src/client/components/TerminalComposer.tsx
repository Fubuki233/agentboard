/**
 * TerminalComposer — WeChat-style message composer shared by web and mobile.
 */

import {
  forwardRef,
  useEffect,
  useImperativeHandle,
  useRef,
  useState,
  type ChangeEvent,
  type ClipboardEvent,
  type KeyboardEvent,
} from 'react'
import type { AgentAttachment, AgentType } from '@shared/types'
import CommandIcon from '@untitledui-icons/react/line/esm/CommandIcon'
import PaperclipIcon from '@untitledui-icons/react/line/esm/PaperclipIcon'
import PlusIcon from '@untitledui-icons/react/line/esm/PlusIcon'
import Send01Icon from '@untitledui-icons/react/line/esm/Send01Icon'
import StopCircleIcon from '@untitledui-icons/react/line/esm/StopCircleIcon'
import XCloseIcon from '@untitledui-icons/react/line/esm/XCloseIcon'
import { appPath } from '../lib/basePath'
import { useAppTranslation } from '../i18n/useAppTranslation'
import { getAgentLabel, getCommandModel } from '../utils/sessionModel'
import {
  getSlashCommandSuggestions,
  type SlashCommandSuggestion,
} from '../utils/slashCommands'

export interface TerminalComposerHandle {
  focus: () => boolean
  isFocused: () => boolean
}

interface UploadedAttachment extends AgentAttachment {
  name: string
  path: string
  size: number
  mediaType?: string
}

interface TerminalComposerProps {
  sessionId: string
  projectPath: string
  systemUser: string
  agentType?: AgentType
  command?: string
  model?: string
  disabled?: boolean
  submitDisabled?: boolean
  activeTurn?: boolean
  shortcutsOpen: boolean
  onShortcutsToggle: () => void
  onSendKey: (key: string) => void
  onSendMessage: (message: string, attachments: AgentAttachment[]) => void
  onStop?: () => void
  structuredAttachments?: boolean
}

const TERMINAL_CONTROL_KEYS: Record<string, string> = {
  c: '\x03',
  d: '\x04',
  l: '\x0c',
  r: '\x12',
  z: '\x1a',
  '[': '\x1b',
}

function joinProjectPath(projectPath: string, name: string): string {
  return `${projectPath.replace(/\/+$/, '')}/${name}`
}

async function responseMessage(response: Response, fallback: string): Promise<string> {
  try {
    const payload = await response.json() as { message?: unknown; error?: unknown }
    if (typeof payload.message === 'string') return payload.message
    if (typeof payload.error === 'string') return payload.error
  } catch {
    // Keep the localized fallback for an empty/non-JSON response.
  }
  return fallback
}

const TerminalComposer = forwardRef<TerminalComposerHandle, TerminalComposerProps>(
  function TerminalComposer({
    sessionId,
    projectPath,
    systemUser,
    agentType,
    command,
    model,
    disabled = false,
    submitDisabled = false,
    activeTurn = false,
    shortcutsOpen,
    onShortcutsToggle,
    onSendKey,
    onSendMessage,
    onStop,
    structuredAttachments = false,
  }, ref) {
    const { t, i18n } = useAppTranslation()
    const [value, setValue] = useState('')
    const [attachments, setAttachments] = useState<UploadedAttachment[]>([])
    const [uploading, setUploading] = useState(false)
    const [error, setError] = useState<string | null>(null)
    const [mobileActionsOpen, setMobileActionsOpen] = useState(false)
    const [selectedCommandIndex, setSelectedCommandIndex] = useState(0)
    const [commandMenuDismissed, setCommandMenuDismissed] = useState(false)
    const textareaRef = useRef<HTMLTextAreaElement>(null)
    const fileInputRef = useRef<HTMLInputElement>(null)
    const composingRef = useRef(false)

    const language = i18n.resolvedLanguage ?? i18n.language
    const commandSuggestions = getSlashCommandSuggestions(value, agentType, language)
    const commandMenuOpen = !commandMenuDismissed && commandSuggestions.length > 0

    useEffect(() => {
      setSelectedCommandIndex(0)
    }, [value, agentType])

    useImperativeHandle(ref, () => ({
      focus: () => {
        const textarea = textareaRef.current
        if (!textarea || typeof textarea.focus !== 'function') return false
        textarea.focus()
        return true
      },
      isFocused: () =>
        typeof document !== 'undefined' && document.activeElement === textareaRef.current,
    }), [])

    const resizeTextarea = (textarea: HTMLTextAreaElement) => {
      textarea.style.height = 'auto'
      textarea.style.height = `${Math.min(textarea.scrollHeight, 120)}px`
    }

    const uploadFiles = async (files: File[]) => {
      if (disabled || uploading || files.length === 0) return
      setUploading(true)
      setError(null)

      const uploaded: UploadedAttachment[] = []
      try {
        for (const file of files) {
          const form = new FormData()
          form.set('sessionId', sessionId)
          form.set('systemUser', systemUser)
          form.set('path', projectPath)
          form.set('file', file)
          const response = await fetch(appPath('/api/files/upload'), {
            method: 'POST',
            body: form,
          })
          if (!response.ok) {
            throw new Error(await responseMessage(response, t('terminal.fileUploadFailed')))
          }
          uploaded.push({
            name: file.name,
            path: joinProjectPath(projectPath, file.name),
            size: file.size,
            mediaType: file.type || undefined,
          })
        }
        setAttachments((current) => [...current, ...uploaded])
      } catch (uploadError) {
        setError(
          uploadError instanceof Error
            ? uploadError.message
            : t('terminal.fileUploadFailed')
        )
      } finally {
        setUploading(false)
      }
    }

    const handleFileChange = (event: ChangeEvent<HTMLInputElement>) => {
      const files = Array.from(event.target.files ?? [])
      event.target.value = ''
      setMobileActionsOpen(false)
      void uploadFiles(files)
    }

    const handlePaste = (event: ClipboardEvent<HTMLTextAreaElement>) => {
      const files = Array.from(event.clipboardData.files)
      if (files.length === 0) return
      event.preventDefault()
      void uploadFiles(files)
    }

    const submit = () => {
      if (disabled || submitDisabled || uploading || composingRef.current) return
      const text = value.trim()
      if (!text && attachments.length === 0) return

      const attachmentBlock = attachments
        .map((attachment) => `[${t('terminal.attachment')}: ${attachment.path}]`)
        .join('\n')
      onSendMessage(
        structuredAttachments
          ? text
          : [text, attachmentBlock].filter(Boolean).join('\n\n'),
        structuredAttachments ? attachments : []
      )
      setValue('')
      setAttachments([])
      setError(null)
      setCommandMenuDismissed(false)
      if (textareaRef.current) textareaRef.current.style.height = 'auto'
      textareaRef.current?.focus()
    }

    const completeSlashCommand = (suggestion: SlashCommandSuggestion) => {
      const nextValue = `${suggestion.command}${suggestion.argumentHint ? ' ' : ''}`
      setValue(nextValue)
      setCommandMenuDismissed(true)
      const focusCompletedCommand = () => {
        const textarea = textareaRef.current
        if (!textarea) return
        resizeTextarea(textarea)
        textarea.focus()
        textarea.setSelectionRange(nextValue.length, nextValue.length)
      }
      if (typeof requestAnimationFrame === 'function') {
        requestAnimationFrame(focusCompletedCommand)
      } else {
        setTimeout(focusCompletedCommand, 0)
      }
    }

    const handleKeyDown = (event: KeyboardEvent<HTMLTextAreaElement>) => {
      if (event.nativeEvent.isComposing || composingRef.current) {
        return
      }

      if (commandMenuOpen) {
        if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
          event.preventDefault()
          const direction = event.key === 'ArrowDown' ? 1 : -1
          setSelectedCommandIndex((current) =>
            (current + direction + commandSuggestions.length) % commandSuggestions.length
          )
          return
        }

        if (event.key === 'Tab') {
          event.preventDefault()
          completeSlashCommand(commandSuggestions[selectedCommandIndex] ?? commandSuggestions[0])
          return
        }

        if (event.key === 'Enter' && !event.shiftKey) {
          const selected = commandSuggestions[selectedCommandIndex] ?? commandSuggestions[0]
          if (value.trim() !== selected.command) {
            event.preventDefault()
            completeSlashCommand(selected)
            return
          }
        }

        if (event.key === 'Escape') {
          event.preventDefault()
          event.stopPropagation()
          setCommandMenuDismissed(true)
          return
        }
      }

      if (event.key === 'Escape') {
        event.preventDefault()
        event.stopPropagation()
        onSendKey('\x1b')
        return
      }

      if (event.ctrlKey && !event.metaKey && !event.altKey) {
        const controlKey = TERMINAL_CONTROL_KEYS[event.key.toLowerCase()]
        const textarea = event.currentTarget
        const hasSelection = textarea.selectionStart !== textarea.selectionEnd
        // Preserve the normal copy command when the user selected draft text.
        if (controlKey && !(event.key.toLowerCase() === 'c' && hasSelection)) {
          event.preventDefault()
          event.stopPropagation()
          onSendKey(controlKey)
          return
        }
      }

      if (event.key !== 'Enter' || event.shiftKey) return
      event.preventDefault()
      submit()
    }

    const resolvedModel = model?.trim() || getCommandModel(command)
    const hasDraft = !!value.trim() || attachments.length > 0
    const canSend =
      !disabled &&
      !submitDisabled &&
      !uploading &&
      hasDraft
    const showStop = activeTurn && !hasDraft && typeof onStop === 'function'

    return (
      <div className="terminal-composer relative w-full min-w-0 rounded-xl border border-border bg-surface p-2 shadow-[0_-8px_30px_rgba(0,0,0,0.12)] md:p-3">
        {commandMenuOpen && (
          <div
            id="terminal-command-suggestions"
            className="absolute bottom-[calc(100%+6px)] left-0 right-0 z-[70] mx-1 max-h-[min(45vh,320px)] overflow-y-auto rounded-xl border border-border bg-elevated p-1.5 shadow-[0_-12px_44px_rgba(0,0,0,0.5)]"
            role="listbox"
            aria-label={t('terminal.commandSuggestions')}
            data-testid="terminal-command-suggestions"
          >
            {commandSuggestions.map((suggestion, index) => (
              <button
                key={suggestion.command}
                id={`terminal-command-${suggestion.command.slice(1)}`}
                type="button"
                role="option"
                aria-selected={index === selectedCommandIndex}
                className={`flex w-full min-w-0 items-center gap-3 rounded-lg px-2.5 py-2 text-left transition-colors ${
                  index === selectedCommandIndex
                    ? 'border-l-2 border-accent bg-hover'
                    : 'border-l-2 border-transparent hover:bg-hover'
                }`}
                onMouseDown={(event) => event.preventDefault()}
                onClick={() => completeSlashCommand(suggestion)}
              >
                <code className="shrink-0 font-mono text-xs font-semibold text-accent">
                  {suggestion.command}
                </code>
                {suggestion.argumentHint && (
                  <code className="shrink-0 font-mono text-[10px] text-muted">
                    {suggestion.argumentHint}
                  </code>
                )}
                <span className="min-w-0 flex-1 truncate text-xs text-secondary">
                  {suggestion.description}
                </span>
              </button>
            ))}
            <div className="border-t border-border/70 px-2.5 pt-1.5 text-[10px] text-muted">
              {t('terminal.commandCompletionHint')}
            </div>
          </div>
        )}

        <div className="mb-1.5 flex min-w-0 items-center justify-between gap-2 px-1">
          <div
            className="flex min-w-0 items-center gap-1.5 text-[11px] text-secondary"
            title={`${getAgentLabel(agentType)} · ${resolvedModel ?? t('terminal.modelUnavailable')}`}
            data-testid="terminal-model"
          >
            <span className="size-1.5 shrink-0 rounded-full bg-accent" aria-hidden="true" />
            <span className="shrink-0 font-medium text-primary">{getAgentLabel(agentType)}</span>
            <span className="text-muted" aria-hidden="true">·</span>
            <span className="truncate">{resolvedModel ?? t('terminal.modelUnavailable')}</span>
          </div>
          {uploading && (
            <span className="shrink-0 text-[10px] text-accent" role="status">
              {t('terminal.uploadingFile')}
            </span>
          )}
        </div>

        {attachments.length > 0 && (
          <div className="mobile-scroll-x mb-2 flex gap-1.5 overflow-x-auto px-0.5 pb-0.5">
            {attachments.map((attachment) => (
              <span
                key={attachment.path}
                className="flex max-w-[220px] shrink-0 items-center gap-1 rounded-full border border-border bg-elevated px-2 py-1 text-[11px] text-secondary"
                title={attachment.path}
              >
                <PaperclipIcon width={12} height={12} className="shrink-0 text-accent" />
                <span className="truncate">{attachment.name}</span>
                <button
                  type="button"
                  className="ml-0.5 flex size-5 shrink-0 items-center justify-center rounded-full text-muted hover:bg-hover hover:text-primary"
                  onClick={() => setAttachments((current) =>
                    current.filter((item) => item.path !== attachment.path)
                  )}
                  aria-label={t('terminal.removeAttachment', { name: attachment.name })}
                >
                  <XCloseIcon width={11} height={11} />
                </button>
              </span>
            ))}
          </div>
        )}

        <div className="flex items-end gap-1.5">
          <input
            ref={fileInputRef}
            type="file"
            multiple
            className="sr-only"
            onChange={handleFileChange}
            data-testid="terminal-file-input"
          />
          <button
            type="button"
            className="hidden size-11 shrink-0 items-center justify-center rounded-full text-secondary transition-colors hover:bg-hover hover:text-primary disabled:opacity-40 sm:flex"
            onClick={() => fileInputRef.current?.click()}
            disabled={disabled || uploading}
            aria-label={t('terminal.uploadFile')}
            title={t('terminal.uploadFile')}
          >
            <PaperclipIcon width={19} height={19} />
          </button>

          <button
            type="button"
            className={`flex size-10 shrink-0 items-center justify-center rounded-full border transition-all active:scale-95 sm:hidden ${
              mobileActionsOpen
                ? 'rotate-45 border-accent/50 bg-accent/15 text-accent'
                : 'border-border bg-elevated text-secondary'
            }`}
            onClick={() => setMobileActionsOpen((open) => !open)}
            disabled={disabled}
            aria-label={t('terminal.moreInputActions')}
            aria-expanded={mobileActionsOpen}
          >
            <PlusIcon width={20} height={20} />
          </button>

          <textarea
            ref={textareaRef}
            value={value}
            rows={1}
            disabled={disabled}
            enterKeyHint="send"
            autoComplete="off"
            autoCapitalize="sentences"
            spellCheck
            placeholder={t('terminal.messagePlaceholder')}
            aria-label={t('terminal.messageInput')}
            aria-autocomplete="list"
            aria-expanded={commandMenuOpen}
            aria-controls={commandMenuOpen ? 'terminal-command-suggestions' : undefined}
            aria-activedescendant={commandMenuOpen
              ? `terminal-command-${(commandSuggestions[selectedCommandIndex] ?? commandSuggestions[0]).command.slice(1)}`
              : undefined}
            aria-keyshortcuts="Escape Control+C Control+D Control+L Control+R Control+Z Control+["
            className="max-h-[120px] min-h-10 min-w-0 flex-1 resize-none overflow-y-auto rounded-lg border border-border bg-elevated px-3 py-2.5 text-[16px] leading-5 text-primary outline-none transition-colors placeholder:text-muted focus:border-accent disabled:opacity-50 sm:min-h-[56px] sm:px-4 sm:py-4 md:min-h-[64px] md:text-sm"
            onChange={(event) => {
              setValue(event.target.value)
              setCommandMenuDismissed(false)
              resizeTextarea(event.target)
            }}
            onPaste={handlePaste}
            onKeyDown={handleKeyDown}
            onCompositionStart={() => {
              composingRef.current = true
            }}
            onCompositionEnd={(event) => {
              composingRef.current = false
              setValue(event.currentTarget.value)
            }}
          />

          <button
            type="button"
            className={`hidden size-11 shrink-0 items-center justify-center rounded-full border transition-all active:scale-95 sm:flex ${
              shortcutsOpen
                ? 'border-accent/50 bg-accent/15 text-accent'
                : 'border-border bg-elevated text-secondary hover:bg-hover hover:text-primary'
            }`}
            onClick={onShortcutsToggle}
            aria-label={t('terminal.terminalShortcuts')}
            aria-expanded={shortcutsOpen}
            title={t('terminal.terminalShortcuts')}
          >
            <CommandIcon width={18} height={18} />
          </button>

          <button
            type="button"
            className={`flex size-10 shrink-0 items-center justify-center rounded-full text-white transition-all active:scale-95 disabled:cursor-not-allowed disabled:opacity-35 sm:size-11 ${
              showStop
                ? 'bg-danger hover:bg-danger/90'
                : 'bg-accent hover:bg-accent/90'
            }`}
            onClick={showStop ? onStop : submit}
            disabled={showStop ? disabled : !canSend}
            aria-label={showStop ? t('terminal.stopResponse') : t('terminal.sendMessage')}
            title={showStop ? t('terminal.stopResponse') : t('terminal.sendMessage')}
            data-testid={showStop ? 'terminal-stop-turn' : 'terminal-send-message'}
          >
            {showStop
              ? <StopCircleIcon width={19} height={19} />
              : <Send01Icon width={18} height={18} />}
          </button>
        </div>

        {mobileActionsOpen && (
          <div className="mt-2 grid grid-cols-2 gap-2 border-t border-border pt-2 sm:hidden" data-testid="terminal-mobile-actions">
            <button
              type="button"
              className="flex min-h-[72px] flex-col items-center justify-center gap-1.5 rounded-lg border border-border bg-elevated text-xs text-secondary active:bg-hover"
              onClick={() => fileInputRef.current?.click()}
              disabled={disabled || uploading}
            >
              <span className="flex size-9 items-center justify-center rounded-lg bg-surface text-primary">
                <PaperclipIcon width={18} height={18} />
              </span>
              {t('terminal.uploadFile')}
            </button>
            <button
              type="button"
              className="flex min-h-[72px] flex-col items-center justify-center gap-1.5 rounded-lg border border-border bg-elevated text-xs text-secondary active:bg-hover"
              onClick={() => {
                onShortcutsToggle()
                setMobileActionsOpen(false)
              }}
            >
              <span className="flex size-9 items-center justify-center rounded-lg bg-surface text-primary">
                <CommandIcon width={18} height={18} />
              </span>
              {t('terminal.terminalShortcuts')}
            </button>
          </div>
        )}

        {error && (
          <p className="mt-1.5 px-1 text-xs text-danger" role="alert">
            {error}
          </p>
        )}
      </div>
    )
  }
)

export default TerminalComposer
