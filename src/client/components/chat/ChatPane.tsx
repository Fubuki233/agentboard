/**
 * ChatPane.tsx - Full ACP chat view used both as a Dockview panel on desktop
 * and as a full-screen chat surface on mobile. Integrates with Agentboard's
 * FilePanel, ExplorerPanel, voice input, and completion notifications.
 */
import {
  memo,
  useCallback,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
} from 'react'
import {
  AlertCircleIcon,
  ArrowDownIcon,
  CheckIcon,
  ChevronDownIcon,
  ClockRewindIcon,
  Copy01Icon,
  DotsHorizontalIcon,
  File02Icon,
  FolderIcon,
  Image01Icon,
  Loading02Icon,
  SearchSmIcon,
  TerminalIcon,
  XCloseIcon,
} from '@untitledui-icons/react/line'
import type {
  AcpChatSummary,
  AcpRemoteSession,
  AcpSlashCommand,
  ChatAttachment,
  ChatMessage,
} from '@shared/acp'
import type { AgentType, Session } from '@shared/types'
import { useChatStore } from '../../stores/chatStore'
import { matchDelivered, useOutgoingStore, type OutgoingMessage } from '../../stores/outgoingStore'
import { useWorkspaceStore } from '../../stores/workspaceStore'
import { useFileViewer } from '../../hooks/useFileViewer'
import { chatPanelId } from '../../lib/filePanels'
import { fetchResumableSessionsApi } from '../../lib/chatApi'
import { previewUrl } from '../../lib/fileManagerApi'
import {
  captureScrollBookmark,
  getChatScrollPosition,
  resolveBookmarkScrollTop,
  saveChatScrollPosition,
  type ChatScrollBookmark,
} from '../../lib/chatScrollStore'
import { formatFullTimestamp, formatMessageTime, formatRelativeTime } from '../../utils/time'
import { uploadNodesFromFiles, uploadToUserUploads } from '../../lib/uploadEntries'
import { LOCAL_CLI_COMMANDS } from '../../lib/localChatCommands'
import { useMessageWindow } from '../../hooks/useMessageWindow'
import { clearComposerSeed, getComposerSeed, seedComposer } from '../../lib/newSessionDraft'
import { chatMenuActions } from '../../lib/sessionMenu'
import AgentIcon from '../AgentIcon'
import ImageLightbox from '../ImageLightbox'
import SessionMenu from '../SessionMenu'
import ChatBackgroundTasksBar from './ChatBackgroundTasksBar'
import ChatProgress, { ChatProgressRing } from './ChatProgress'
import PinnedPrompt from './PinnedPrompt'
import ChatComposer, { isImageAttachment, normalizeOptionGroups, resolveOptionKind } from './ChatComposer'
import ChatPartsView from './ChatPartsView'
import ChatWorkingIndicator from './ChatWorkingIndicator'
import EndChatDialog from './EndChatDialog'
import SubagentSessionView from './SubagentSessionView'
import { CLAUDE_CLI_COMMANDS } from './chatCliFormat'
import { useChatCliCommands } from './useChatCliCommands'

export interface ChatPaneProps {
  chatId: string
  systemUser: string
  onDeleted?: (chatId: string) => void
  onForked?: (newChatId: string) => void
  onSwitchToTmux?: (chatId: string) => void
  onMarkPermanent?: () => void
  onToggleBottomTerminal?: () => void
  mobileHeaderLeft?: React.ReactNode
  /** Shown beside the terminal button of the phone title bar. */
  mobileHeaderRight?: React.ReactNode
}

const LOAD_OLDER_TOP_THRESHOLD_PX = 200
const NEAR_BOTTOM_THRESHOLD_PX = 80
const REPIN_BOTTOM_THRESHOLD_PX = 24
const UPWARD_UNPIN_DISTANCE_PX = 12

function getMaxScrollTop(el: Pick<HTMLElement, 'scrollHeight' | 'clientHeight'>): number {
  return Math.max(0, el.scrollHeight - el.clientHeight)
}

/** Text for the local /status command: agent, selected options, mode, directory, session. */
function describeChatStatus(chat: AcpChatSummary, agentName: string): string {
  const lines = [`Agent：${agentName}`]
  for (const opt of chat.configOptions) {
    if (opt.type !== 'select' || opt.category === 'mode' || opt.id === 'mode') continue
    const choice = normalizeOptionGroups(opt.options)
      .flatMap((g) => g.choices)
      .find((c) => c.value === opt.currentValue)
    lines.push(`${opt.name}：${choice?.name ?? opt.currentValue}`)
  }
  const modes = chat.modes
  const modeName = modes?.available.find((m) => m.id === modes.current)?.name ?? modes?.current
  if (modeName) lines.push(`执行模式：${modeName}`)
  lines.push(`工作目录：${chat.cwd}`)
  lines.push(`会话 ID：${chat.acpSessionId ?? '尚未开始'}`)
  return lines.join('\n')
}

function basename(filePath: string): string {
  const normalized = filePath.replace(/\/+$/, '')
  const idx = normalized.lastIndexOf('/')
  return idx >= 0 ? normalized.slice(idx + 1) : normalized
}

function exportChatAsMarkdown(title: string, messages: ChatMessage[]): void {
  const lines: string[] = [`# ${title}`, '']
  for (const msg of messages) {
    lines.push(msg.role === 'user' ? '## User' : msg.role === 'assistant' ? '## Assistant' : '## System')
    lines.push('')
    lines.push(msg.content || '')
    lines.push('')
  }
  const blob = new Blob([lines.join('\n')], { type: 'text/markdown;charset=utf-8' })
  const url = URL.createObjectURL(blob)
  const link = document.createElement('a')
  link.href = url
  link.download = `${title.replace(/[^\w\u4e00-\u9fa5-]+/g, '_') || 'chat'}.md`
  link.click()
  URL.revokeObjectURL(url)
}

interface LightboxImage {
  url: string
  name: string
  path?: string
}

const NO_OUTGOING: OutgoingMessage[] = []

const UserMessageBubble = memo(function UserMessageBubble({
  message,
  delivery,
  onResend,
  onOpenFile,
  getAttachmentPreviewUrl,
  onPreviewImage,
}: {
  message: ChatMessage
  /** Set while the server has not confirmed the message. */
  delivery?: OutgoingMessage['status']
  onResend?: (id: string) => void
  onOpenFile?: (path: string) => void
  getAttachmentPreviewUrl?: (att: ChatAttachment) => string | undefined
  onPreviewImage?: (image: LightboxImage) => void
}) {
  const [copied, setCopied] = useState(false)
  const [failedPreviewIds, setFailedPreviewIds] = useState<Record<string, true>>({})

  const handleCopy = () => {
    void navigator.clipboard?.writeText(message.content).then(() => {
      setCopied(true)
      window.setTimeout(() => setCopied(false), 1200)
    })
  }

  const allAttachments = message.attachments ?? []
  const imageItems: Array<{ att: ChatAttachment; url: string }> = []
  const fileItems: ChatAttachment[] = []
  for (const att of allAttachments) {
    const previewUrl =
      isImageAttachment(att) && !failedPreviewIds[att.id]
        ? getAttachmentPreviewUrl?.(att)
        : undefined
    if (previewUrl) {
      imageItems.push({ att, url: previewUrl })
    } else {
      fileItems.push(att)
    }
  }
  const singleImage = imageItems.length === 1

  const deliveryMark =
    delivery === 'sending' ? (
      <span role="status" aria-label="发送中" className="shrink-0 self-center text-muted">
        <Loading02Icon aria-hidden="true" className="h-4 w-4 animate-spin-spokes" />
      </span>
    ) : delivery === 'failed' ? (
      <button
        type="button"
        onClick={() => onResend?.(message.id)}
        aria-label="发送失败，重新发送"
        className="-m-2 shrink-0 self-center p-2 text-danger"
      >
        <AlertCircleIcon aria-hidden="true" className="h-5 w-5" />
      </button>
    ) : null
  const markPlace = message.content ? 'text' : fileItems.length > 0 ? 'files' : 'images'

  return (
    <div className="group flex flex-col items-end gap-1.5">
      {imageItems.length > 0 && (
        <div
          className="flex max-w-[88%] flex-wrap justify-end gap-2 md:max-w-[85%]"
          data-testid="user-message-images"
        >
          {markPlace === 'images' && deliveryMark}
          {imageItems.map(({ att, url }) => (
            <button
              key={att.id}
              type="button"
              onClick={() => onPreviewImage?.({ url, name: att.name, path: att.path })}
              aria-label={`预览图片 ${att.name}`}
              title={att.name}
              data-testid="user-message-image-preview"
              className={`group/img relative block cursor-zoom-in overflow-hidden rounded-2xl border border-border/70 bg-surface shadow-sm transition-transform hover:border-border active:scale-[0.99] focus:outline-none focus-visible:ring-2 focus-visible:ring-accent ${
                singleImage ? '' : 'h-28 w-28 sm:h-32 sm:w-32'
              }`}
            >
              <img
                src={url}
                alt={att.name}
                loading="lazy"
                onError={() =>
                  setFailedPreviewIds((prev) => ({ ...prev, [att.id]: true }))
                }
                className={
                  singleImage
                    ? 'block max-h-[260px] min-h-[72px] min-w-[72px] max-w-[230px] object-cover transition-transform duration-150 group-hover/img:scale-[1.02] sm:max-w-[280px]'
                    : 'block h-full w-full object-cover transition-transform duration-150 group-hover/img:scale-105'
                }
              />
            </button>
          ))}
        </div>
      )}
      {fileItems.length > 0 && (
        <div className="flex flex-wrap justify-end gap-1.5">
          {markPlace === 'files' && deliveryMark}
          {fileItems.map((att) => (
            <button
              key={att.id}
              type="button"
              onClick={() => onOpenFile?.(att.path)}
              className="inline-flex items-center gap-1 rounded border border-border bg-surface px-2 py-0.5 font-mono text-[11px] text-accent hover:bg-hover"
              title={att.path}
            >
              {isImageAttachment(att) ? (
                <Image01Icon className="h-3.5 w-3.5 shrink-0" />
              ) : (
                <File02Icon className="h-3.5 w-3.5 shrink-0" />
              )}
              <span>{att.name}</span>
            </button>
          ))}
        </div>
      )}
      {message.content && (
        <div className="flex w-full justify-end gap-2">
          {deliveryMark}
          <div className="max-w-[88%] rounded-[24px] rounded-br-md border border-transparent bg-surface px-4 py-3 text-[16px] leading-[1.65] text-primary whitespace-pre-wrap break-words md:max-w-[80%] md:rounded-2xl md:rounded-br-md md:border-border-subtle md:py-2.5 md:text-[15px] md:leading-7">
            {message.content}
          </div>
        </div>
      )}
      <div className="flex items-center gap-1.5">
        {message.createdAt && (
          <time
            dateTime={message.createdAt}
            title={formatFullTimestamp(message.createdAt)}
            data-testid="user-message-time"
            className="font-mono text-[11px] tabular-nums text-muted/80"
          >
            {formatMessageTime(message.createdAt)}
          </time>
        )}
        <button
          type="button"
          onClick={handleCopy}
          aria-label="复制消息"
          className="rounded-md p-1 text-muted opacity-0 transition-opacity hover:bg-hover hover:text-primary group-hover:opacity-100"
        >
          {copied ? <CheckIcon className="h-3.5 w-3.5 text-waiting" /> : <Copy01Icon className="h-3.5 w-3.5" />}
        </button>
      </div>
    </div>
  )
})

