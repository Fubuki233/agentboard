/**
 * NewSessionPage.tsx - Where a session starts, laid out after the AgentWebUI home page
 * (github.com/HackersHostel/AgentWebUI, MIT): greeting, a large composer with an agent bar,
 * starter chips and recent chats. The chat is created when its first message is sent.
 */
import { useEffect, useMemo, useRef, useState, type ComponentType, type ReactNode } from 'react'
import { createPortal } from 'react-dom'
import {
  CheckDone01Icon,
  ChevronRightIcon,
  Code02Icon,
  Edit02Icon,
  FileSearch02Icon,
  FolderIcon,
  Lightbulb02Icon,
  TerminalBrowserIcon,
  TerminalIcon,
  XCloseIcon,
} from '@untitledui-icons/react/line'
import type { AcpAgentSummary, AcpChatSummary, ChatAttachment } from '@shared/acp'
import type { AgentType } from '@shared/types'
import { chatPanelId } from '../../lib/filePanels'
import { isLocalChatCommand } from '../../lib/localChatCommands'
import {
  FirstMessageError,
  applyOptionDraft,
  greetingForHour,
  resolveChatFolder,
  startNewChat,
  type OptionDraft,
} from '../../lib/newChatFlow'
import { newSessionDraft, readLastAgent, saveLastAgent, seedComposer } from '../../lib/newSessionDraft'
import { getChatStatusMeta } from '../../lib/sessionBoard'
import { uploadNodesFromFiles, uploadToUserUploads } from '../../lib/uploadEntries'
import { useChatStore } from '../../stores/chatStore'
import { resolveSystemUserPathPreferences, useSettingsStore } from '../../stores/settingsStore'
import { formatAgeLabel } from '../../utils/time'
import AgentIcon from '../AgentIcon'
import { DirectoryBrowser } from '../DirectoryBrowser'
import ImageLightbox from '../ImageLightbox'
import ChatComposer from './ChatComposer'
import ComposerOptionPicker, { normalizeOptionGroups, resolveOptionKind } from './ComposerOptionPicker'

export interface NewSessionPageProps {
  systemUser: string
  slot?: string
  userName?: string
  /** Folder of the session the page was opened from. */
  initialCwd?: string
  autoFocus?: boolean
  onCreated: (chatId: string) => void
  onOpenChat: (chatId: string) => void
  onCreateTerminal: (cwd: string) => void
  onOpenAdvancedTerminal: (cwd: string) => void
  onShowAllChats?: () => void
  /** Phones show a top bar with these controls. */
  headerLeft?: ReactNode
  onClose?: () => void
}

const DEFAULT_AGENTS: AcpAgentSummary[] = [
  { id: 'agy', name: 'Antigravity', available: true, running: false, busy: false, command: [] },
  { id: 'claude', name: 'Claude Code', available: true, running: false, busy: false, command: [] },
  { id: 'codex', name: 'Codex', available: true, running: false, busy: false, command: [] },
  { id: 'dsh', name: 'DeepSeek Harness', available: true, running: false, busy: false, command: [] },
]

/** `text: null` opens the file chooser instead of filling the composer. */
const STARTERS: Array<{ id: string; label: string; text: string | null; Icon: ComponentType<{ className?: string }> }> = [
  { id: 'write', label: '写作', text: '帮我写', Icon: Edit02Icon },
  { id: 'code', label: '写代码', text: '帮我写代码：', Icon: Code02Icon },
  { id: 'file', label: '分析文件', text: null, Icon: FileSearch02Icon },
  { id: 'brainstorm', label: '头脑风暴', text: '帮我围绕这个主题头脑风暴：', Icon: Lightbulb02Icon },
  { id: 'plan', label: '制定计划', text: '帮我制定分步计划：', Icon: CheckDone01Icon },
]

const RECENT_CHATS = 3
const FOLDER_CHOICES = 6
const CHIP_CLASS =
  'inline-flex h-11 items-center gap-1.5 rounded-full border border-border px-4 text-[13px] text-secondary transition-colors hover:bg-hover hover:text-primary disabled:opacity-50 md:h-[34px] md:px-3.5'

