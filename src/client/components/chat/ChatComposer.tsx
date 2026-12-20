/**
 * ChatComposer.tsx - AgentWebUI-inspired message composer with ACP config
 * pickers (model / reasoning effort / mode), slash-command completion,
 * workspace file attachment chips, voice dictation, and Send/Stop controls.
 */
import { useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react'
import {
  ArrowUpIcon,
  Attachment01Icon,
  Camera01Icon,
  CheckIcon,
  ChevronDownIcon,
  CpuChip01Icon,
  File02Icon,
  FolderIcon,
  Image01Icon,
  Microphone01Icon,
  PlusIcon,
  ShieldTickIcon,
  Sliders01Icon,
  StopCircleIcon,
  TerminalIcon,
  XCloseIcon,
  ZapIcon,
} from '@untitledui-icons/react/line'
import type {
  AcpConfigOption,
  AcpModesState,
  AcpOptionChoice,
  AcpOptionGroup,
  AcpSlashCommand,
  ChatAttachment,
  QueuedChatMessage,
} from '@shared/acp'
import { useSpeechEnabled, useVoiceInput } from '../../hooks/useVoiceInput'

export interface ChatComposerProps {
  running: boolean
  disabled?: boolean
  agentName: string
  configOptions: AcpConfigOption[]
  modes: AcpModesState | null
  commands: AcpSlashCommand[]
  queuedMessages?: QueuedChatMessage[]
  transparentBackground?: boolean
  /** Return `false` when the input was not sent, so the composer keeps the draft. */
  onSend: (
    text: string,
    attachments: ChatAttachment[]
  ) => Promise<void | boolean> | void | boolean
  onUploadFiles?: (files: File[]) => Promise<ChatAttachment[]>
  getAttachmentPreviewUrl?: (att: ChatAttachment) => string | undefined
  onPreviewImage?: (image: { url: string; name: string; path?: string }) => void
  onRemoveQueued?: (queuedId: string) => void
  onPromoteQueued?: (queuedId: string) => void
  onOpenModelSheet?: () => void
  onOpenFiles?: () => void
  onSwitchToTmux?: () => void
  currentModelLabel?: string
  onStop: () => void
  onSelectMode: (modeId: string) => void
  onSelectConfigOption: (configId: string, value: string | boolean) => void
}

export function isImageAttachment(att: Pick<ChatAttachment, 'name' | 'path' | 'mime'>): boolean {
  if (att.mime?.startsWith('image/')) return true
  return /\.(png|jpe?g|gif|webp|avif|heic|heif|bmp|ico|svg)$/i.test(att.name || att.path)
}

function isImageFile(file: File): boolean {
  if (file.type?.startsWith('image/')) return true
  return /\.(png|jpe?g|gif|webp|avif|heic|heif|bmp|ico|svg)$/i.test(file.name)
}

function safeCreateObjectUrl(file: File): string | undefined {
  if (typeof URL === 'undefined' || typeof URL.createObjectURL !== 'function') return undefined
  try {
    return URL.createObjectURL(file)
  } catch {
    return undefined
  }
}

function safeRevokeObjectUrl(url: string | undefined): void {
  if (!url || !url.startsWith('blob:')) return
  if (typeof URL === 'undefined' || typeof URL.revokeObjectURL !== 'function') return
  try {
    URL.revokeObjectURL(url)
  } catch {
    // ignore cleanup failures
  }
}

interface PendingUploadItem {
  id: string
  name: string
  isImage: boolean
  previewUrl?: string
}

export interface NormalizedOptionGroup {
  label?: string
  choices: AcpOptionChoice[]
}

export function normalizeOptionGroups(options: Array<AcpOptionChoice | AcpOptionGroup>): NormalizedOptionGroup[] {
  const groups: NormalizedOptionGroup[] = []
  let loose: AcpOptionChoice[] = []
  const flushLoose = () => {
    if (loose.length > 0) {
      groups.push({ choices: loose })
      loose = []
    }
  }
  for (const item of options) {
    if ('options' in item && Array.isArray(item.options)) {
      flushLoose()
      if (item.options.length > 0) {
        groups.push({ label: item.name, choices: item.options })
      }
    } else {
      loose.push(item as AcpOptionChoice)
    }
  }
  flushLoose()
  return groups
}

function PickerCategoryIcon({ kind, className }: { kind: 'model' | 'effort' | 'mode' | 'other'; className?: string }) {
  switch (kind) {
    case 'model':
      return <CpuChip01Icon className={className} />
    case 'effort':
      return <ZapIcon className={className} />
    case 'mode':
      return <ShieldTickIcon className={className} />
    default:
      return <Sliders01Icon className={className} />
  }
}

export function resolveOptionKind(opt: { id: string; name: string; category?: string }): 'model' | 'effort' | 'mode' | 'other' {
  const hay = `${opt.category ?? ''} ${opt.id} ${opt.name}`.toLowerCase()
  if (hay.includes('model')) return 'model'
  if (hay.includes('thought') || hay.includes('reason') || hay.includes('effort')) return 'effort'
  if (hay.includes('mode')) return 'mode'
  return 'other'
}

function ComposerOptionPicker({
  id,
  label,
  kind,
  currentValue,
  groups,
  disabled,
  open,
  onToggle,
  onClose,
  onSelect,
}: {
  id: string
  label: string
  kind: 'model' | 'effort' | 'mode' | 'other'
  currentValue: string
  groups: NormalizedOptionGroup[]
  disabled?: boolean
  open: boolean
  onToggle: () => void
  onClose: () => void
  onSelect: (value: string) => void
}) {
  const allChoices = useMemo(() => groups.flatMap((g) => g.choices), [groups])
  const currentChoice = allChoices.find((c) => c.value === currentValue) ?? allChoices[0]

  useEffect(() => {
    if (!open) return
    const handleKey = (event: KeyboardEvent) => {
      if (event.key === 'Escape') {
        event.preventDefault()
        onClose()
      }
    }
    window.addEventListener('keydown', handleKey)
    return () => window.removeEventListener('keydown', handleKey)
  }, [open, onClose])

  if (allChoices.length === 0) return null

  return (
    <div className="relative">
      <button
        type="button"
        disabled={disabled}
        aria-label={label}
        aria-haspopup="listbox"
        aria-expanded={open}
        data-testid={`composer-picker-${id}`}
        onClick={onToggle}
        className={`inline-flex h-9 max-w-[190px] items-center gap-1.5 rounded-lg px-2.5 text-xs font-medium transition-colors disabled:cursor-not-allowed disabled:opacity-50 md:h-8 md:max-w-[230px] md:px-2.5 md:text-[13px] ${
          open
            ? 'bg-hover text-primary'
            : 'text-secondary hover:bg-hover hover:text-primary'
        }`}
      >
        <PickerCategoryIcon kind={kind} className="h-3.5 w-3.5 shrink-0 text-muted" />
        <span className="truncate">{currentChoice?.name ?? currentValue}</span>
        <ChevronDownIcon
          className={`h-3 w-3 shrink-0 text-muted transition-transform duration-150 ${
            open ? 'rotate-180' : ''
          }`}
        />
      </button>

      {open && (
        <>
          <div
            className="fixed inset-0 z-40 bg-black/45 md:bg-transparent"
            onClick={onClose}
            aria-hidden="true"
          />
          <div
            role="listbox"
            aria-label={label}
            data-testid={`composer-picker-menu-${id}`}
            className="fixed inset-x-0 bottom-0 z-50 flex max-h-[70dvh] flex-col rounded-t-2xl border-t border-border bg-elevated shadow-2xl md:absolute md:inset-x-auto md:bottom-full md:left-0 md:mb-2 md:max-h-80 md:w-[272px] md:rounded-xl md:border"
          >
            {/* Mobile sheet handle & header */}
            <div className="flex shrink-0 flex-col items-center border-b border-border-subtle px-4 pt-2.5 pb-2 md:hidden">
              <span className="mb-2 h-1 w-9 rounded-full bg-border" aria-hidden="true" />
              <div className="flex w-full items-center justify-between">
                <span className="text-sm font-semibold text-primary">{label}</span>
                <button
                  type="button"
                  onClick={onClose}
                  aria-label="关闭菜单"
                  className="flex h-8 w-8 items-center justify-center rounded-md text-muted hover:bg-hover hover:text-primary"
                >
                  <XCloseIcon className="h-4 w-4" />
                </button>
              </div>
            </div>

            {/* Desktop compact header */}
            <div className="hidden shrink-0 items-center gap-1.5 border-b border-border-subtle px-3 py-1.5 text-[11px] font-medium text-muted md:flex">
              <PickerCategoryIcon kind={kind} className="h-3.5 w-3.5 shrink-0" />
              <span>{label}</span>
            </div>

            <div className="min-h-0 flex-1 overflow-y-auto overscroll-contain p-1.5 pb-[max(0.75rem,env(safe-area-inset-bottom))] md:pb-1.5">
              {groups.map((group, groupIdx) => (
                <div key={group.label ?? `g-${groupIdx}`} className={groupIdx > 0 ? 'mt-1.5 border-t border-border-subtle pt-1.5' : ''}>
                  {group.label && (
                    <div className="px-2.5 py-1 text-[10px] font-medium uppercase tracking-wider text-muted">
                      {group.label}
                    </div>
                  )}
                  <div className="space-y-0.5">
                    {group.choices.map((choice) => {
                      const active = choice.value === currentValue
                      return (
                        <button
                          key={choice.value}
                          type="button"
                          role="option"
                          aria-selected={active}
                          data-testid={`composer-option-${id}-${choice.value}`}
                          onClick={() => {
                            onSelect(choice.value)
                            onClose()
                          }}
                          className={`flex min-h-[44px] w-full items-center justify-between gap-3 rounded-lg px-3 py-2 text-left transition-colors md:min-h-0 md:px-2.5 md:py-1.5 ${
                            active
                              ? 'bg-accent/15 text-primary'
                              : 'text-primary hover:bg-hover'
                          }`}
                        >
                          <div className="min-w-0 flex-1">
                            <div className="truncate text-sm font-medium leading-5 md:text-xs md:leading-4">
                              {choice.name}
                            </div>
                            {choice.description && (
                              <div className="mt-0.5 line-clamp-2 text-xs leading-4 text-muted md:text-[11px]">
                                {choice.description}
                              </div>
                            )}
                          </div>
                          {active && <CheckIcon className="h-4 w-4 shrink-0 text-accent" />}
                        </button>
                      )
                    })}
                  </div>
                </div>
              ))}
            </div>
          </div>
        </>
      )}
    </div>
  )
}

export default function ChatComposer({
  running,
  disabled,
  agentName,
  configOptions,
  modes,
  commands,
  queuedMessages = [],
  transparentBackground = false,
  onSend,
  onUploadFiles,
  getAttachmentPreviewUrl,
  onPreviewImage,
  onRemoveQueued,
  onPromoteQueued,
  onOpenModelSheet,
  onOpenFiles,
  onSwitchToTmux,
  currentModelLabel,
  onStop,
  onSelectMode,
  onSelectConfigOption,
}: ChatComposerProps) {
  const [text, setText] = useState('')
  const [attachments, setAttachments] = useState<ChatAttachment[]>([])
  const [localPreviewUrls, setLocalPreviewUrls] = useState<Record<string, string>>({})
  const [failedPreviewIds, setFailedPreviewIds] = useState<Record<string, true>>({})
  const [pendingUploads, setPendingUploads] = useState<PendingUploadItem[]>([])
  const [uploading, setUploading] = useState(false)
  const [uploadError, setUploadError] = useState<string | null>(null)
  const [slashIndex, setSlashIndex] = useState(0)
  const [sending, setSending] = useState(false)
  const [openPickerId, setOpenPickerId] = useState<string | null>(null)
  const [mobileSheetOpen, setMobileSheetOpen] = useState(false)
  const textareaRef = useRef<HTMLTextAreaElement>(null)
  const fileInputRef = useRef<HTMLInputElement>(null)
  const galleryInputRef = useRef<HTMLInputElement>(null)
  const cameraInputRef = useRef<HTMLInputElement>(null)
  const ownedBlobUrlsRef = useRef<Set<string>>(new Set())

  useEffect(() => {
    const owned = ownedBlobUrlsRef.current
    return () => {
      for (const url of owned) {
        safeRevokeObjectUrl(url)
      }
      owned.clear()
    }
  }, [])

  const speechEnabled = useSpeechEnabled()
  const voice = useVoiceInput({
    onInput: (chunk) => {
      if (!chunk) return
      setText((prev) => {
        let next = prev
        for (const ch of chunk) {
          if (ch === '\x7f' || ch === '\b') {
            next = next.slice(0, -1)
          } else {
            next += ch
          }
        }
        return next
      })
      textareaRef.current?.focus()
    },
  })
  const voiceActive = voice.state === 'recording' || voice.state === 'connecting' || voice.state === 'finishing'

  useLayoutEffect(() => {
    const el = textareaRef.current
    if (!el) return
    if (!text) {
      el.style.height = ''
      return
    }
    el.style.height = 'auto'
    el.style.height = `${Math.min(el.scrollHeight, 260)}px`
  }, [text])

  const slashMatches = useMemo(() => {
    if (!/^\/\S*$/.test(text) || commands.length === 0) return []
    const needle = text.slice(1).toLowerCase()
    if (!needle) return commands
    const startsWith = commands.filter((c) => c.name.toLowerCase().startsWith(needle))
    const includes = commands.filter(
      (c) => !c.name.toLowerCase().startsWith(needle) && c.name.toLowerCase().includes(needle)
    )
    return [...startsWith, ...includes]
  }, [text, commands])

  useEffect(() => {
    setSlashIndex(0)
  }, [text])

  const handleUploadSelection = async (files: File[]) => {
    if (!onUploadFiles || files.length === 0 || uploading) return
    setUploading(true)
    setUploadError(null)
    const pending: PendingUploadItem[] = files.map((file, idx) => {
      const image = isImageFile(file)
      const previewUrl = image ? safeCreateObjectUrl(file) : undefined
      if (previewUrl) ownedBlobUrlsRef.current.add(previewUrl)
      return {
        id: `pending-${Date.now()}-${idx}-${file.name}`,
        name: file.name,
        isImage: image,
        previewUrl,
      }
    })
    setPendingUploads(pending)
    const retainedUrls = new Set<string>()
    try {
      const uploaded = await onUploadFiles(files)
      if (uploaded.length === 0) {
        setUploadError('文件上传失败，请重试')
        return
      }
      const nextPreviewEntries: Record<string, string> = {}
      uploaded.forEach((att, idx) => {
        const matchedPending = pending[idx] ?? pending.find((item) => item.name === att.name)
        if (matchedPending?.previewUrl && isImageAttachment(att)) {
          nextPreviewEntries[att.path] = matchedPending.previewUrl
          retainedUrls.add(matchedPending.previewUrl)
        }
      })
      if (Object.keys(nextPreviewEntries).length > 0) {
        setLocalPreviewUrls((prev) => ({ ...prev, ...nextPreviewEntries }))
      }
      setAttachments((prev) => {
        const next = [...prev]
        for (const att of uploaded) {
          if (!next.some((existing) => existing.path === att.path)) {
            next.push(att)
          }
        }
        return next
      })
    } catch (err) {
      setUploadError(err instanceof Error ? err.message : '文件上传失败')
    } finally {
      for (const item of pending) {
        if (item.previewUrl && !retainedUrls.has(item.previewUrl)) {
          ownedBlobUrlsRef.current.delete(item.previewUrl)
          safeRevokeObjectUrl(item.previewUrl)
        }
      }
      setPendingUploads([])
      setUploading(false)
    }
  }

  const handleFileInputChange = (event: React.ChangeEvent<HTMLInputElement>) => {
    const picked = Array.from(event.target.files ?? [])
    event.target.value = ''
    if (picked.length > 0) {
      void handleUploadSelection(picked)
    }
  }

  const handlePaste = (event: React.ClipboardEvent<HTMLTextAreaElement>) => {
    if (!onUploadFiles) return
    const items = event.clipboardData?.items
    if (!items) return
    const files: File[] = []
    for (const item of Array.from(items)) {
      if (item.kind === 'file') {
        const file = item.getAsFile()
        if (file) files.push(file)
      }
    }
    if (files.length > 0) {
      event.preventDefault()
      void handleUploadSelection(files)
    }
  }

  const handleRemoveAttachment = (att: ChatAttachment) => {
    setAttachments((prev) => prev.filter((a) => a.id !== att.id))
    setLocalPreviewUrls((prev) => {
      const url = prev[att.path]
      if (!url) return prev
      ownedBlobUrlsRef.current.delete(url)
      safeRevokeObjectUrl(url)
      const next = { ...prev }
      delete next[att.path]
      return next
    })
    setFailedPreviewIds((prev) => {
      if (!prev[att.id]) return prev
      const next = { ...prev }
      delete next[att.id]
      return next
    })
  }

  const handleSubmit = async () => {
    const trimmed = text.trim()
    if ((!trimmed && attachments.length === 0) || sending || uploading || disabled) return
    setSending(true)
    const sentText = trimmed
    const sentAtts = attachments
    const sentPreviews = localPreviewUrls
    setText('')
    setAttachments([])
    setLocalPreviewUrls({})
    setFailedPreviewIds({})
    setUploadError(null)
    try {
      const accepted = await onSend(sentText, sentAtts)
      if (accepted === false) {
        setText(sentText)
        setAttachments(sentAtts)
        setLocalPreviewUrls(sentPreviews)
        return
      }
      for (const url of Object.values(sentPreviews)) {
        ownedBlobUrlsRef.current.delete(url)
        safeRevokeObjectUrl(url)
      }
    } catch {
      setText(sentText)
      setAttachments(sentAtts)
      setLocalPreviewUrls(sentPreviews)
    } finally {
      setSending(false)
    }
  }

  const handleKeyDown = (event: React.KeyboardEvent<HTMLTextAreaElement>) => {
    if (slashMatches.length > 0) {
      if (event.key === 'ArrowDown') {
        event.preventDefault()
        setSlashIndex((i) => (i + 1) % slashMatches.length)
        return
      }
      if (event.key === 'ArrowUp') {
        event.preventDefault()
        setSlashIndex((i) => (i - 1 + slashMatches.length) % slashMatches.length)
        return
      }
      if (event.key === 'Tab') {
        event.preventDefault()
        const picked = slashMatches[slashIndex]
        if (picked) {
          setText(picked.hint ? `/${picked.name} ` : `/${picked.name}`)
        }
        return
      }
      if (event.key === 'Enter' && !event.shiftKey && !event.nativeEvent.isComposing) {
        const picked = slashMatches[slashIndex]
        const exactTyped = text.trim().toLowerCase()
        if (picked && exactTyped !== `/${picked.name.toLowerCase()}`) {
          event.preventDefault()
          setText(picked.hint ? `/${picked.name} ` : `/${picked.name}`)
          return
        }
      }
      if (event.key === 'Escape') {
        event.preventDefault()
        setText('')
        return
      }
    }

    if (event.key === 'Enter' && !event.shiftKey && !event.nativeEvent.isComposing) {
      event.preventDefault()
      void handleSubmit()
    }
  }

  const handleDrop = (event: React.DragEvent<HTMLDivElement>) => {
    if (onUploadFiles && event.dataTransfer.files && event.dataTransfer.files.length > 0) {
      event.preventDefault()
      void handleUploadSelection(Array.from(event.dataTransfer.files))
      return
    }
    const droppedPath =
      event.dataTransfer.getData('application/x-agentboard-path') ||
      event.dataTransfer.getData('text/plain')
    if (!droppedPath || !droppedPath.startsWith('/')) return
    event.preventDefault()
    const trimmed = droppedPath.trim()
    const name = trimmed.split('/').pop() || trimmed
    setAttachments((prev) =>
      prev.some((a) => a.path === trimmed)
        ? prev
        : [...prev, { id: trimmed, name, path: trimmed }]
    )
  }

  const selectOptions = configOptions.filter(
    (opt): opt is Extract<AcpConfigOption, { type: 'select' }> =>
      opt.type === 'select' && opt.category !== 'mode' && opt.id !== 'mode'
  )

  const hasDraft = Boolean(text.trim() || attachments.length > 0)

  return (
    <div
      className={`shrink-0 px-4 pt-2 pb-3.5 md:px-10 md:pb-5 ${transparentBackground ? 'bg-transparent' : 'bg-base'}`}
      onDragOver={(e) => {
        if (
          e.dataTransfer.types.includes('application/x-agentboard-path') ||
          (onUploadFiles && e.dataTransfer.types.includes('Files'))
        ) {
          e.preventDefault()
        }
      }}
      onDrop={handleDrop}
    >
      <div className="relative mx-auto w-full max-w-[880px]">
        {queuedMessages.length > 0 && (
          <div
            className="mb-2 space-y-1.5"
            data-testid="composer-queue-list"
          >
            {queuedMessages.map((item) => {
              const firstImage = item.attachments?.find((att) => isImageAttachment(att))
              const thumbUrl = firstImage ? getAttachmentPreviewUrl?.(firstImage) : undefined
              const summaryText =
                item.text ||
                (item.attachments && item.attachments.length > 0
                  ? item.attachments.map((a) => a.name).join('、')
                  : '')
              return (
                <div
                  key={item.id}
                  data-testid={`composer-queue-item-${item.id}`}
                  className="flex items-center gap-2 rounded-2xl border border-border-subtle bg-elevated px-3 py-2 text-xs shadow-sm md:rounded-xl"
                >
                  <span
                    className={`h-1.5 w-1.5 shrink-0 rounded-full ${
                      running ? 'bg-working animate-pulse' : 'bg-approval'
                    }`}
                    aria-hidden="true"
                  />
                  <span className="shrink-0 font-medium text-muted">
                    {running ? '已插入队列' : '待发送'}
                  </span>
                  {thumbUrl && firstImage && (
                    <img
                      src={thumbUrl}
                      alt={firstImage.name}
                      className="h-6 w-6 shrink-0 rounded-md border border-border object-cover"
                    />
                  )}
                  <span className="min-w-0 flex-1 truncate text-primary" title={summaryText}>
                    {summaryText}
                  </span>
                  {onPromoteQueued && (
                    <button
                      type="button"
                      onClick={() => onPromoteQueued(item.id)}
                      aria-label={running ? '立即插入会话' : '立即发送'}
                      title={
                        running
                          ? '插入当前会话（不会终止正在运行的子代理或脚本）'
                          : '立即发送'
                      }
                      data-testid={`queue-promote-${item.id}`}
                      className="inline-flex h-7 shrink-0 items-center gap-1 rounded-full bg-accent/15 px-2.5 text-[11px] font-medium text-accent transition-colors hover:bg-accent/25 md:h-6 md:rounded-md md:px-2"
                    >
                      {running ? (
                        <ZapIcon className="h-3 w-3 shrink-0" />
                      ) : (
                        <ArrowUpIcon className="h-3 w-3 shrink-0" />
                      )}
                      <span>{running ? '立即插入' : '发送'}</span>
                    </button>
                  )}
                  {onRemoveQueued && (
                    <button
                      type="button"
                      onClick={() => onRemoveQueued(item.id)}
                      aria-label="移除排队消息"
                      title="撤回排队消息"
                      data-testid={`queue-remove-${item.id}`}
                      className="flex h-7 w-7 shrink-0 items-center justify-center rounded-full text-muted transition-colors hover:bg-hover hover:text-primary md:h-6 md:w-6 md:rounded-md"
                    >
                      <XCloseIcon className="h-3.5 w-3.5" />
                    </button>
                  )}
                </div>
              )
            })}
          </div>
        )}
        {slashMatches.length > 0 && (
          <div
            className="mobile-scroll-y absolute bottom-full left-0 right-0 z-20 mb-2 max-h-60 overflow-y-auto rounded-2xl border border-border bg-elevated py-1 shadow-xl md:rounded-xl"
            data-testid="slash-command-menu"
          >
            {slashMatches.map((cmd, idx) => (
              <button
                key={cmd.name}
                type="button"
                onClick={() => {
                  setText(cmd.hint ? `/${cmd.name} ` : `/${cmd.name}`)
                  textareaRef.current?.focus()
                }}
                className={`flex min-h-[42px] w-full items-center gap-3 px-3.5 py-2 text-left text-sm md:min-h-0 md:px-3 md:text-xs ${
                  idx === slashIndex ? 'bg-hover text-primary' : 'text-secondary hover:bg-hover/60'
                }`}
              >
                <span className="shrink-0 font-mono font-medium text-primary">/{cmd.name}</span>
                {cmd.hint && <span className="shrink-0 font-mono text-[11px] text-accent">{cmd.hint}</span>}
                {cmd.description && (
                  <span className="min-w-0 flex-1 truncate text-muted">{cmd.description}</span>
                )}
              </button>
            ))}
          </div>
        )}

        <div className="rounded-[28px] border border-border-subtle bg-elevated shadow-sm transition-colors focus-within:border-accent/50 md:rounded-2xl md:border-border">
          {uploadError && (
            <div className="flex items-center justify-between gap-2 border-b border-danger/30 bg-danger/10 px-4 py-1.5 text-xs text-danger">
              <span className="min-w-0 truncate">{uploadError}</span>
              <button
                type="button"
                aria-label="关闭上传提示"
                onClick={() => setUploadError(null)}
                className="shrink-0 rounded p-0.5 hover:bg-danger/20"
              >
                <XCloseIcon className="h-3.5 w-3.5" />
              </button>
            </div>
          )}

          {(attachments.length > 0 || pendingUploads.length > 0) && (
            <div
              className="flex flex-wrap items-center gap-2 border-b border-border-subtle px-4 pt-3 pb-2.5 md:px-3 md:pt-2.5 md:pb-2"
              data-testid="composer-attachments"
            >
              {attachments.map((att) => {
                const image = isImageAttachment(att)
                const previewSrc = image
                  ? localPreviewUrls[att.path] ?? getAttachmentPreviewUrl?.(att)
                  : undefined
                const showThumb = Boolean(image && previewSrc && !failedPreviewIds[att.id])
                if (showThumb && previewSrc) {
                  return (
                    <div
                      key={att.id}
                      className="group relative h-16 w-16 shrink-0 overflow-hidden rounded-xl border border-border bg-base shadow-sm"
                      title={att.name}
                      data-testid="composer-image-preview"
                    >
                      <button
                        type="button"
                        onClick={() => onPreviewImage?.({ url: previewSrc, name: att.name, path: att.path })}
                        aria-label={`预览图片 ${att.name}`}
                        className="block h-full w-full cursor-zoom-in focus:outline-none focus-visible:ring-2 focus-visible:ring-accent"
                      >
                        <img
                          src={previewSrc}
                          alt={att.name}
                          onError={() =>
                            setFailedPreviewIds((prev) => ({ ...prev, [att.id]: true }))
                          }
                          className="h-full w-full object-cover transition-transform duration-150 group-hover:scale-105"
                        />
                        <span className="sr-only">{att.name}</span>
                      </button>
                      <button
                        type="button"
                        aria-label={`移除 ${att.name}`}
                        onClick={() => handleRemoveAttachment(att)}
                        className="absolute right-1 top-1 flex h-5 w-5 items-center justify-center rounded-full bg-black/70 text-white backdrop-blur-sm transition-colors hover:bg-black/90"
                      >
                        <XCloseIcon className="h-3 w-3" />
                      </button>
                    </div>
                  )
                }
                return (
                  <span
                    key={att.id}
                    className="inline-flex min-h-[32px] items-center gap-1.5 rounded-lg border border-border bg-base px-2.5 py-1 text-xs text-primary md:min-h-0 md:rounded-md md:px-2 md:py-0.5"
                    title={att.path}
                  >
                    {image ? (
                      <Image01Icon className="h-3.5 w-3.5 shrink-0 text-accent" />
                    ) : (
                      <File02Icon className="h-3.5 w-3.5 shrink-0 text-muted" />
                    )}
                    <span className="max-w-[180px] truncate font-mono text-[11px]">{att.name}</span>
                    <button
                      type="button"
                      aria-label={`移除 ${att.name}`}
                      onClick={() => handleRemoveAttachment(att)}
                      className="flex h-6 w-6 items-center justify-center rounded text-muted hover:text-primary md:h-4 md:w-4"
                    >
                      <XCloseIcon className="h-3.5 w-3.5 md:h-3 md:w-3" />
                    </button>
                  </span>
                )
              })}

              {pendingUploads.map((item) =>
                item.isImage && item.previewUrl ? (
                  <div
                    key={item.id}
                    className="relative h-16 w-16 shrink-0 overflow-hidden rounded-xl border border-border/80 bg-base"
                    title={`正在上传 ${item.name}`}
                    data-testid="composer-image-uploading"
                  >
                    <img
                      src={item.previewUrl}
                      alt={item.name}
                      className="h-full w-full object-cover opacity-55"
                    />
                    <div className="absolute inset-0 flex items-center justify-center bg-black/25">
                      <span className="h-4 w-4 animate-spin rounded-full border-2 border-white/40 border-t-white" />
                    </div>
                  </div>
                ) : (
                  <span
                    key={item.id}
                    className="inline-flex min-h-[32px] items-center gap-1.5 rounded-lg border border-border/70 bg-base/70 px-2.5 py-1 text-xs text-secondary md:min-h-0 md:rounded-md md:px-2 md:py-0.5"
                  >
                    <span className="h-3 w-3 animate-spin rounded-full border border-muted border-t-accent" />
                    <span className="max-w-[160px] truncate font-mono text-[11px]">{item.name}</span>
                  </span>
                )
              )}
            </div>
          )}

          {onUploadFiles && (
            <>
              <input
                ref={fileInputRef}
                type="file"
                multiple
                onChange={handleFileInputChange}
                className="hidden"
                data-testid="chat-file-input"
                aria-hidden="true"
                tabIndex={-1}
              />
              <input
                ref={galleryInputRef}
                type="file"
                accept="image/*"
                multiple
                onChange={handleFileInputChange}
                className="hidden"
                data-testid="chat-gallery-input"
                aria-hidden="true"
                tabIndex={-1}
              />
              <input
                ref={cameraInputRef}
                type="file"
                accept="image/*"
                capture="environment"
                onChange={handleFileInputChange}
                className="hidden"
                data-testid="chat-camera-input"
                aria-hidden="true"
                tabIndex={-1}
              />
            </>
          )}

          {/* Unified responsive composer: sleek single-row pill on mobile, full multi-row Codex card on desktop */}
          <div className="flex flex-row items-end gap-1 px-1.5 py-1.5 md:flex-col md:items-stretch md:gap-0 md:p-0">
            {/* Mobile "+" pill button opening Gemini-style bottom sheet */}
            <button
              type="button"
              disabled={disabled}
              onClick={() => setMobileSheetOpen(true)}
              aria-label="添加附件与工具"
              title="添加附件与工具"
              data-testid="mobile-composer-plus"
              className={`relative flex size-[44px] shrink-0 items-center justify-center rounded-full transition-colors disabled:opacity-50 md:hidden ${
                uploading
                  ? 'bg-accent/15 text-accent animate-pulse'
                  : 'text-primary hover:bg-hover active:scale-95'
              }`}
            >
              <PlusIcon className="h-[22px] w-[22px]" strokeWidth={1.65} />
              {attachments.length > 0 && (
                <span className="absolute right-2 top-2 h-2 w-2 rounded-full bg-accent" aria-hidden="true" />
              )}
            </button>

            <textarea
              ref={textareaRef}
              rows={1}
              value={text}
              disabled={disabled}
              onChange={(e) => setText(e.target.value)}
              onKeyDown={handleKeyDown}
              onPaste={handlePaste}
              placeholder={running ? '继续输入，直接插入当前会话...' : `问问 ${agentName}`}
              data-testid="chat-composer-input"
              className="block min-w-0 flex-1 resize-none self-center bg-transparent px-1.5 py-[10px] text-[16px] leading-[24px] text-primary placeholder:text-muted focus:outline-none md:min-h-[76px] md:w-full md:flex-none md:self-auto md:px-5 md:pt-4 md:pb-2.5 md:text-[15px] md:leading-7"
            />

            <div className="flex shrink-0 items-center justify-between gap-1 md:w-full md:gap-2 md:px-3.5 md:pb-3 md:pt-1">
              {/* Desktop Codex-style inline ghost pickers (on mobile these live in the top header!) */}
              <div className="hidden min-w-0 flex-wrap items-center gap-1 md:flex">
                {selectOptions.map((opt) => {
                  const groups = normalizeOptionGroups(opt.options)
                  if (groups.length === 0) return null
                  return (
                    <ComposerOptionPicker
                      key={opt.id}
                      id={opt.id}
                      label={opt.name}
                      kind={resolveOptionKind(opt)}
                      currentValue={opt.currentValue}
                      groups={groups}
                      disabled={disabled}
                      open={openPickerId === opt.id}
                      onToggle={() => setOpenPickerId((cur) => (cur === opt.id ? null : opt.id))}
                      onClose={() => setOpenPickerId(null)}
                      onSelect={(value) => onSelectConfigOption(opt.id, value)}
                    />
                  )
                })}

                {modes && modes.available.length > 0 && (
                  <ComposerOptionPicker
                    id="__mode__"
                    label="执行模式"
                    kind="mode"
                    currentValue={modes.current}
                    groups={[
                      {
                        choices: modes.available.map((mode) => ({
                          value: mode.id,
                          name: mode.name,
                          description: mode.description,
                        })),
                      },
                    ]}
                    disabled={disabled}
                    open={openPickerId === '__mode__'}
                    onToggle={() => setOpenPickerId((cur) => (cur === '__mode__' ? null : '__mode__'))}
                    onClose={() => setOpenPickerId(null)}
                    onSelect={(value) => onSelectMode(value)}
                  />
                )}
              </div>

              <div className="flex items-center gap-1 md:gap-1.5">
                {onUploadFiles && (
                  <button
                    type="button"
                    disabled={disabled || uploading}
                    onClick={() => fileInputRef.current?.click()}
                    aria-label={uploading ? '正在上传附件' : '上传图片或文件'}
                    title={uploading ? '正在上传...' : '上传图片或文件'}
                    data-testid="chat-attach-button"
                    className={`hidden size-8 items-center justify-center rounded-full border border-transparent transition-colors disabled:opacity-50 md:flex ${
                      uploading
                        ? 'border-accent/50 bg-accent/15 text-accent animate-pulse'
                        : 'text-secondary hover:bg-hover hover:text-primary'
                    }`}
                  >
                    <Attachment01Icon className="h-[18px] w-[18px]" />
                  </button>
                )}

                {speechEnabled && (
                  <button
                    type="button"
                    onClick={voice.toggle}
                    aria-label={voiceActive ? '停止语音输入' : '语音输入'}
                    title={voice.error ?? (voiceActive ? '停止语音输入' : '语音输入')}
                    className={`flex size-[44px] items-center justify-center rounded-full transition-colors md:size-8 ${
                      voiceActive
                        ? 'bg-danger/15 text-danger'
                        : 'text-secondary hover:bg-hover hover:text-primary'
                    }`}
                  >
                    <Microphone01Icon className="h-5 w-5 md:h-[18px] md:w-[18px]" strokeWidth={1.65} />
                  </button>
                )}

                {running && (
                  <button
                    type="button"
                    onClick={onStop}
                    aria-label="停止回复"
                    data-testid="chat-stop-button"
                    className={`flex items-center justify-center gap-1 rounded-full bg-danger text-sm font-medium text-white hover:bg-danger/90 md:h-8 md:w-auto md:rounded-full md:px-3 md:text-xs ${
                      hasDraft ? 'size-[38px]' : 'size-[44px]'
                    }`}
                  >
                    <StopCircleIcon className="h-5 w-5 md:h-4 md:w-4" />
                    <span className="hidden md:inline">停止</span>
                  </button>
                )}

                {(!running || hasDraft) && (
                  <button
                    type="button"
                    onClick={() => void handleSubmit()}
                    disabled={Boolean(!hasDraft || sending || uploading || disabled)}
                    aria-label={running ? '插入会话' : '发送消息'}
                    title={
                      running
                        ? '插入当前会话（不会终止正在运行的子代理或脚本）'
                        : '发送消息'
                    }
                    data-testid="chat-send-button"
                    className="flex size-[44px] items-center justify-center rounded-full bg-accent text-accent-foreground transition-colors hover:bg-accent/90 disabled:cursor-not-allowed disabled:bg-accent/20 disabled:text-accent/70 disabled:opacity-100 md:size-9 md:rounded-full md:disabled:bg-accent/25 md:disabled:text-accent-foreground/60 md:disabled:opacity-100"
                  >
                    <ArrowUpIcon className="h-5 w-5 md:h-[18px] md:w-[18px]" strokeWidth={2} />
                  </button>
                )}
              </div>
            </div>
          </div>
        </div>

        {/* Mobile Gemini-style "+" Bottom Sheet */}
        {mobileSheetOpen && (
          <>
            <div
              className="fixed inset-0 z-40 bg-black/55 md:hidden"
              onClick={() => setMobileSheetOpen(false)}
              aria-hidden="true"
            />
            <div
              role="dialog"
              aria-modal="true"
              aria-label="添加附件与工具"
              data-testid="mobile-attach-sheet"
              className="fixed inset-x-0 bottom-0 z-50 rounded-t-3xl border-t border-border bg-elevated px-4 pt-3 pb-[max(1.25rem,env(safe-area-inset-bottom))] shadow-2xl md:hidden"
            >
              <div className="mx-auto mb-4 h-1 w-10 rounded-full bg-border" aria-hidden="true" />

              {onUploadFiles && (
                <div className="grid grid-cols-3 gap-2.5">
                  <button
                    type="button"
                    data-testid="mobile-sheet-gallery"
                    onClick={() => {
                      setMobileSheetOpen(false)
                      galleryInputRef.current?.click()
                    }}
                    className="flex min-h-[84px] flex-col items-center justify-center gap-2 rounded-2xl bg-surface px-2 py-3 text-primary transition-colors active:scale-95 active:bg-hover"
                  >
                    <Image01Icon className="h-6 w-6 text-primary" />
                    <span className="text-sm font-medium">相册</span>
                  </button>
                  <button
                    type="button"
                    data-testid="mobile-sheet-camera"
                    onClick={() => {
                      setMobileSheetOpen(false)
                      cameraInputRef.current?.click()
                    }}
                    className="flex min-h-[84px] flex-col items-center justify-center gap-2 rounded-2xl bg-surface px-2 py-3 text-primary transition-colors active:scale-95 active:bg-hover"
                  >
                    <Camera01Icon className="h-6 w-6 text-primary" />
                    <span className="text-sm font-medium">相机</span>
                  </button>
                  <button
                    type="button"
                    data-testid="mobile-sheet-files"
                    onClick={() => {
                      setMobileSheetOpen(false)
                      fileInputRef.current?.click()
                    }}
                    className="flex min-h-[84px] flex-col items-center justify-center gap-2 rounded-2xl bg-surface px-2 py-3 text-primary transition-colors active:scale-95 active:bg-hover"
                  >
                    <Attachment01Icon className="h-6 w-6 text-primary" />
                    <span className="text-sm font-medium">文件</span>
                  </button>
                </div>
              )}

              <div className="mt-4 space-y-1">
                {onOpenModelSheet && (
                  <button
                    type="button"
                    onClick={() => {
                      setMobileSheetOpen(false)
                      onOpenModelSheet()
                    }}
                    className="flex min-h-[54px] w-full items-center gap-3.5 rounded-xl px-3 py-2 text-left transition-colors active:bg-hover"
                  >
                    <CpuChip01Icon className="h-5 w-5 shrink-0 text-secondary" />
                    <div className="min-w-0 flex-1">
                      <div className="text-sm font-medium text-primary">模型与执行模式</div>
                      <div className="truncate text-xs text-muted">
                        {currentModelLabel ? `当前：${currentModelLabel}` : '切换模型、推理强度与审批模式'}
                      </div>
                    </div>
                  </button>
                )}
                {onOpenFiles && (
                  <button
                    type="button"
                    onClick={() => {
                      setMobileSheetOpen(false)
                      onOpenFiles()
                    }}
                    className="flex min-h-[54px] w-full items-center gap-3.5 rounded-xl px-3 py-2 text-left transition-colors active:bg-hover"
                  >
                    <FolderIcon className="h-5 w-5 shrink-0 text-secondary" />
                    <div className="min-w-0 flex-1">
                      <div className="text-sm font-medium text-primary">工作区文件</div>
                      <div className="text-xs text-muted">浏览与预览当前项目目录</div>
                    </div>
                  </button>
                )}
                {onSwitchToTmux && (
                  <button
                    type="button"
                    onClick={() => {
                      setMobileSheetOpen(false)
                      onSwitchToTmux()
                    }}
                    className="flex min-h-[54px] w-full items-center gap-3.5 rounded-xl px-3 py-2 text-left transition-colors active:bg-hover"
                  >
                    <TerminalIcon className="h-5 w-5 shrink-0 text-secondary" />
                    <div className="min-w-0 flex-1">
                      <div className="text-sm font-medium text-primary">切为 tmux 终端</div>
                      <div className="text-xs text-muted">在原目录切换到持久化终端</div>
                    </div>
                  </button>
                )}
              </div>
            </div>
          </>
        )}
      </div>
    </div>
  )
}