const AssistantMessageRow = memo(function AssistantMessageRow({
  message,
  agentId,
  agentName,
  onOpenFile,
  resolveImageUrl,
  onImageOpen,
}: {
  message: ChatMessage
  agentId: AgentType
  agentName: string
  onOpenFile?: (path: string, line?: number) => void
  resolveImageUrl?: (source: string) => string | null
  onImageOpen?: (source: string, alt: string) => void
}) {
  const parts = useMemo(
    () =>
      message.parts.length > 0
        ? message.parts
        : message.content
          ? [{ type: 'text' as const, id: `${message.id}-text`, text: message.content }]
          : [],
    [message.content, message.id, message.parts]
  )

  return (
    <div className="min-w-0 space-y-2 md:space-y-1.5">
      <div className="flex items-center gap-2 text-sm text-secondary">
        <AgentIcon agentType={agentId} className="h-4 w-4" />
        <span className="font-medium text-primary">{agentName}</span>
        {message.meta?.seconds !== undefined && (
          <span className="font-mono text-xs tabular-nums text-muted">
            {message.meta.seconds}s
          </span>
        )}
      </div>
      <ChatPartsView
        parts={parts}
        collapseToolsByDefault
        thoughtsAsText={agentId === 'claude'}
        onOpenFile={onOpenFile}
        resolveImageUrl={resolveImageUrl}
        onImageOpen={onImageOpen}
      />
      {message.createdAt && (
        <div className="flex items-center gap-2 pt-0.5">
          <time
            dateTime={message.createdAt}
            title={formatFullTimestamp(message.createdAt)}
            data-testid="assistant-message-time"
            className="font-mono text-[11px] tabular-nums text-muted/80"
          >
            {formatMessageTime(message.createdAt)}
          </time>
        </div>
      )}
    </div>
  )
})