const EMPTY_DRAFT: OptionDraft = { options: {} }
let localFileCount = 0

function basename(path: string): string {
  return path.replace(/\/+$/, '').split('/').pop() || path
}

/** Swaps the starter at the front of the text and keeps what the user typed after it. */
function withStarter(text: string, starter: string): string {
  const current = STARTERS.find((item) => item.text && text.startsWith(item.text))?.text ?? ''
  return starter + text.slice(current.length)
}

function BarDivider() {
  return <ChevronRightIcon className="hidden h-3 w-3 shrink-0 text-muted md:block" aria-hidden="true" />
}

export default function NewSessionPage({
  systemUser,
  slot,
  userName,
  initialCwd,
  autoFocus,
  onCreated,
  onOpenChat,
  onCreateTerminal,
  onOpenAdvancedTerminal,
  onShowAllChats,
  headerLeft,
  onClose,
}: NewSessionPageProps) {
  const loadedAgents = useChatStore((state) => state.agents)
  const loadAgents = useChatStore((state) => state.loadAgents)
  const chats = useChatStore((state) => state.chats)

  const systemUserPaths = useSettingsStore((state) => state.systemUserPaths)
  const legacyDefaultProjectDir = useSettingsStore((state) => state.defaultProjectDir)
  const legacyLastProjectPath = useSettingsStore((state) => state.lastProjectPath)
  const legacyRecentPaths = useSettingsStore((state) => state.recentPaths)
  const addRecentPath = useSettingsStore((state) => state.addSystemUserRecentPath)
  const paths = resolveSystemUserPathPreferences(systemUserPaths, systemUser, {
    defaultProjectDir: legacyDefaultProjectDir,
    lastProjectPath: legacyLastProjectPath,
    recentPaths: legacyRecentPaths,
  })

  const [pickedAgentId, setPickedAgentId] = useState(readLastAgent)
  const [drafts, setDrafts] = useState(newSessionDraft.optionsByAgent)
  const [pickedCwd, setPickedCwd] = useState<string | null>(null)
  const [openPickerId, setOpenPickerId] = useState<string | null>(null)
  const [browsing, setBrowsing] = useState(false)
  const [starting, setStarting] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [prefill, setPrefill] = useState<{ text: string | null; nonce: number }>()
  const [preview, setPreview] = useState<{ url: string; name: string } | null>(null)
  const localFiles = useRef(new Map<string, File>())
  /** The chat whose first message failed, with what was asked for, so a retry reuses it. */
  const failedChat = useRef<{ chat: AcpChatSummary; agentId: string; cwd: string } | null>(null)

  useEffect(() => {
    void loadAgents(systemUser)
  }, [loadAgents, systemUser])

  const agents = loadedAgents.length > 0 ? loadedAgents : DEFAULT_AGENTS
  const agent =
    agents.find((item) => item.id === pickedAgentId && item.available) ??
    agents.find((item) => item.available) ??
    agents[0]
  const draft = drafts[agent.id] ?? EMPTY_DRAFT
  const configOptions = useMemo(() => applyOptionDraft(agent.configOptions ?? [], draft), [agent.configOptions, draft])
  const modes = agent.modes?.available.length ? agent.modes : null
  const modeId = modes?.available.some((mode) => mode.id === draft.modeId) ? draft.modeId! : modes?.current

  const cwd = pickedCwd ?? (initialCwd || paths.lastProjectPath || paths.defaultProjectDir || '')
  const folders = [...new Set([cwd, ...paths.recentPaths])].slice(0, FOLDER_CHOICES)

  // Slash commands belong to a session, so offer those of this agent's latest chat.
  const commands = useMemo(
    () => chats.find((chat) => chat.agentId === agent.id && chat.commands.length > 0)?.commands ?? [],
    [agent.id, chats]
  )

  // The chat being started joins the store at once; keep it out of the list on its way out.
  const recentRef = useRef<AcpChatSummary[]>([])
  if (!starting) {
    recentRef.current = chats
      .filter((chat) => !chat.archived)
      .sort((a, b) => Date.parse(b.updatedAt) - Date.parse(a.updatedAt))
      .slice(0, RECENT_CHATS)
  }

  const changeDraft = (change: (current: OptionDraft) => OptionDraft) => {
    const next = { ...drafts, [agent.id]: change(draft) }
    newSessionDraft.optionsByAgent = next
    setDrafts(next)
  }

  const picker = (id: string) => ({
    id,
    disabled: starting,
    menuPlacement: 'below' as const,
    open: openPickerId === id,
    onToggle: () => setOpenPickerId((current) => (current === id ? null : id)),
    onClose: () => setOpenPickerId(null),
  })

  const holdFiles = async (files: File[]): Promise<ChatAttachment[]> =>
    files.map((file) => {
      const path = `local-file:${++localFileCount}/${file.name}`
      localFiles.current.set(path, file)
      return { id: path, name: file.name, path, mime: file.type || undefined }
    })

  const handleSend = async (text: string, attachments: ChatAttachment[]): Promise<boolean> => {
    const store = useChatStore.getState()
    const leftover = failedChat.current
    failedChat.current = null
    const reuseChat = leftover?.agentId === agent.id && leftover.cwd === cwd ? leftover.chat : undefined
    if (leftover && !reuseChat) void store.deleteChat(leftover.chat.id, systemUser).catch(() => {})

    setStarting(true)
    setError(null)
    try {
      let chat: AcpChatSummary
      const folder = reuseChat ? cwd : await resolveChatFolder(cwd, systemUser)
      if (attachments.length === 0 && isLocalChatCommand(text)) {
        chat = reuseChat ?? (await store.createChat({ systemUser, slot, agentId: agent.id, cwd: folder }))
        seedComposer(chat.id, text)
      } else {
        chat = await startNewChat(
          { systemUser, slot, agentId: agent.id, cwd: folder, text, attachments, files: localFiles.current, draft, reuseChat },
          {
            createChat: store.createChat,
            updateChat: store.updateChat,
            deleteChat: store.deleteChat,
            sendMessage: store.sendMessage,
            uploadFiles: async (target, files) => {
              const uploaded = await uploadToUserUploads(
                { sessionId: chatPanelId(target.id), systemUser: systemUser || target.systemUser },
                target.cwd,
                uploadNodesFromFiles(files)
              )
              return uploaded.map((path, index) => ({
                id: path,
                name: basename(path),
                path,
                mime: files[index]?.type || undefined,
              }))
            },
          }
        )
      }
      saveLastAgent(agent.id)
      if (chat.cwd) addRecentPath(systemUser, chat.cwd)
      localFiles.current.clear()
      newSessionDraft.text = ''
      onCreated(chat.id)
      return true
    } catch (err) {
      if (err instanceof FirstMessageError) {
        failedChat.current = { chat: err.chat, agentId: agent.id, cwd }
        store.setSelectedChatId(null)
      }
      newSessionDraft.text = text
      setError(err instanceof Error ? err.message : String(err))
      return false
    } finally {
      setStarting(false)
    }
  }

  const terminalCwd = cwd || paths.defaultProjectDir || '~'

  const agentBar = (
    <div
      className="flex flex-wrap items-center gap-0.5 border-b border-border-subtle px-2 py-1.5"
      data-testid="new-session-agent-bar"
    >
      <ComposerOptionPicker
        {...picker('agent')}
        label="Agent"
        kind="other"
        currentValue={agent.id}
        groups={[
          {
            choices: agents.map((item) => ({
              value: item.id,
              name: item.name,
              description: item.available ? undefined : '未安装',
            })),
          },
        ]}
        icon={<AgentIcon agentType={agent.id as AgentType} className="h-4 w-4 shrink-0" />}
        renderChoiceIcon={(choice) => <AgentIcon agentType={choice.value as AgentType} className="h-4 w-4 shrink-0" />}
        isChoiceDisabled={(choice) => !agents.find((item) => item.id === choice.value)?.available}
        onSelect={(value) => {
          setPickedAgentId(value)
          saveLastAgent(value)
        }}
      />
      {configOptions.map((option) => {
        if (option.type !== 'select' || option.category === 'mode' || option.id === 'mode') return null
        const kind = resolveOptionKind(option)
        return (
          <div key={option.id} className="flex items-center gap-0.5">
            {kind === 'model' && <BarDivider />}
            <ComposerOptionPicker
              {...picker(option.id)}
              label={option.name}
              kind={kind}
              currentValue={option.currentValue}
              groups={normalizeOptionGroups(option.options)}
              onSelect={(value) =>
                changeDraft((current) => ({ ...current, options: { ...current.options, [option.id]: value } }))
              }
            />
          </div>
        )
      })}
      <BarDivider />
      <ComposerOptionPicker
        {...picker('cwd')}
        label="工作目录"
        kind="other"
        currentValue={cwd}
        groups={[
          {
            choices: folders.map((path) => ({
              value: path,
              name: path ? basename(path) : '默认目录',
              description: path && basename(path) !== path ? path : undefined,
            })),
          },
        ]}
        icon={<FolderIcon className="h-3.5 w-3.5 shrink-0 text-muted" />}
        onSelect={setPickedCwd}
        footer={
          <button
            type="button"
            data-testid="new-session-browse"
            onClick={() => {
              setOpenPickerId(null)
              setBrowsing(true)
            }}
            className="flex min-h-[44px] w-full items-center rounded-lg px-3 text-left text-sm text-primary transition-colors hover:bg-hover md:min-h-0 md:px-2.5 md:py-1.5 md:text-xs"
          >
            选择其他目录
          </button>
        }
      />
      {modes && modeId && (
        <>
          <span className="mx-1 hidden h-4 w-px shrink-0 bg-border md:block" aria-hidden="true" />
          <ComposerOptionPicker
            {...picker('mode')}
            label="执行模式"
            kind="mode"
            currentValue={modeId}
            groups={[
              {
                choices: modes.available.map((mode) => ({
                  value: mode.id,
                  name: mode.name,
                  description: mode.description,
                })),
              },
            ]}
            onSelect={(value) => changeDraft((current) => ({ ...current, modeId: value }))}
          />
        </>
      )}
    </div>
  )

  const browser = browsing && (
    <DirectoryBrowser
      initialPath={cwd || undefined}
      onSelect={(path) => {
        setPickedCwd(path)
        setBrowsing(false)
      }}
      onCancel={() => setBrowsing(false)}
    />
  )

  return (
    <div className="flex h-full min-h-0 flex-col bg-base" data-testid="new-session-page">
      {(headerLeft || onClose) && (
        <header className="flex min-h-[56px] shrink-0 items-center justify-between px-[4px]">
          <div className="flex items-center">{headerLeft}</div>
          {onClose && (
            <button
              type="button"
              onClick={onClose}
              aria-label="关闭新会话"
              data-testid="new-session-close"
              className="flex size-[44px] items-center justify-center rounded-full text-secondary hover:bg-hover hover:text-primary"
            >
              <XCloseIcon className="h-5 w-5" />
            </button>
          )}
        </header>
      )}
      <div className="flex min-h-0 flex-1 flex-col items-center overflow-y-auto overscroll-contain px-4 pb-6 pt-8 md:px-6 md:pb-10 md:pt-[72px]">
        <div className="flex w-full max-w-[720px] flex-col gap-7">
          <div className="flex flex-col items-center gap-2.5 text-center">
            <AgentIcon agentType={agent.id as AgentType} colorful className="h-10 w-10" />
            <h1 className="text-balance text-[28px] font-semibold leading-[1.15] tracking-[-0.03em] text-primary md:text-[34px]">
              {greetingForHour(new Date().getHours())}
              {userName ? `，${userName}` : ''}
            </h1>
          </div>

          <div>
            {error && (
              <div
                role="alert"
                data-testid="new-session-error"
                className="mb-2 rounded-lg border border-danger/40 bg-danger/10 px-3 py-2 text-sm text-danger"
              >
                {error}
              </div>
            )}
            <ChatComposer
              hero
              autoFocus={autoFocus}
              header={agentBar}
              running={false}
              disabled={starting}
              agentName={agent.name}
              placeholder={starting ? `正在启动 ${agent.name}…` : '有什么可以帮你？'}
              initialText={newSessionDraft.text}
              onTextChange={(text) => {
                newSessionDraft.text = text
              }}
              prefill={prefill}
              configOptions={[]}
              modes={null}
              commands={commands}
              onSend={handleSend}
              onUploadFiles={holdFiles}
              onPreviewImage={setPreview}
              onStop={() => {}}
              onSelectMode={() => {}}
              onSelectConfigOption={() => {}}
            />
          </div>

          <div className="flex flex-wrap justify-center gap-2">
            {STARTERS.map(({ id, label, text, Icon }) => (
              <button
                key={id}
                type="button"
                disabled={starting}
                data-testid={`new-session-starter-${id}`}
                onClick={() =>
                  setPrefill((current) => ({
                    text: text === null ? null : withStarter(newSessionDraft.text, text),
                    nonce: (current?.nonce ?? 0) + 1,
                  }))
                }
                className={CHIP_CLASS}
              >
                <Icon className="h-[15px] w-[15px]" />
                {label}
              </button>
            ))}
            <button
              type="button"
              disabled={starting}
              data-testid="new-session-terminal"
              onClick={() => onCreateTerminal(terminalCwd)}
              className={CHIP_CLASS}
            >
              <TerminalIcon className="h-[15px] w-[15px]" />
              终端
            </button>
            <button
              type="button"
              disabled={starting}
              data-testid="new-session-custom-terminal"
              onClick={() => onOpenAdvancedTerminal(terminalCwd)}
              className={CHIP_CLASS}
            >
              <TerminalBrowserIcon className="h-[15px] w-[15px]" />
              自定义终端
            </button>
          </div>

          {recentRef.current.length > 0 && (
            <section className="mt-3 flex flex-col gap-2.5">
              <div className="flex items-center justify-between text-[13px]">
                <h2 className="font-medium text-secondary">继续最近的会话</h2>
                {onShowAllChats && (
                  <button
                    type="button"
                    data-testid="new-session-all-chats"
                    onClick={onShowAllChats}
                    className="min-h-[44px] text-secondary transition-colors hover:text-primary md:min-h-0"
                  >
                    全部会话
                  </button>
                )}
              </div>
              <div className="grid grid-cols-1 gap-2.5 md:grid-cols-3">
                {recentRef.current.map((chat) => (
                  <RecentChat key={chat.id} chat={chat} disabled={starting} onOpen={onOpenChat} />
                ))}
              </div>
            </section>
          )}
        </div>
      </div>

      {browser && (typeof document === 'undefined' || !document.body ? browser : createPortal(browser, document.body))}
      {preview && (
        <ImageLightbox
          src={preview.url}
          alt={preview.name}
          title={preview.name}
          ariaLabel={`图片预览 ${preview.name}`}
          closeLabel="关闭图片预览"
          onClose={() => setPreview(null)}
        />
      )}
    </div>
  )
}

function RecentChat({ chat, disabled, onOpen }: { chat: AcpChatSummary; disabled: boolean; onOpen: (id: string) => void }) {
  const isUnread = useChatStore((state) => state.unreadChatIds.includes(chat.id))
  const { column, label } = getChatStatusMeta(chat, undefined, isUnread)
  return (
    <button
      type="button"
      disabled={disabled}
      onClick={() => onOpen(chat.id)}
      data-testid={`new-session-recent-${chat.id}`}
      className="flex min-w-0 flex-col gap-1.5 rounded-[14px] border border-border-subtle bg-elevated px-4 py-3.5 text-left transition-colors hover:border-border hover:bg-hover"
    >
      <span className="flex w-full min-w-0 items-center gap-2 text-xs text-muted">
        <AgentIcon agentType={chat.agentId as AgentType} className="h-3.5 w-3.5 shrink-0" />
        <span className="truncate" title={chat.cwd}>
          {basename(chat.cwd)}
        </span>
      </span>
      <span className="w-full truncate text-sm font-medium text-primary">{chat.title || '新聊天'}</span>
      <span className="text-xs text-muted">
        {column === 'attention' || column === 'running' || column === 'review' ? label : formatAgeLabel(chat.updatedAt)}
      </span>
    </button>
  )
}