export default function ChatPane({
  chatId,
  systemUser,
  onDeleted,
  onForked,
  onSwitchToTmux,
  onMarkPermanent,
  onToggleBottomTerminal,
  mobileHeaderLeft,
  mobileHeaderRight,
}: ChatPaneProps) {
  const detail = useChatStore((state) => state.detailsById[chatId])
  const summary = useChatStore((state) => state.chats.find((c) => c.id === chatId))
  const liveTurn = useChatStore((state) => state.liveTurns[chatId])
  const loading = useChatStore((state) => state.loadingChatIds[chatId] ?? false)
  const loadingOlder = useChatStore((state) => state.loadingOlderByChatId[chatId] ?? false)
  const loadingNewer = useChatStore((state) => state.loadingNewerByChatId[chatId] ?? false)
  const error = useChatStore((state) => state.errorByChatId[chatId] ?? null)
  const agents = useChatStore((state) => state.agents)

  const loadChatDetail = useChatStore((state) => state.loadChatDetail)
  const loadOlderMessages = useChatStore((state) => state.loadOlderMessages)
  const loadNewerMessages = useChatStore((state) => state.loadNewerMessages)
  const createChat = useChatStore((state) => state.createChat)
  const sendOutgoing = useOutgoingStore((state) => state.send)
  const retryOutgoing = useOutgoingStore((state) => state.retry)
  const allOutgoing = useOutgoingStore((state) => state.byChatId[chatId] ?? NO_OUTGOING)
  const removeQueuedMessage = useChatStore((state) => state.removeQueuedMessage)
  const promoteQueuedMessage = useChatStore((state) => state.promoteQueuedMessage)
  const answerPermission = useChatStore((state) => state.answerPermission)
  const answerQuestion = useChatStore((state) => state.answerQuestion)
  const stopTurn = useChatStore((state) => state.stopTurn)
  const stopBackgroundTask = useChatStore((state) => state.stopBackgroundTask)
  const updateChat = useChatStore((state) => state.updateChat)
  const forkChat = useChatStore((state) => state.forkChat)
  const resetChatContext = useChatStore((state) => state.resetChatContext)
  const resumeSession = useChatStore((state) => state.resumeSession)
  const clearError = useChatStore((state) => state.clearError)

  const showFilePanel = useWorkspaceStore((state) => state.showFilePanel)

  const [menuOpen, setMenuOpen] = useState(false)
  const closeMenu = useCallback(() => setMenuOpen(false), [])
  const [mobileModelSheetOpen, setMobileModelSheetOpen] = useState(false)
  const [expandedAccordionId, setExpandedAccordionId] = useState<string | null>(null)
  const [renaming, setRenaming] = useState(false)
  const [titleDraft, setTitleDraft] = useState('')
  const [confirmDelete, setConfirmDelete] = useState(false)
  const [showScrollBottom, setShowScrollBottom] = useState(false)
  const [cliNotice, setCliNotice] = useState<string | null>(null)
  const [lightboxImage, setLightboxImage] = useState<LightboxImage | null>(null)
  const [resumeModalOpen, setResumeModalOpen] = useState(false)
  const [resumeAllCwds, setResumeAllCwds] = useState(false)
  const [resumeQuery, setResumeQuery] = useState('')
  const [resumeSessions, setResumeSessions] = useState<AcpRemoteSession[]>([])
  const [resumeLoading, setResumeLoading] = useState(false)
  const [resumeError, setResumeError] = useState<string | null>(null)
  const [resumingId, setResumingId] = useState<string | null>(null)
  const [activeSubagentId, setActiveSubagentId] = useState<string | null>(null)

  const scrollRef = useRef<HTMLDivElement>(null)
  const initialBookmark = getChatScrollPosition(chatId)
  const pinnedToBottomRef = useRef(initialBookmark ? initialBookmark.pinned : true)
  const autoScrollingToBottomRef = useRef(false)
  const userTouchingRef = useRef(false)
  const programmaticScrollTopRef = useRef<number | null>(null)
  const savedSubagentScrollTopRef = useRef<number | null>(null)
  const prevSubagentIdRef = useRef<string | null>(null)
  const loadingOlderInFlightRef = useRef(false)
  const lastScrollTopRef = useRef<number | null>(null)
  const pendingOlderScrollRef = useRef<{
    chatId: string
    prevFirstMessageId: string | null
    prevHeight: number
    prevTop: number
  } | null>(null)
  const pendingRestoreScrollRef = useRef<{
    chatId: string
    bookmark: ChatScrollBookmark
  } | null>(
    initialBookmark && !initialBookmark.pinned
      ? { chatId, bookmark: initialBookmark }
      : null
  )
  const activeChatIdRef = useRef(chatId)
  activeChatIdRef.current = chatId
  const prevChatIdRef = useRef(chatId)
  const firstMessageIdRef = useRef<string | null>(null)
  const prevFirstMessageIdRef = useRef<string | null>(null)
  const prevLastMessageIdRef = useRef<string | null>(null)
  const lastObservedHeightRef = useRef<number | null>(null)
  const lastObservedClientHeightRef = useRef<number | null>(null)

  useEffect(() => {
    if (!lightboxImage && !resumeModalOpen) return
    const handleKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape') {
        event.preventDefault()
        if (lightboxImage) setLightboxImage(null)
        else setResumeModalOpen(false)
      }
    }
    window.addEventListener('keydown', handleKeyDown)
    return () => window.removeEventListener('keydown', handleKeyDown)
  }, [lightboxImage, resumeModalOpen])

  useEffect(() => {
    setCliNotice(null)
    setResumeModalOpen(false)
    setActiveSubagentId(null)
    void loadChatDetail(chatId, systemUser)
  }, [chatId, systemUser, loadChatDetail])

  const chat = detail ?? summary
  const rawMessages = detail?.messages
  const messages = useMemo(
    () =>
      (rawMessages ?? []).filter(
        (msg) =>
          !(
            msg.role === 'assistant' &&
            msg.meta?.stopReason === 'autonomous' &&
            msg.content.trim().length === 0 &&
            (msg.parts.length === 0 ||
              msg.parts.every(
                (p) =>
                  p.type === 'tool' &&
                  p.title === 'Tool call' &&
                  !p.input &&
                  !p.output &&
                  (!p.diffs || p.diffs.length === 0)
              ))
          )
      ),
    [rawMessages]
  )
  const {
    mounted: mountedMessages,
    start: mountedStart,
    end: mountedEnd,
    atEnd: newestMounted,
    extend: extendMounted,
    showNewest,
    trim: trimMounted,
  } = useMessageWindow({
    chatId,
    messages,
    scrollRef,
    openAtId: initialBookmark?.pinned === false ? initialBookmark.anchorMessageId : null,
  })
  const queuedMessages = detail?.queuedMessages ?? []
  const backgroundTasks = detail?.backgroundTasks ?? []
  const hasActiveBackgroundTasks =
    backgroundTasks.some((t) => t.status === 'running' || t.status === 'paused') ||
    (chat?.activeBackgroundTaskCount ?? 0) > 0
  const running = Boolean(liveTurn) || chat?.liveStatus === 'running' || chat?.liveStatus === 'waiting'
  const waitingPermission = Boolean(liveTurn?.waitingPermission) || chat?.liveStatus === 'waiting'
  const waitingLabel = liveTurn?.parts.some((p) => p.type === 'question' && p.status === 'pending')
    ? '等待回答'
    : '等待审批'

  useEffect(() => {
    if (!hasActiveBackgroundTasks || running) return
    const timer = setInterval(() => {
      if (typeof document !== 'undefined' && document.visibilityState === 'hidden') return
      void loadChatDetail(chatId, systemUser, { force: true, silent: true })
    }, 4000)
    return () => clearInterval(timer)
  }, [hasActiveBackgroundTasks, running, chatId, systemUser, loadChatDetail])

  const agentName = useMemo(() => {
    const id = chat?.agentId || 'agy'
    return agents.find((a) => a.id === id)?.name ?? id
  }, [agents, chat?.agentId])

  const isClaudeChat = chat?.agentId === 'claude'
  const localCommands = useMemo(
    () =>
      isClaudeChat
        ? LOCAL_CLI_COMMANDS
        : LOCAL_CLI_COMMANDS.filter((c) => !CLAUDE_CLI_COMMANDS.has(c.name)),
    [isClaudeChat]
  )

  const mergedCommands = useMemo<AcpSlashCommand[]>(() => {
    const agentCommands = chat?.commands ?? []
    const localNames = new Set(localCommands.map((c) => c.name.toLowerCase()))
    const extraAgent = agentCommands.filter((c) => !localNames.has(c.name.toLowerCase()))
    return [...localCommands, ...extraAgent]
  }, [chat?.commands, localCommands])

  const cliCommands = useChatCliCommands({
    chatId,
    systemUser: chat?.systemUser || systemUser,
    chat: chat ?? null,
    running,
    setNotice: setCliNotice,
  })

  const firstMessageId = messages[0]?.id ?? null
  const lastMessageId = messages[messages.length - 1]?.id ?? null
  firstMessageIdRef.current = firstMessageId

  const scrollToBottom = useCallback((behavior: ScrollBehavior = 'auto') => {
    const el = scrollRef.current
    if (!el) return
    const maxTop = getMaxScrollTop(el)
    // Heading to the bottom cancels any in-flight older-message anchor adjustment or pending
    // bookmark restore so neither can pull the viewport back to older messages.
    pendingOlderScrollRef.current = null
    pendingRestoreScrollRef.current = null
    pinnedToBottomRef.current = true
    setShowScrollBottom(false)
    if (behavior === 'smooth') {
      autoScrollingToBottomRef.current = true
      el.scrollTo({ top: maxTop, behavior: 'smooth' })
      lastScrollTopRef.current = el.scrollTop
    } else {
      autoScrollingToBottomRef.current = false
      el.scrollTo({ top: maxTop, behavior: 'auto' })
      const settledTop = Math.abs(el.scrollTop - maxTop) <= 2 ? el.scrollTop : maxTop
      programmaticScrollTopRef.current = settledTop
      lastScrollTopRef.current = settledTop
      lastObservedHeightRef.current = el.scrollHeight
      lastObservedClientHeightRef.current = el.clientHeight
    }
    saveChatScrollPosition(activeChatIdRef.current, captureScrollBookmark(el, true))
  }, [])

  // Reset or arm saved-position restore synchronously when switching chats on a
  // reused ChatPane (e.g. mobile full-screen view) before layout scroll effects run.
  useLayoutEffect(() => {
    if (prevChatIdRef.current !== chatId) {
      prevChatIdRef.current = chatId
      const saved = getChatScrollPosition(chatId)
      const restoreNonPinned = Boolean(saved && !saved.pinned)
      pinnedToBottomRef.current = !restoreNonPinned
      pendingRestoreScrollRef.current = restoreNonPinned && saved ? { chatId, bookmark: saved } : null
      autoScrollingToBottomRef.current = false
      userTouchingRef.current = false
      loadingOlderInFlightRef.current = false
      programmaticScrollTopRef.current = null
      lastScrollTopRef.current = null
      pendingOlderScrollRef.current = null
      savedSubagentScrollTopRef.current = null
      lastObservedHeightRef.current = null
      lastObservedClientHeightRef.current = null
      if (restoreNonPinned) {
        setShowScrollBottom(true)
      }
    }
  }, [chatId])

  // Restore a saved non-pinned reading position once the chat's messages are mounted.
  useLayoutEffect(() => {
    const pending = pendingRestoreScrollRef.current
    if (!pending || pending.chatId !== chatId || messages.length === 0) return
    const el = scrollRef.current
    if (!el) return
    pendingRestoreScrollRef.current = null
    const targetTop = resolveBookmarkScrollTop(el, pending.bookmark)
    el.scrollTop = targetTop
    programmaticScrollTopRef.current = targetTop
    lastScrollTopRef.current = targetTop
    lastObservedHeightRef.current = el.scrollHeight
    lastObservedClientHeightRef.current = el.clientHeight
    const nearBottom =
      newestMounted && el.scrollHeight - targetTop - el.clientHeight < REPIN_BOTTOM_THRESHOLD_PX
    pinnedToBottomRef.current = nearBottom
    setShowScrollBottom(!nearBottom)
  }, [chatId, messages.length, firstMessageId])

  useEffect(() => {
    const prevId = prevSubagentIdRef.current
    prevSubagentIdRef.current = activeSubagentId
    if (prevId && !activeSubagentId) {
      const el = scrollRef.current
      if (!el) return
      if (pinnedToBottomRef.current) {
        scrollToBottom('auto')
      } else if (savedSubagentScrollTopRef.current !== null) {
        el.scrollTop = savedSubagentScrollTopRef.current
        programmaticScrollTopRef.current = savedSubagentScrollTopRef.current
        lastScrollTopRef.current = savedSubagentScrollTopRef.current
      }
      savedSubagentScrollTopRef.current = null
    }
  }, [activeSubagentId, scrollToBottom])

  // Preserve reading position ONLY when older messages were actually prepended
  // (the oldest message ID changed), never when new messages append at the bottom.
  useLayoutEffect(() => {
    const prevFirst = prevFirstMessageIdRef.current
    prevFirstMessageIdRef.current = firstMessageId
    const pending = pendingOlderScrollRef.current
    if (!pending) return
    if (pending.chatId !== chatId) {
      pendingOlderScrollRef.current = null
      return
    }
    if (!firstMessageId || firstMessageId === pending.prevFirstMessageId || firstMessageId === prevFirst) {
      return
    }
    pendingOlderScrollRef.current = null
    if (pinnedToBottomRef.current || autoScrollingToBottomRef.current) return
    const el = scrollRef.current
    if (!el) return
    const delta = el.scrollHeight - pending.prevHeight
    if (delta > 0) {
      const nextTop = pending.prevTop + delta
      el.scrollTop = nextTop
      programmaticScrollTopRef.current = nextTop
      lastScrollTopRef.current = nextTop
      lastObservedHeightRef.current = el.scrollHeight
      lastObservedClientHeightRef.current = el.clientHeight
      saveChatScrollPosition(chatId, captureScrollBookmark(el, false))
    }
  }, [chatId, firstMessageId])

  useLayoutEffect(() => {
    const lastChanged = prevLastMessageIdRef.current !== lastMessageId
    prevLastMessageIdRef.current = lastMessageId
    if (activeSubagentId || !pinnedToBottomRef.current || pendingRestoreScrollRef.current) return
    // Do not fight the user's finger while actively touch-scrolling during streaming.
    if (userTouchingRef.current && !lastChanged && lastScrollTopRef.current !== null) return
    scrollToBottom('auto')
  }, [chatId, activeSubagentId, lastMessageId, messages.length, liveTurn?.parts, scrollToBottom])

  // Following the newest messages: stay there when the mounted ones change, and drop old ones.
  const firstMountedId = mountedMessages[0]?.id
  useLayoutEffect(() => {
    if (activeSubagentId || !pinnedToBottomRef.current) return
    if (pendingRestoreScrollRef.current || userTouchingRef.current) return
    trimMounted()
    scrollToBottom('auto')
  }, [chatId, firstMountedId, newestMounted, lastMessageId])

  // A message can reach the chat through the stream before its own request returns.
  const outgoing = useMemo(() => {
    const delivered = matchDelivered(allOutgoing, detail ?? undefined)
    return allOutgoing.filter((item) => !delivered.has(item.id))
  }, [allOutgoing, detail])
  const lastOutgoingId = allOutgoing[allOutgoing.length - 1]?.id
  useLayoutEffect(() => {
    if (lastOutgoingId && pinnedToBottomRef.current) scrollToBottom('auto')
  }, [lastOutgoingId])
  const handleResend = useCallback(
    (id: string) => void retryOutgoing(chatId, id),
    [chatId, retryOutgoing]
  )

  const chatCwd = chat?.cwd
  const chatIdResolved = chat?.id
  const chatSystemUser = chat?.systemUser || systemUser

  const handleLoadOlderMessages = useCallback(async () => {
    if (!detail?.hasMoreMessages || loadingOlder || loadingOlderInFlightRef.current) return
    loadingOlderInFlightRef.current = true
    pinnedToBottomRef.current = false
    autoScrollingToBottomRef.current = false
    pendingRestoreScrollRef.current = null
    const requestChatId = chatId
    const el = scrollRef.current
    pendingOlderScrollRef.current = el
      ? {
          chatId: requestChatId,
          prevFirstMessageId: firstMessageIdRef.current,
          prevHeight: el.scrollHeight,
          prevTop: el.scrollTop,
        }
      : null
    try {
      const added = await loadOlderMessages(requestChatId, chatSystemUser, {
        onBeforeCommit: () => {
          if (
            activeChatIdRef.current !== requestChatId ||
            pinnedToBottomRef.current ||
            autoScrollingToBottomRef.current
          ) {
            pendingOlderScrollRef.current = null
            return
          }
          const curEl = scrollRef.current
          if (!curEl) {
            pendingOlderScrollRef.current = null
            return
          }
          pendingOlderScrollRef.current = {
            chatId: requestChatId,
            prevFirstMessageId: firstMessageIdRef.current,
            prevHeight: curEl.scrollHeight,
            prevTop: curEl.scrollTop,
          }
        },
      })
      if (added <= 0 && pendingOlderScrollRef.current?.chatId === requestChatId) {
        pendingOlderScrollRef.current = null
      }
    } catch {
      if (pendingOlderScrollRef.current?.chatId === requestChatId) {
        pendingOlderScrollRef.current = null
      }
    } finally {
      loadingOlderInFlightRef.current = false
    }
  }, [chatId, chatSystemUser, detail?.hasMoreMessages, loadOlderMessages, loadingOlder])

  const handleScroll = () => {
    const el = scrollRef.current
    if (!el) return
    extendMounted()
    const currentTop = el.scrollTop
    const currentHeight = el.scrollHeight
    const currentClientHeight = el.clientHeight
    const prevHeight = lastObservedHeightRef.current
    const prevClientHeight = lastObservedClientHeightRef.current
    lastObservedHeightRef.current = currentHeight
    lastObservedClientHeightRef.current = currentClientHeight

    // With newer messages still to mount or unloaded on the server, the end of the list is not the end of the chat.
    const reachedRealBottom = newestMounted && !detail?.hasMoreNewerMessages
    const distanceFromBottom = reachedRealBottom
      ? currentHeight - currentTop - currentClientHeight
      : Number.POSITIVE_INFINITY
    const rawDistanceToLoadedBottom = currentHeight - currentTop - currentClientHeight
    const nearBottom = distanceFromBottom < NEAR_BOTTOM_THRESHOLD_PX
    const atBottomToRepin = distanceFromBottom <= REPIN_BOTTOM_THRESHOLD_PX
    const prevTop = lastScrollTopRef.current
    const prevPinned = pinnedToBottomRef.current
    lastScrollTopRef.current = currentTop

    // Ignore the synthetic scroll event triggered by our own synchronous scrollTo/scrollTop.
    if (
      programmaticScrollTopRef.current !== null &&
      Math.abs(currentTop - programmaticScrollTopRef.current) <= 2
    ) {
      programmaticScrollTopRef.current = null
      return
    }
    programmaticScrollTopRef.current = null

    // Keep smooth scroll-to-bottom intact until it lands or the user reverses direction.
    if (autoScrollingToBottomRef.current) {
      if (nearBottom) {
        autoScrollingToBottomRef.current = false
        pinnedToBottomRef.current = true
        setShowScrollBottom(false)
        saveChatScrollPosition(chatId, captureScrollBookmark(el, true))
        return
      }
      if (prevTop !== null && currentTop < prevTop - 2) {
        autoScrollingToBottomRef.current = false
      } else {
        return
      }
    }

    // Detect browser-forced scroll clamping caused by content shrinking or viewport growing
    // (e.g. keyboard closing, tool collapsing). Such clamping must NEVER re-pin an unpinned user.
    const layoutClamped =
      (prevHeight !== null && currentHeight < prevHeight - 1) ||
      (prevClientHeight !== null && currentClientHeight > prevClientHeight + 1)

    const scrollingUp = prevTop !== null && currentTop < prevTop - 1
    const scrollingDown = prevTop !== null && currentTop > prevTop + 1

    if (scrollingUp && distanceFromBottom > UPWARD_UNPIN_DISTANCE_PX) {
      pinnedToBottomRef.current = false
      setShowScrollBottom(true)
    } else if (prevPinned && nearBottom) {
      pinnedToBottomRef.current = true
      setShowScrollBottom(false)
      pendingOlderScrollRef.current = null
    } else if (!prevPinned && atBottomToRepin && !layoutClamped && scrollingDown) {
      pinnedToBottomRef.current = true
      setShowScrollBottom(false)
      pendingOlderScrollRef.current = null
    } else if (layoutClamped && !prevPinned) {
      pinnedToBottomRef.current = false
      setShowScrollBottom(!atBottomToRepin)
    } else {
      pinnedToBottomRef.current = false
      setShowScrollBottom(true)
    }

    if (messages.length > 0 && !pendingRestoreScrollRef.current) {
      saveChatScrollPosition(chatId, captureScrollBookmark(el, pinnedToBottomRef.current))
    }
    if (pinnedToBottomRef.current) trimMounted()

    if (pendingOlderScrollRef.current && pendingOlderScrollRef.current.chatId === chatId) {
      pendingOlderScrollRef.current.prevTop = currentTop
      pendingOlderScrollRef.current.prevHeight = currentHeight
    }

    if (
      detail?.hasMoreMessages &&
      mountedStart === 0 &&
      !loadingOlder &&
      !loadingOlderInFlightRef.current &&
      !nearBottom &&
      !layoutClamped &&
      currentTop <= LOAD_OLDER_TOP_THRESHOLD_PX &&
      scrollingUp
    ) {
      void handleLoadOlderMessages()
    }

    if (
      detail?.hasMoreNewerMessages &&
      newestMounted &&
      !loadingNewer &&
      !layoutClamped &&
      rawDistanceToLoadedBottom <= LOAD_OLDER_TOP_THRESHOLD_PX &&
      scrollingDown
    ) {
      void loadNewerMessages(chatId, chatSystemUser)
    }
  }

  const handleWheel = (event: React.WheelEvent<HTMLDivElement>) => {
    if (event.deltaY >= 0) return
    autoScrollingToBottomRef.current = false
    const el = scrollRef.current
    if (!el || el.scrollTop > 0) return
    if (
      detail?.hasMoreMessages &&
      mountedStart === 0 &&
      !loadingOlder &&
      !loadingOlderInFlightRef.current
    ) {
      void handleLoadOlderMessages()
    }
  }

  const handleTouchStart = () => {
    userTouchingRef.current = true
    autoScrollingToBottomRef.current = false
  }

  const handleTouchEnd = () => {
    userTouchingRef.current = false
  }

  const chatSession = useMemo<Session | null>(() => {
    if (!chat) return null
    return {
      id: chatPanelId(chat.id),
      name: chat.title,
      tmuxWindow: '',
      projectPath: chat.cwd,
      status: 'waiting',
      lastActivity: chat.updatedAt,
      createdAt: chat.createdAt,
      source: 'managed',
      systemUser: chatSystemUser,
      slot: chat.slot ?? undefined,
    }
  }, [chat, chatSystemUser])
  const fileViewer = useFileViewer(chatSession, chatSystemUser)

  const getAttachmentPreviewUrl = useCallback(
    (att: ChatAttachment): string | undefined => {
      if (!isImageAttachment(att) || !chatIdResolved || !chatCwd || !chatSystemUser) return undefined
      const resolved = att.path.startsWith('/')
        ? att.path
        : `${chatCwd.replace(/\/+$/, '')}/${att.path.replace(/^\.\//, '')}`
      return previewUrl({ sessionId: chatPanelId(chatIdResolved), systemUser: chatSystemUser }, resolved)
    },
    [chatCwd, chatIdResolved, chatSystemUser]
  )

  const resolveMarkdownImageUrl = useCallback(
    (source: string): string | null => {
      if (!chatIdResolved || !chatCwd || !chatSystemUser) return null
      const trimmed = source.trim()
      if (!trimmed) return null
      const cleaned = /^file:\/\//i.test(trimmed) ? trimmed.replace(/^file:\/\//i, '') : trimmed
      const resolved =
        cleaned.startsWith('/') || cleaned.startsWith('~/')
          ? cleaned
          : `${chatCwd.replace(/\/+$/, '')}/${cleaned.replace(/^\.\//, '')}`
      return previewUrl({ sessionId: chatPanelId(chatIdResolved), systemUser: chatSystemUser }, resolved)
    },
    [chatCwd, chatIdResolved, chatSystemUser]
  )

  const handleOpenMarkdownImage = useCallback((url: string, alt: string) => {
    setLightboxImage({ url, name: alt || '图片预览' })
  }, [])

  const loadResumableSessions = useCallback(
    async (allCwds: boolean) => {
      setResumeLoading(true)
      setResumeError(null)
      try {
        const list = await fetchResumableSessionsApi(chatId, {
          systemUser: chatSystemUser,
          allCwds,
        })
        setResumeSessions(list)
        return list
      } catch (err) {
        setResumeError(err instanceof Error ? err.message : '加载可恢复会话失败')
        setResumeSessions([])
        return []
      } finally {
        setResumeLoading(false)
      }
    },
    [chatId, chatSystemUser]
  )

  const openResumeModal = useCallback(
    (initialQuery = '', allCwds = false) => {
      setResumeQuery(initialQuery)
      setResumeAllCwds(allCwds)
      setResumeModalOpen(true)
      void loadResumableSessions(allCwds)
    },
    [loadResumableSessions]
  )

  const handlePickResumeSession = useCallback(
    async (item: AcpRemoteSession) => {
      if (resumingId) return
      setResumingId(item.sessionId)
      setResumeError(null)
      try {
        const result = await resumeSession(chatId, {
          systemUser: chatSystemUser,
          sessionId: item.sessionId,
          targetChatId: item.existingChatId,
          title: item.title,
          cwd: item.cwd,
        })
        setResumeModalOpen(false)
        if (result.switched) {
          onForked?.(result.chat.id)
        } else {
          setCliNotice(`已恢复会话「${result.chat.title}」。`)
        }
      } catch (err) {
        setResumeError(err instanceof Error ? err.message : '恢复历史会话失败')
      } finally {
        setResumingId(null)
      }
    },
    [chatId, chatSystemUser, onForked, resumeSession, resumingId]
  )

  const filteredResumeSessions = useMemo(() => {
    const q = resumeQuery.trim().toLowerCase()
    if (!q) return resumeSessions
    return resumeSessions.filter(
      (s) =>
        s.title.toLowerCase().includes(q) ||
        s.cwd.toLowerCase().includes(q) ||
        s.sessionId.toLowerCase().includes(q)
    )
  }, [resumeQuery, resumeSessions])

  const { openPreview, openManager } = fileViewer

  const handleOpenFile = useCallback(
    (rawPath: string, line?: number) => {
      if (!chatIdResolved || !chatCwd) return
      const resolved =
        rawPath.startsWith('/') || rawPath.startsWith('~/')
          ? rawPath
          : `${chatCwd.replace(/\/+$/, '')}/${rawPath.replace(/^\.\//, '')}`
      openPreview(resolved, line)
    },
    [chatCwd, chatIdResolved, openPreview]
  )

  const handleOpenWorkspaceFiles = useCallback(() => {
    if (useWorkspaceStore.getState().fileTabsAvailable) {
      showFilePanel()
    } else {
      openManager()
    }
  }, [openManager, showFilePanel])

  const handleSend = async (text: string, attachments: ChatAttachment[]) => {
    onMarkPermanent?.()
    pinnedToBottomRef.current = true
    if (!newestMounted) showNewest()
    pendingOlderScrollRef.current = null
    autoScrollingToBottomRef.current = false
    setCliNotice(null)

    const trimmed = text.trim()
    // /cost, /login, /logout, /rewind, /progress of a Claude Code chat: answered here, also mid-turn.
    const claudeCli =
      chat?.agentId === 'claude' && attachments.length === 0
        ? trimmed.match(/^\/([a-zA-Z]+)(?:\s+([\s\S]*))?$/)
        : null
    if (claudeCli && CLAUDE_CLI_COMMANDS.has(claudeCli[1].toLowerCase())) {
      await cliCommands.run(claudeCli[1].toLowerCase(), (claudeCli[2] ?? '').trim())
      return
    }

    if (!running && attachments.length === 0 && trimmed.startsWith('/') && chat) {
      const match = trimmed.match(/^\/([a-zA-Z0-9_-]+)(?:\s+([\s\S]*))?$/)
      if (match) {
        const cmd = match[1].toLowerCase()
        const args = (match[2] ?? '').trim()

        if (cmd === 'new') {
          const created = await createChat({
            systemUser,
            slot: chat.slot ?? undefined,
            agentId: chat.agentId,
            cwd: chat.cwd,
          })
          onForked?.(created.id)
          if (args) {
            void sendOutgoing(created.id, { systemUser, text: args })
          }
          return
        }

        if (cmd === 'resume') {
          if (!args) {
            openResumeModal('')
            return
          }
          let candidates = await fetchResumableSessionsApi(chatId, {
            systemUser: chatSystemUser,
            allCwds: false,
          }).catch(() => [] as AcpRemoteSession[])
          const needle = args.toLowerCase()
          let matches = candidates.filter(
            (s) =>
              s.sessionId.toLowerCase() === needle ||
              s.sessionId.toLowerCase().startsWith(needle) ||
              s.title.toLowerCase().includes(needle)
          )
          let searchedAll = false
          if (matches.length === 0) {
            searchedAll = true
            candidates = await fetchResumableSessionsApi(chatId, {
              systemUser: chatSystemUser,
              allCwds: true,
            }).catch(() => [] as AcpRemoteSession[])
            matches = candidates.filter(
              (s) =>
                s.sessionId.toLowerCase() === needle ||
                s.sessionId.toLowerCase().startsWith(needle) ||
                s.title.toLowerCase().includes(needle)
            )
          }
          const exact = matches.find((s) => s.sessionId.toLowerCase() === needle)
          if (exact || matches.length === 1) {
            await handlePickResumeSession(exact ?? matches[0]!)
            return
          }
          if (matches.length > 1) {
            setResumeSessions(candidates)
            setResumeAllCwds(searchedAll)
            setResumeQuery(args)
            setResumeError(null)
            setResumeModalOpen(true)
            return
          }
          if (!/\s/.test(args) && args.length >= 8) {
            try {
              const result = await resumeSession(chatId, {
                systemUser: chatSystemUser,
                sessionId: args,
              })
              if (result.switched) {
                onForked?.(result.chat.id)
              } else {
                setCliNotice(`已恢复会话「${result.chat.title}」。`)
              }
              return
            } catch (err) {
              setCliNotice(err instanceof Error ? err.message : `未找到会话「${args}」。`)
              return
            }
          }
          setCliNotice(`未找到匹配「${args}」的可恢复会话，可输入 /resume 查看完整列表。`)
          return
        }

        if (cmd === 'clear' || cmd === 'reset') {
          await resetChatContext(chatId, systemUser)
          setCliNotice('已清空当前 ACP 上下文，下一条消息将开启全新上下文。')
          return
        }

        if (cmd === 'rename') {
          if (!args) {
            setTitleDraft(chat.title)
            setRenaming(true)
            return
          }
          await updateChat(chatId, { systemUser, title: args })
          setCliNotice(`已重命名为「${args}」。`)
          return
        }

        if (cmd === 'fork') {
          const forked = await forkChat(chatId, systemUser)
          onForked?.(forked.id)
          return
        }

        if (cmd === 'tmux') {
          if (onSwitchToTmux) {
            onSwitchToTmux(chatId)
          } else {
            setCliNotice('当前界面不支持切换为 tmux 终端。')
          }
          return
        }

        if (cmd === 'files') {
          handleOpenWorkspaceFiles()
          return
        }

        if (cmd === 'export') {
          exportChatAsMarkdown(chat.title, messages)
          setCliNotice('已导出当前对话为 Markdown。')
          return
        }

        if (cmd === 'end' || cmd === 'exit') {
          await handleConfirmEndSession()
          return
        }

        if (cmd === 'model') {
          const modelOpt = chat.configOptions.find(
            (opt): opt is Extract<typeof opt, { type: 'select' }> =>
              opt.type === 'select' && (opt.category === 'model' || opt.id === 'model')
          )
          if (!modelOpt) {
            setMobileModelSheetOpen(true)
            setCliNotice('当前会话尚未加载可选模型列表，发送一条消息后即可切换模型。')
            return
          }
          const choices = normalizeOptionGroups(modelOpt.options).flatMap((g) => g.choices)
          if (!args) {
            setMobileModelSheetOpen(true)
            const currentName =
              choices.find((c) => c.value === modelOpt.currentValue)?.name ?? modelOpt.currentValue
            setCliNotice(
              `当前模型：${currentName}。可选：${choices.map((c) => c.name).join(' / ')}`
            )
            return
          }
          const needle = args.toLowerCase()
          const matched =
            choices.find((c) => c.value.toLowerCase() === needle || c.name.toLowerCase() === needle) ??
            choices.find(
              (c) => c.value.toLowerCase().includes(needle) || c.name.toLowerCase().includes(needle)
            )
          if (!matched) {
            setCliNotice(`未找到匹配「${args}」的模型，可选：${choices.map((c) => c.name).join(' / ')}`)
            return
          }
          await updateChat(chatId, {
            systemUser,
            configOption: { id: modelOpt.id, value: matched.value },
          })
          setCliNotice(`已切换模型为 ${matched.name}。`)
          return
        }

        if (cmd === 'mode') {
          const available = chat.modes?.available ?? []
          if (available.length === 0) {
            setCliNotice('当前 Agent 暂未提供可切换的执行模式。')
            return
          }
          if (!args) {
            const currentName =
              available.find((m) => m.id === chat.modes?.current)?.name ?? chat.modes?.current ?? ''
            setCliNotice(
              `当前模式：${currentName}。可选：${available.map((m) => `${m.id} (${m.name})`).join(' / ')}`
            )
            return
          }
          const needle = args.toLowerCase()
          const matched =
            available.find((m) => m.id.toLowerCase() === needle || m.name.toLowerCase() === needle) ??
            available.find(
              (m) => m.id.toLowerCase().includes(needle) || m.name.toLowerCase().includes(needle)
            )
          if (!matched) {
            setCliNotice(`未找到匹配「${args}」的模式，可选：${available.map((m) => m.id).join(' / ')}`)
            return
          }
          await updateChat(chatId, { systemUser, modeId: matched.id })
          setCliNotice(`已切换执行模式为 ${matched.name}。`)
          return
        }

        if (cmd === 'help') {
          const localList = localCommands.map((c) => `/${c.name}`).join('  ')
          const agentList = (chat.commands ?? []).map((c) => `/${c.name}`).join('  ')
          setCliNotice(
            agentList
              ? `本地 CLI 命令：${localList}\nAgent 原生命令：${agentList}`
              : `本地 CLI 命令：${localList}`
          )
          return
        }

        if (cmd === 'status') {
          const baseStatus = describeChatStatus(chat, agentName)
          if (chat.agentId === 'claude') {
            void cliCommands.showStatus(baseStatus)
          } else {
            setCliNotice(baseStatus)
          }
          return
        }

        // Claude Code in SDK mode only runs the commands it advertises; anything else
        // (e.g. /config, /doctor) swallows the whole message and answers "isn't available".
        const agentCommands = chat.commands ?? []
        if (
          chat.agentId === 'claude' &&
          agentCommands.length > 0 &&
          !agentCommands.some((c) => c.name.toLowerCase() === cmd)
        ) {
          setCliNotice(`/${cmd} 在聊天里不可用，输入 /help 查看可用命令。`)
          return false
        }
      }
    }

    scrollToBottom('auto')
    void sendOutgoing(chatId, { systemUser, text, attachments })
  }

  const handleRenameSubmit = async () => {
    const next = titleDraft.trim()
    setRenaming(false)
    if (!next || next === chat?.title) return
    await updateChat(chatId, { systemUser, title: next })
  }

  const handleConfirmEndSession = async () => {
    setConfirmDelete(false)
    if (running) {
      await stopTurn(chatId, systemUser).catch(() => {})
    }
    await updateChat(chatId, { systemUser, archived: true })
    onDeleted?.(chatId)
  }

  const selectOptions = useMemo(
    () =>
      (chat?.configOptions ?? []).filter(
        (opt): opt is Extract<NonNullable<typeof chat>['configOptions'][number], { type: 'select' }> =>
          opt.type === 'select' && opt.category !== 'mode' && opt.id !== 'mode'
      ),
    [chat?.configOptions]
  )

  const primaryModelOption = useMemo(
    () => selectOptions.find((opt) => resolveOptionKind(opt) === 'model') ?? selectOptions[0] ?? null,
    [selectOptions]
  )

  const secondarySelectOptions = useMemo(
    () => selectOptions.filter((opt) => opt.id !== primaryModelOption?.id),
    [selectOptions, primaryModelOption]
  )

  const currentModelLabel = useMemo(() => {
    if (!primaryModelOption) return undefined
    const choices = normalizeOptionGroups(primaryModelOption.options).flatMap((g) => g.choices)
    return choices.find((c) => c.value === primaryModelOption.currentValue)?.name ?? primaryModelOption.currentValue
  }, [primaryModelOption])

  if (!chat && loading) {
    return (
      <div className="flex h-full flex-col bg-base p-6" data-testid="chat-pane-loading">
        <div className="w-full space-y-4 animate-pulse">
          <div className="h-5 w-44 rounded bg-surface" />
          <div className="h-16 w-3/4 rounded-lg bg-surface" />
          <div className="ml-auto h-12 w-1/2 rounded-lg bg-surface" />
        </div>
      </div>
    )
  }

  if (!chat) {
    return (
      <div className="flex h-full flex-col items-center justify-center gap-3 bg-base p-6 text-sm text-secondary">
        <p>{error || '会话不存在或已被删除'}</p>
        <button
          type="button"
          onClick={() => void loadChatDetail(chatId, systemUser)}
          className="rounded border border-border bg-surface px-3 py-1.5 text-xs text-primary hover:bg-hover"
        >
          重试加载
        </button>
      </div>
    )
  }

  const handleUploadFiles = async (files: File[]): Promise<ChatAttachment[]> => {
    if (!chat || files.length === 0) return []
    const ctx = { sessionId: chatPanelId(chatId), systemUser: systemUser || chat.systemUser }
    const nodes = uploadNodesFromFiles(files)
    const uploadedPaths = await uploadToUserUploads(ctx, chat.cwd, nodes)
    return uploadedPaths.map((uploadedPath, idx) => {
      const name = basename(uploadedPath)
      const matchedFile = files[idx] ?? files.find((f) => f.name === name)
      return {
        id: uploadedPath,
        name,
        path: uploadedPath,
        mime: matchedFile?.type || undefined,
      }
    })
  }

  const hasMobileModelControls =
    selectOptions.length > 0 || Boolean(chat?.modes && chat.modes.available.length > 0)

  const isLoadingInitialMessages = !detail && loading && Boolean(summary?.lastMessagePreview)
  const isEmpty = !isLoadingInitialMessages && messages.length === 0 && !liveTurn && outgoing.length === 0
  // Older messages not in the list: still on the server, or loaded but not mounted.
  const olderCount =
    detail?.totalMessages === undefined
      ? 0
      : mountedStart + Math.max(0, detail.totalMessages - messages.length)

  const activeSubagentTask = activeSubagentId
    ? backgroundTasks.find((t) => t.id === activeSubagentId) ?? null
    : null

  return (
    <div
      className={`relative flex h-full flex-col overflow-hidden ${isEmpty ? 'ab-chat-home-bg' : 'bg-base'}`}
      data-testid="chat-pane"
      data-empty={isEmpty ? 'true' : undefined}
    >
      {/* Header */}
      <header
        className={`flex min-h-[56px] shrink-0 items-center justify-between border-b px-[4px] md:h-[42px] md:min-h-0 md:gap-[10px] md:px-[12px] ${
          isEmpty
            ? 'border-transparent bg-transparent md:border-border'
            : 'border-border-subtle/50 bg-base md:border-border'
        }`}
      >
        <div className="flex min-w-0 flex-1 items-center md:gap-[10px]">
          {mobileHeaderLeft}

          {/* Mobile top-bar trigger: Agent icon + session title (+ subtle model subtitle) */}
          <button
            type="button"
            onClick={() => {
              setExpandedAccordionId(null)
              setMobileModelSheetOpen((v) => !v)
            }}
            data-testid="mobile-top-model-trigger"
            aria-expanded={mobileModelSheetOpen}
            aria-label="选择模型与执行模式"
            className="flex min-h-[44px] min-w-0 items-center gap-[7px] rounded-[8px] px-[4px] text-left transition-colors active:bg-hover md:hidden"
          >
            <span className="relative flex h-5 w-5 shrink-0 items-center justify-center">
              <AgentIcon agentType={chat.agentId as AgentType} className="h-5 w-5 text-primary" />
              <span
                className={`absolute -bottom-0.5 -right-0.5 h-2 w-2 rounded-full ring-2 ring-base ${
                  waitingPermission
                    ? 'bg-approval'
                    : running
                      ? 'bg-working animate-pulse'
                      : 'bg-waiting'
                }`}
                title={waitingPermission ? waitingLabel : running ? '运行中' : '等待输入'}
                aria-label={waitingPermission ? waitingLabel : running ? '运行中' : '等待输入'}
                data-testid="chat-header-status-dot"
              />
            </span>
            <div className="min-w-0 flex-1">
              <div className="truncate text-[15px] font-medium leading-tight text-primary">
                {chat.title}
              </div>
              <div className="mt-[2px] flex items-center gap-[4px] text-[11px] leading-tight text-muted">
                <span className="truncate">{currentModelLabel || agentName}</span>
                <ChevronDownIcon
                  className={`h-[12px] w-[12px] shrink-0 transition-transform duration-150 ${
                    mobileModelSheetOpen ? 'rotate-180' : ''
                  }`}
                />
              </div>
            </div>
          </button>

          {/* Desktop workspace folder pill & chat title */}
          <button
            type="button"
            onClick={handleOpenWorkspaceFiles}
            title={chat.cwd}
            className="hidden h-[24px] shrink-0 items-center gap-[6px] rounded-[6px] border border-border bg-elevated px-[8px] text-secondary transition-colors hover:bg-hover hover:text-primary md:inline-flex"
          >
            <FolderIcon width={13} height={13} className="text-muted" />
            <span className="max-w-[140px] truncate font-mono text-[11px]">{basename(chat.cwd)}</span>
          </button>

          {renaming ? (
            <input
              type="text"
              autoFocus
              value={titleDraft}
              onChange={(e) => setTitleDraft(e.target.value)}
              onBlur={() => void handleRenameSubmit()}
              onKeyDown={(e) => {
                if (e.key === 'Enter') void handleRenameSubmit()
                if (e.key === 'Escape') setRenaming(false)
              }}
              className="h-7 min-w-0 flex-1 max-w-xs rounded border border-border bg-surface px-2 text-sm text-primary focus:border-secondary focus:outline-none"
            />
          ) : (
            <h2
              className="hidden min-w-0 truncate text-[13px] font-medium text-primary md:block"
              title={chat.title}
            >
              {chat.title}
            </h2>
          )}
        </div>

        <div className="relative flex shrink-0 items-center md:gap-[10px]">
          {mobileHeaderRight}
          {onToggleBottomTerminal && (
            <button
              type="button"
              onClick={onToggleBottomTerminal}
              aria-label="打开终端"
              data-testid="chat-mobile-toggle-terminal"
              className="flex size-[44px] items-center justify-center rounded-full text-secondary active:bg-hover active:text-primary md:hidden"
            >
              <TerminalIcon width={22} height={22} />
            </button>
          )}
          <span className="hidden h-[24px] items-center gap-[6px] rounded-[6px] bg-elevated px-[8px] text-[11px] text-secondary md:inline-flex">
            <AgentIcon agentType={chat.agentId as AgentType} className="size-[12px]" />
            <span>{agentName}</span>
          </span>

          <button
            type="button"
            onClick={() => setMenuOpen((v) => !v)}
            aria-label="更多会话操作"
            className="flex size-[44px] items-center justify-center rounded-full text-secondary hover:bg-hover hover:text-primary md:size-[26px] md:rounded-[6px]"
          >
            <DotsHorizontalIcon className="size-[20px] md:size-[15px]" />
          </button>

          {menuOpen && (
            <SessionMenu
              actions={{
                ...chatMenuActions(chat, {
                  onRename: () => {
                    setTitleDraft(chat.title)
                    setRenaming(true)
                  },
                  onTogglePin: () => void updateChat(chatId, { systemUser, pinned: !chat.pinned }),
                  onFork: () => void forkChat(chatId, systemUser).then((forked) => onForked?.(forked.id)),
                  onEnd: () => setConfirmDelete(true),
                  onSwitchToTmux,
                }),
                resume: () => openResumeModal(''),
                exportMarkdown: () => exportChatAsMarkdown(chat.title, messages),
              }}
              isPinned={chat.pinned}
              onClose={closeMenu}
            />
          )}
        </div>
      </header>

      {/* CLI Command Feedback Banner */}
      {cliNotice && (
        <div
          className="flex items-start justify-between gap-2 border-b border-accent/30 bg-accent/10 px-4 py-2 text-xs leading-5 text-primary"
          data-testid="chat-cli-notice"
        >
          <span className="min-w-0 whitespace-pre-wrap break-words">{cliNotice}</span>
          <button
            type="button"
            onClick={() => setCliNotice(null)}
            aria-label="关闭命令提示"
            className="shrink-0 rounded p-0.5 text-secondary hover:bg-hover hover:text-primary"
          >
            <XCloseIcon className="h-3.5 w-3.5" />
          </button>
        </div>
      )}

      {/* Error Banner */}
      {error && (
        <div className="flex items-center justify-between gap-2 border-b border-danger/40 bg-danger/10 px-4 py-2 text-xs text-danger">
          <span className="min-w-0 truncate">{error}</span>
          <button
            type="button"
            onClick={() => clearError(chatId)}
            aria-label="关闭错误提示"
            className="shrink-0 rounded p-0.5 hover:bg-danger/20"
          >
            <XCloseIcon className="h-3.5 w-3.5" />
          </button>
        </div>
      )}

      {/* Messages + Composer (centered hero+composer on desktop empty state, bottom composer otherwise) */}
      <div
        className={`flex min-h-0 flex-1 flex-col overflow-hidden ${
          isEmpty ? 'md:justify-center md:pb-12' : ''
        }`}
      >
      {!isEmpty && (
        <PinnedPrompt
          key={`prompt-${chatId}`}
          scrollRef={scrollRef}
          messages={messages}
          mountedStart={mountedStart}
          mountedEnd={mountedEnd}
        />
      )}

      {/* Messages */}
      <div
        ref={scrollRef}
        onScroll={handleScroll}
        onWheel={handleWheel}
        onTouchStart={handleTouchStart}
        onTouchEnd={handleTouchEnd}
        onTouchCancel={handleTouchEnd}
        className={`relative min-h-0 overflow-y-auto overscroll-y-contain [overflow-anchor:none] px-4 py-5 md:px-10 ${
          isEmpty ? 'flex-1 md:flex-none md:overflow-visible md:py-0 md:pb-3' : 'flex-1 md:py-6'
        }`}
      >
        <div
          className={`mx-auto flex w-full max-w-[880px] flex-col ${
            isEmpty ? 'min-h-full items-center justify-center pb-10 md:min-h-0 md:items-stretch md:pb-0' : 'gap-6'
          }`}
        >
          {isLoadingInitialMessages && (
            <div className="space-y-4 py-4 animate-pulse" data-testid="chat-messages-loading">
              <div className="ml-auto h-12 w-2/3 rounded-2xl bg-surface" />
              <div className="h-20 w-4/5 rounded-2xl bg-surface" />
              <div className="ml-auto h-10 w-1/2 rounded-2xl bg-surface" />
            </div>
          )}

          {(detail?.hasMoreMessages || mountedStart > 0) && (
            <div className="flex justify-center" data-testid="chat-load-older-messages">
              {loadingOlder ? (
                <div className="inline-flex items-center gap-2 rounded-full px-3 py-1 text-xs text-muted">
                  <span className="h-3 w-3 animate-spin rounded-full border-[1.5px] border-muted/40 border-t-accent" />
                  <span>正在加载更早消息...</span>
                </div>
              ) : (
                <button
                  type="button"
                  onClick={() => (mountedStart > 0 ? extendMounted() : void handleLoadOlderMessages())}
                  className="inline-flex items-center gap-1.5 rounded-full px-3 py-1 text-xs text-muted transition-colors hover:bg-hover hover:text-secondary"
                >
                  {olderCount > 0
                    ? `上滑加载更早消息（还有 ${olderCount} 条）`
                    : '上滑加载更早消息'}
                </button>
              )}
            </div>
          )}

          {isEmpty && (
            <div
              className="flex w-full max-w-md flex-col items-center justify-center px-3 text-center md:max-w-none md:items-stretch md:px-0"
              data-testid="chat-home-empty"
            >
              <div className="flex flex-col items-center justify-center md:mb-7 md:flex-row md:gap-3">
                <AgentIcon
                  agentType={chat.agentId as AgentType}
                  colorful
                  className="mb-5 h-12 w-12 shrink-0 md:mb-0 md:h-9 md:w-9"
                />
                <h1 className="max-w-[14ch] text-balance text-[28px] font-normal leading-[1.32] tracking-[-0.01em] text-primary sm:max-w-none md:text-[32px] md:font-medium">
                  需要我为你做些什么？
                </h1>
              </div>
              <div className="mt-4 flex justify-center md:mt-0 md:justify-start">
                <button
                  type="button"
                  onClick={handleOpenWorkspaceFiles}
                  title={chat.cwd}
                  data-testid="chat-home-cwd"
                  className="inline-flex max-w-full items-center gap-1.5 rounded-full border border-border-subtle bg-surface px-3 py-1 font-mono text-xs text-secondary transition-colors hover:border-border hover:bg-hover hover:text-primary md:rounded-lg md:border-transparent md:bg-transparent md:px-1.5 md:py-1 md:text-[13px] md:hover:border-transparent md:hover:bg-hover"
                >
                  <FolderIcon className="h-3.5 w-3.5 shrink-0 text-muted md:h-4 md:w-4" />
                  <span className="truncate">{chat.cwd}</span>
                </button>
              </div>
            </div>
          )}

          {mountedMessages.map((message) => {
            if (message.role === 'user') {
              return (
                <div key={message.id} data-chat-message-id={message.id}>
                  <UserMessageBubble
                    message={message}
                    onOpenFile={handleOpenFile}
                    getAttachmentPreviewUrl={getAttachmentPreviewUrl}
                    onPreviewImage={setLightboxImage}
                  />
                </div>
              )
            }
            if (message.role === 'system') {
              return (
                <div
                  key={message.id}
                  data-chat-message-id={message.id}
                  className="flex items-center gap-3 text-xs text-muted"
                >
                  <span className="h-px flex-1 bg-border-subtle" />
                  <span>{message.content}</span>
                  <span className="h-px flex-1 bg-border-subtle" />
                </div>
              )
            }
            return (
              <div key={message.id} data-chat-message-id={message.id}>
                <AssistantMessageRow
                  message={message}
                  agentId={chat.agentId as AgentType}
                  agentName={agentName}
                  onOpenFile={handleOpenFile}
                  resolveImageUrl={resolveMarkdownImageUrl}
                  onImageOpen={handleOpenMarkdownImage}
                />
              </div>
            )
          })}

          {newestMounted && liveTurn && (
            <div className="min-w-0 space-y-2" data-testid="chat-live-turn">
              <div className="flex items-center gap-2 text-sm text-secondary">
                <AgentIcon agentType={chat.agentId as AgentType} className="h-4 w-4" />
                <span className="font-medium text-primary">{agentName}</span>
                <span className="h-1.5 w-1.5 animate-pulse rounded-full bg-working" />
              </div>
              {liveTurn.parts.length > 0 && (
                <ChatPartsView
                  parts={liveTurn.parts}
                  streaming
                  thoughtsAsText={isClaudeChat}
                  onOpenFile={handleOpenFile}
                  resolveImageUrl={resolveMarkdownImageUrl}
                  onImageOpen={handleOpenMarkdownImage}
                  onAnswerPermission={(requestId, optionId) => {
                    void answerPermission(chatId, requestId, optionId, systemUser)
                  }}
                  onAnswerQuestion={(requestId, answers) =>
                    answerQuestion(chatId, requestId, answers, systemUser)
                  }
                />
              )}
            </div>
          )}

          {newestMounted && outgoing.map((item) => (
            <UserMessageBubble
              key={item.id}
              message={{
                id: item.id,
                chatId,
                role: 'user',
                content: item.text,
                parts: [],
                attachments: item.attachments,
                createdAt: item.createdAt,
              }}
              delivery={item.status}
              onResend={handleResend}
              onOpenFile={handleOpenFile}
              getAttachmentPreviewUrl={getAttachmentPreviewUrl}
              onPreviewImage={setLightboxImage}
            />
          ))}

          {/* Stays at the bottom for the whole turn, so long tool runs never look stalled. */}
          {newestMounted && running && !waitingPermission && (
            <ChatWorkingIndicator startedAt={liveTurn?.startedAt} />
          )}
        </div>
      </div>

      {showScrollBottom && !isEmpty && (
        <button
          type="button"
          onClick={() => {
            if (detail?.hasMoreNewerMessages) {
              void loadChatDetail(chatId, chatSystemUser, { force: true, order: 'reverse' })
            }
            if (!newestMounted) showNewest()
            scrollToBottom(newestMounted && !detail?.hasMoreNewerMessages ? 'smooth' : 'auto')
          }}
          aria-label="滚动到底部"
          className="absolute bottom-28 right-5 z-10 flex size-[44px] items-center justify-center rounded-full border border-border bg-elevated text-secondary shadow-md hover:bg-hover hover:text-primary md:bottom-32 md:right-6 md:size-9"
        >
          <ArrowDownIcon className="h-5 w-5 md:h-4 md:w-4" />
        </button>
      )}

      {/* Progress that the chat's scripts report through the barkeep plugin */}
      {isClaudeChat && (
        <ChatProgress
          key={`progress-${chatId}`}
          chatId={chatId}
          systemUser={chatSystemUser}
          busy={running || hasActiveBackgroundTasks}
          scope={cliCommands.progressScope}
          onScopeChange={cliCommands.setProgressScope}
        />
      )}

      {/* Live background shells, monitors, and subagents */}
      <ChatBackgroundTasksBar
        chatId={chatId}
        systemUser={chatSystemUser}
        tasks={backgroundTasks}
        onEnterSubagent={(taskId) => {
          savedSubagentScrollTopRef.current = scrollRef.current?.scrollTop ?? null
          setActiveSubagentId(taskId)
        }}
        onStopTask={(taskId) => stopBackgroundTask(chatId, taskId, chatSystemUser)}
        onOpenFile={(filePath) => handleOpenFile(filePath)}
      />

      {/* Composer */}
      <ChatComposer
        key={chatId}
        running={running}
        agentName={agentName}
        configOptions={chat.configOptions}
        modes={chat.modes}
        commands={mergedCommands}
        queuedMessages={queuedMessages}
        transparentBackground={isEmpty}
        initialText={getComposerSeed(chatId)}
        onTextChange={(text) => (text ? seedComposer(chatId, text) : clearComposerSeed(chatId))}
        toolbarAccessory={isClaudeChat ? <ChatProgressRing chatId={chatId} /> : undefined}
        onSend={handleSend}
        onUploadFiles={handleUploadFiles}
        getAttachmentPreviewUrl={getAttachmentPreviewUrl}
        onPreviewImage={setLightboxImage}
        onRemoveQueued={(queuedId) => void removeQueuedMessage(chatId, queuedId, systemUser)}
        onPromoteQueued={(queuedId) => void promoteQueuedMessage(chatId, queuedId, systemUser)}
        onOpenModelSheet={() => setMobileModelSheetOpen(true)}
        onOpenFiles={handleOpenWorkspaceFiles}
        currentModelLabel={currentModelLabel}
        onStop={() => void stopTurn(chatId, systemUser)}
        onSelectMode={(modeId) => {
          const modeName = chat.modes?.available.find((m) => m.id === modeId)?.name ?? modeId
          void updateChat(chatId, { systemUser: chatSystemUser, modeId })
            .then(() => {
              setCliNotice(
                running
                  ? `已选择执行模式 ${modeName}，将在下一轮生效。`
                  : `已切换执行模式为 ${modeName}。`
              )
            })
            .catch(() => {})
        }}
        onSelectConfigOption={(configId, value) => {
          const opt = selectOptions.find((o) => o.id === configId)
          const label = opt
            ? normalizeOptionGroups(opt.options)
                .flatMap((g) => g.choices)
                .find((c) => c.value === String(value))?.name ?? String(value)
            : String(value)
          void updateChat(chatId, {
            systemUser: chatSystemUser,
            configOption: { id: configId, value },
          })
            .then(() => {
              setCliNotice(
                running ? `已选择 ${label}，将在下一轮生效。` : `已切换为 ${label}。`
              )
            })
            .catch(() => {})
        }}
      />
      </div>

      {/* Mobile Top-Bar Floating Model Dropdown Card (Gemini style) */}
      {mobileModelSheetOpen && (
        <>
          <div
            className="fixed inset-0 z-40 bg-black/35 md:hidden"
            onClick={() => setMobileModelSheetOpen(false)}
            aria-hidden="true"
          />
          <div
            role="dialog"
            aria-modal="true"
            aria-label="模型与思考等级"
            data-testid="mobile-model-sheet"
            className="fixed left-12 top-[58px] z-50 flex max-h-[72dvh] w-[268px] max-w-[calc(100vw-3.5rem)] flex-col overflow-hidden rounded-[24px] border border-border bg-elevated shadow-2xl md:hidden"
          >
            {/* Block 1: Scrollable model list (independent from pinned bottom controls) */}
            <div className="mobile-scroll-y min-h-0 flex-1 overflow-y-auto py-2" data-testid="mobile-model-list-scroll">
              {!hasMobileModelControls && (
                <div className="px-5 py-3.5 text-xs leading-5 text-secondary">
                  当前使用 {agentName} 默认模型；发送首条消息或会话就绪后，可选模型与思考等级会显示在这里。
                </div>
              )}

              {/* Primary model list with aligned left-gutter checkmark */}
              {primaryModelOption && (
                <div>
                  {normalizeOptionGroups(primaryModelOption.options).map((group, gIdx) => (
                    <div key={group.label ?? `pm-${gIdx}`}>
                      {group.label && (
                        <div className="pl-12 pr-4 pt-2 pb-1 text-[11px] font-medium text-muted">
                          {group.label}
                        </div>
                      )}
                      {group.choices.map((choice) => {
                        const active = choice.value === primaryModelOption.currentValue
                        const subtitle =
                          choice.description ||
                          (choice.value && choice.value !== choice.name ? choice.value : undefined)
                        return (
                          <button
                            key={choice.value}
                            type="button"
                            onClick={() => {
                              setMobileModelSheetOpen(false)
                              void updateChat(chatId, {
                                systemUser: chatSystemUser,
                                configOption: { id: primaryModelOption.id, value: choice.value },
                              })
                                .then(() => {
                                  setCliNotice(
                                    running
                                      ? `已选择模型 ${choice.name}，将在下一轮生效。`
                                      : `已切换模型为 ${choice.name}。`
                                  )
                                })
                                .catch(() => {})
                            }}
                            className="flex min-h-[52px] w-full items-center gap-2.5 px-4 py-2 text-left transition-colors active:bg-hover"
                          >
                            <span className="flex w-6 shrink-0 items-center justify-center">
                              {active && <CheckIcon className="h-[18px] w-[18px] text-primary" />}
                            </span>
                            <div className="min-w-0 flex-1">
                              <div className="truncate text-[15px] font-medium leading-5 text-primary">
                                {choice.name}
                              </div>
                              {subtitle && (
                                <div className="mt-0.5 line-clamp-2 text-xs leading-4 text-muted">
                                  {subtitle}
                                </div>
                              )}
                            </div>
                          </button>
                        )
                      })}
                    </div>
                  ))}
                </div>
              )}
            </div>

            {/* Block 2: Pinned non-scrolling bottom parameters (思考等级 / Fast mode / 执行模式) */}
            {(secondarySelectOptions.length > 0 || (chat.modes && chat.modes.available.length > 0)) && (
              <div
                className="shrink-0 border-t border-border bg-elevated px-2 py-1.5"
                data-testid="mobile-model-pinned-controls"
              >
                {secondarySelectOptions.map((opt, idx) => {
                  const groups = normalizeOptionGroups(opt.options)
                  const allChoices = groups.flatMap((g) => g.choices)
                  if (allChoices.length === 0) return null
                  const expanded = expandedAccordionId === opt.id
                  const currentName =
                    allChoices.find((c) => c.value === opt.currentValue)?.name ?? opt.currentValue
                  const displayTitle =
                    resolveOptionKind(opt) === 'effort' && /thought|reason|effort/i.test(opt.name)
                      ? '思考等级'
                      : opt.name
                  return (
                    <div
                      key={opt.id}
                      className={idx > 0 ? 'mt-0.5 border-t border-border-subtle pt-0.5' : ''}
                    >
                      <button
                        type="button"
                        onClick={() => setExpandedAccordionId((cur) => (cur === opt.id ? null : opt.id))}
                        aria-expanded={expanded}
                        data-testid={`mobile-accordion-${opt.id}`}
                        className="flex min-h-[44px] w-full items-center justify-between gap-2 rounded-xl px-3 py-1.5 text-left transition-colors active:bg-hover"
                      >
                        <span className="text-[14px] font-medium text-primary">{displayTitle}</span>
                        <span className="flex items-center gap-1.5 text-xs text-muted">
                          <span className="max-w-[90px] truncate">{currentName}</span>
                          <ChevronDownIcon
                            className={`h-4 w-4 shrink-0 transition-transform duration-150 ${
                              expanded ? 'rotate-180' : ''
                            }`}
                          />
                        </span>
                      </button>
                      {expanded && (
                        <div className="mobile-scroll-y max-h-[28dvh] overflow-y-auto pb-1">
                          {allChoices.map((choice) => {
                            const active = choice.value === opt.currentValue
                            return (
                              <button
                                key={choice.value}
                                type="button"
                                onClick={() => {
                                  setMobileModelSheetOpen(false)
                                  void updateChat(chatId, {
                                    systemUser: chatSystemUser,
                                    configOption: { id: opt.id, value: choice.value },
                                  })
                                    .then(() => {
                                      setCliNotice(
                                        running
                                          ? `已选择 ${displayTitle}：${choice.name}，将在下一轮生效。`
                                          : `已切换 ${displayTitle} 为 ${choice.name}。`
                                      )
                                    })
                                    .catch(() => {})
                                }}
                                className="flex min-h-[42px] w-full items-center gap-2.5 rounded-xl px-2 py-1.5 text-left transition-colors active:bg-hover"
                              >
                                <span className="flex w-6 shrink-0 items-center justify-center">
                                  {active && <CheckIcon className="h-4 w-4 text-primary" />}
                                </span>
                                <div className="min-w-0 flex-1">
                                  <div className="truncate text-sm font-medium text-primary">
                                    {choice.name}
                                  </div>
                                  {choice.description && (
                                    <div className="mt-0.5 line-clamp-2 text-xs text-muted">
                                      {choice.description}
                                    </div>
                                  )}
                                </div>
                              </button>
                            )
                          })}
                        </div>
                      )}
                    </div>
                  )
                })}

                {chat.modes && chat.modes.available.length > 0 && (
                  <div
                    className={
                      secondarySelectOptions.length > 0
                        ? 'mt-0.5 border-t border-border-subtle pt-0.5'
                        : ''
                    }
                  >
                    <button
                      type="button"
                      onClick={() =>
                        setExpandedAccordionId((cur) => (cur === '__mode__' ? null : '__mode__'))
                      }
                      aria-expanded={expandedAccordionId === '__mode__'}
                      data-testid="mobile-accordion-mode"
                      className="flex min-h-[44px] w-full items-center justify-between gap-2 rounded-xl px-3 py-1.5 text-left transition-colors active:bg-hover"
                    >
                      <span className="text-[14px] font-medium text-primary">执行模式</span>
                      <span className="flex items-center gap-1.5 text-xs text-muted">
                        <span className="max-w-[90px] truncate">
                          {chat.modes.available.find((m) => m.id === chat.modes?.current)?.name ??
                            chat.modes.current}
                        </span>
                        <ChevronDownIcon
                          className={`h-4 w-4 shrink-0 transition-transform duration-150 ${
                            expandedAccordionId === '__mode__' ? 'rotate-180' : ''
                          }`}
                        />
                      </span>
                    </button>
                    {expandedAccordionId === '__mode__' && (
                      <div className="mobile-scroll-y max-h-[28dvh] overflow-y-auto pb-1">
                        {chat.modes.available.map((mode) => {
                          const active = mode.id === chat.modes?.current
                          return (
                            <button
                              key={mode.id}
                              type="button"
                              onClick={() => {
                                setMobileModelSheetOpen(false)
                                void updateChat(chatId, {
                                  systemUser: chatSystemUser,
                                  modeId: mode.id,
                                })
                                  .then(() => {
                                    setCliNotice(
                                      running
                                        ? `已选择执行模式 ${mode.name}，将在下一轮生效。`
                                        : `已切换执行模式为 ${mode.name}。`
                                    )
                                  })
                                  .catch(() => {})
                              }}
                              className="flex min-h-[42px] w-full items-center gap-2.5 rounded-xl px-2 py-1.5 text-left transition-colors active:bg-hover"
                            >
                              <span className="flex w-6 shrink-0 items-center justify-center">
                                {active && <CheckIcon className="h-4 w-4 text-primary" />}
                              </span>
                              <div className="min-w-0 flex-1">
                                <div className="truncate text-sm font-medium text-primary">
                                  {mode.name}
                                </div>
                                {mode.description && (
                                  <div className="mt-0.5 line-clamp-2 text-xs text-muted">
                                    {mode.description}
                                  </div>
                                )}
                              </div>
                            </button>
                          )
                        })}
                      </div>
                    )}
                  </div>
                )}
              </div>
            )}
          </div>
        </>
      )}

      {/* Centered Resume Historical Session Modal (/resume) */}
      {resumeModalOpen && (
        <div
          className="fixed inset-0 z-50 flex items-center justify-center bg-black/55 p-4"
          onClick={() => setResumeModalOpen(false)}
        >
          <div
            role="dialog"
            aria-modal="true"
            aria-labelledby="resume-chat-title"
            data-testid="chat-resume-modal"
            className="flex max-h-[80dvh] w-full max-w-lg flex-col overflow-hidden rounded-xl border border-border bg-elevated shadow-2xl"
            onClick={(e) => e.stopPropagation()}
          >
            <div className="flex shrink-0 items-center justify-between border-b border-border-subtle px-4 py-3">
              <div className="flex items-center gap-2">
                <ClockRewindIcon className="h-4 w-4 text-accent" />
                <h3 id="resume-chat-title" className="text-sm font-semibold text-primary">
                  恢复历史会话
                </h3>
              </div>
              <button
                type="button"
                onClick={() => setResumeModalOpen(false)}
                aria-label="关闭恢复会话弹窗"
                className="flex h-8 w-8 items-center justify-center rounded-md text-muted hover:bg-hover hover:text-primary"
              >
                <XCloseIcon className="h-4 w-4" />
              </button>
            </div>

            <div className="flex shrink-0 flex-wrap items-center gap-2 border-b border-border-subtle px-4 py-2.5">
              <div className="relative min-w-0 flex-1">
                <SearchSmIcon className="pointer-events-none absolute left-2.5 top-1/2 h-3.5 w-3.5 -translate-y-1/2 text-muted" />
                <input
                  type="text"
                  autoFocus
                  value={resumeQuery}
                  onChange={(e) => setResumeQuery(e.target.value)}
                  placeholder="搜索会话标题或目录..."
                  data-testid="chat-resume-search"
                  className="h-9 w-full rounded-md border border-border bg-base pl-8 pr-3 text-sm text-primary placeholder:text-muted focus:border-secondary focus:outline-none md:h-8 md:text-xs"
                />
              </div>
              <div className="inline-flex shrink-0 rounded-md border border-border bg-surface p-0.5 text-xs">
                <button
                  type="button"
                  onClick={() => {
                    if (!resumeAllCwds) return
                    setResumeAllCwds(false)
                    void loadResumableSessions(false)
                  }}
                  className={`rounded px-2.5 py-1 font-medium transition-colors ${
                    !resumeAllCwds ? 'bg-elevated text-primary shadow-sm' : 'text-secondary hover:text-primary'
                  }`}
                >
                  当前目录
                </button>
                <button
                  type="button"
                  onClick={() => {
                    if (resumeAllCwds) return
                    setResumeAllCwds(true)
                    void loadResumableSessions(true)
                  }}
                  className={`rounded px-2.5 py-1 font-medium transition-colors ${
                    resumeAllCwds ? 'bg-elevated text-primary shadow-sm' : 'text-secondary hover:text-primary'
                  }`}
                >
                  全部目录
                </button>
              </div>
            </div>

            <div className="min-h-0 flex-1 overflow-y-auto overscroll-contain p-2">
              {resumeError && (
                <div className="mb-2 flex items-center justify-between gap-2 rounded-lg border border-danger/30 bg-danger/10 px-3 py-2 text-xs text-danger">
                  <span className="min-w-0 flex-1 break-words">{resumeError}</span>
                  <button
                    type="button"
                    onClick={() => void loadResumableSessions(resumeAllCwds)}
                    className="shrink-0 rounded border border-danger/40 px-2 py-0.5 font-medium hover:bg-danger/15"
                  >
                    重试
                  </button>
                </div>
              )}

              {resumeLoading ? (
                <div className="space-y-2 p-2 animate-pulse" data-testid="chat-resume-loading">
                  <div className="h-12 rounded-lg bg-surface" />
                  <div className="h-12 rounded-lg bg-surface" />
                  <div className="h-12 rounded-lg bg-surface" />
                </div>
              ) : filteredResumeSessions.length === 0 ? (
                <div className="flex flex-col items-center justify-center gap-2.5 py-10 text-center">
                  <p className="text-xs text-secondary">
                    {resumeQuery.trim()
                      ? '没有匹配的历史会话'
                      : resumeAllCwds
                        ? '暂无可恢复的历史会话'
                        : '当前目录下暂无可恢复的历史会话'}
                  </p>
                  {!resumeAllCwds && !resumeQuery.trim() && (
                    <button
                      type="button"
                      onClick={() => {
                        setResumeAllCwds(true)
                        void loadResumableSessions(true)
                      }}
                      className="rounded-md border border-border bg-surface px-3 py-1.5 text-xs text-primary hover:bg-hover"
                    >
                      查看全部目录
                    </button>
                  )}
                </div>
              ) : (
                <div className="space-y-1">
                  {filteredResumeSessions.map((item) => {
                    const isBusy = resumingId === item.sessionId
                    const tag = item.archived
                      ? '已归档'
                      : item.existingChatId
                        ? '已有会话'
                        : '本地会话'
                    return (
                      <button
                        key={`${item.existingChatId ?? 'remote'}-${item.sessionId}`}
                        type="button"
                        disabled={Boolean(resumingId)}
                        onClick={() => void handlePickResumeSession(item)}
                        data-testid={`resume-session-item-${item.sessionId}`}
                        className="flex min-h-[52px] w-full items-center justify-between gap-3 rounded-lg px-3 py-2 text-left transition-colors hover:bg-hover disabled:opacity-60"
                      >
                        <div className="min-w-0 flex-1">
                          <div className="truncate text-sm font-medium text-primary md:text-xs">
                            {item.title}
                          </div>
                          <div className="mt-0.5 flex items-center gap-2 text-[11px] text-muted">
                            <span className="rounded bg-surface px-1.5 py-0.5 text-[10px] text-secondary">
                              {tag}
                            </span>
                            {resumeAllCwds && item.cwd && (
                              <span className="min-w-0 truncate font-mono">{item.cwd}</span>
                            )}
                          </div>
                        </div>
                        <div className="shrink-0 text-right">
                          {isBusy ? (
                            <span className="inline-block h-4 w-4 animate-spin rounded-full border-2 border-muted border-t-accent" />
                          ) : item.updatedAt ? (
                            <span className="text-[11px] tabular-nums text-muted">
                              {formatRelativeTime(item.updatedAt)}
                            </span>
                          ) : null}
                        </div>
                      </button>
                    )
                  })}
                </div>
              )}
            </div>
          </div>
        </div>
      )}

      {/* Image Lightbox Modal */}
      {lightboxImage && (
        <ImageLightbox
          src={lightboxImage.url}
          alt={lightboxImage.name}
          title={lightboxImage.name}
          ariaLabel={`图片预览 ${lightboxImage.name}`}
          closeLabel="关闭图片预览"
          dataTestId="chat-image-lightbox"
          onClose={() => setLightboxImage(null)}
        />
      )}

      {/* /logout confirmation and /rewind picker */}
      {cliCommands.dialogs}

      {/* Centered End Session (Move to History) Confirmation Modal */}
      {confirmDelete && (
        <EndChatDialog
          title={chat.title}
          onConfirm={() => void handleConfirmEndSession()}
          onCancel={() => setConfirmDelete(false)}
        />
      )}
      {activeSubagentTask && (
        <div className="absolute inset-0 z-30 bg-base">
          <SubagentSessionView
            chatId={chatId}
            systemUser={chatSystemUser}
            parentTitle={chat.title}
            task={activeSubagentTask}
            thoughtsAsText={isClaudeChat}
            onBack={() => setActiveSubagentId(null)}
            onStopTask={(taskId) => stopBackgroundTask(chatId, taskId, chatSystemUser)}
            onOpenFile={handleOpenFile}
          />
        </div>
      )}
      {fileViewer.viewer}
    </div>
  )
}
