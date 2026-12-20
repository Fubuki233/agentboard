/**
 * NewChatModal.tsx - Centered modal dialog to create a new session:
 * AI harnesses (agy / claude / codex) automatically use ACP, while plain
 * Terminal sessions automatically use tmux.
 */
import { useEffect, useRef, useState } from 'react'
import { FolderIcon, TerminalIcon, XCloseIcon } from '@untitledui-icons/react/line'
import type { AgentType } from '@shared/types'
import { useChatStore } from '../../stores/chatStore'
import {
  resolveSystemUserPathPreferences,
  TERMINAL_PRESET_COMMAND,
  useSettingsStore,
} from '../../stores/settingsStore'
import AgentIcon from '../AgentIcon'
import { DirectoryBrowser } from '../DirectoryBrowser'

export interface NewChatModalProps {
  isOpen: boolean
  systemUser: string
  slot?: string
  initialCwd?: string
  hasOpenAcpChat?: boolean
  onClose: () => void
  onCreated: (chatId: string) => void
  onCreateTerminal?: (projectPath: string, name?: string, command?: string) => void
  onOpenAdvancedTerminal?: () => void
}

const FALLBACK_AGENTS = [
  { id: 'agy', name: 'Antigravity', available: true, running: false, busy: false, command: [] as string[] },
  { id: 'claude', name: 'Claude Code', available: true, running: false, busy: false, command: [] as string[] },
  { id: 'codex', name: 'Codex', available: true, running: false, busy: false, command: [] as string[] },
]

export default function NewChatModal({
  isOpen,
  systemUser,
  slot,
  initialCwd,
  hasOpenAcpChat = false,
  onClose,
  onCreated,
  onCreateTerminal,
  onOpenAdvancedTerminal,
}: NewChatModalProps) {
  const agents = useChatStore((state) => state.agents)
  const loadAgents = useChatStore((state) => state.loadAgents)
  const createChat = useChatStore((state) => state.createChat)

  const systemUserPaths = useSettingsStore((state) => state.systemUserPaths)
  const legacyDefaultProjectDir = useSettingsStore((state) => state.defaultProjectDir)
  const legacyLastProjectPath = useSettingsStore((state) => state.lastProjectPath)
  const legacyRecentPaths = useSettingsStore((state) => state.recentPaths)
  const addRecentPath = useSettingsStore((state) => state.addRecentPath)

  const pathPrefs = resolveSystemUserPathPreferences(systemUserPaths, systemUser, {
    defaultProjectDir: legacyDefaultProjectDir,
    lastProjectPath: legacyLastProjectPath,
    recentPaths: legacyRecentPaths,
  })

  const [selectedId, setSelectedId] = useState<string>('agy')
  const [cwd, setCwd] = useState<string>('')
  const [browsing, setBrowsing] = useState(false)
  const [submitting, setSubmitting] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const hasTerminalCreate = Boolean(onCreateTerminal)
  const onCloseRef = useRef(onClose)
  onCloseRef.current = onClose

  useEffect(() => {
    if (!isOpen) return
    setError(null)
    setBrowsing(false)
    setCwd(initialCwd || pathPrefs.lastProjectPath || pathPrefs.defaultProjectDir || '')
    void loadAgents(systemUser)
  }, [isOpen, systemUser, initialCwd, pathPrefs.lastProjectPath, pathPrefs.defaultProjectDir, loadAgents])

  useEffect(() => {
    if (!isOpen || agents.length === 0) return
    if (selectedId === 'shell' && hasTerminalCreate) return
    if (!agents.some((a) => a.id === selectedId)) {
      const firstAvailable = agents.find((a) => a.available) ?? agents[0]
      if (firstAvailable) setSelectedId(firstAvailable.id)
    }
  }, [isOpen, agents, selectedId, hasTerminalCreate])

  useEffect(() => {
    if (!isOpen) return
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape') {
        if (browsing) setBrowsing(false)
        else onCloseRef.current()
      }
    }
    window.addEventListener('keydown', onKeyDown)
    return () => window.removeEventListener('keydown', onKeyDown)
  }, [isOpen, browsing])

  if (!isOpen) return null

  const isTerminalSelected = selectedId === 'shell' && hasTerminalCreate
  const agentList = agents.length > 0 ? agents : FALLBACK_AGENTS
  const options = [
    ...agentList,
    ...(hasTerminalCreate
      ? [{ id: 'shell', name: '终端', available: true, running: false, busy: false, command: [] as string[] }]
      : []),
  ]

  const handleSubmit = async (event: React.FormEvent) => {
    event.preventDefault()
    if (submitting) return
    setSubmitting(true)
    setError(null)
    try {
      const targetCwd = cwd.trim()
      if (isTerminalSelected && onCreateTerminal) {
        const resolvedCwd = targetCwd || pathPrefs.defaultProjectDir || '~'
        onCreateTerminal(resolvedCwd, undefined, TERMINAL_PRESET_COMMAND)
        if (targetCwd) {
          addRecentPath(targetCwd)
        }
        onClose()
        return
      }
      const chat = await createChat({
        systemUser,
        slot,
        agentId: selectedId === 'shell' ? 'agy' : selectedId,
        cwd: targetCwd,
      })
      if (chat.cwd) {
        addRecentPath(chat.cwd)
      }
      onCreated(chat.id)
      onClose()
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err))
    } finally {
      setSubmitting(false)
    }
  }

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center bg-black/65 p-4 backdrop-blur-[2px]"
      onClick={onClose}
      data-testid="new-chat-modal"
    >
      <div
        role="dialog"
        aria-modal="true"
        aria-labelledby="new-chat-modal-title"
        className="w-full max-w-md rounded-xl border border-border bg-elevated shadow-2xl"
        onClick={(e) => e.stopPropagation()}
      >
        <div className="flex items-center justify-between border-b border-border px-4 py-3">
          <h2 id="new-chat-modal-title" className="text-sm font-semibold text-primary">
            新建会话
          </h2>
          <button
            type="button"
            onClick={onClose}
            aria-label="关闭弹窗"
            className="flex h-7 w-7 items-center justify-center rounded text-muted hover:bg-hover hover:text-primary"
          >
            <XCloseIcon className="h-4 w-4" />
          </button>
        </div>

        {browsing ? (
          <div className="p-4">
            <DirectoryBrowser
              initialPath={cwd || undefined}
              onSelect={(selected) => {
                setCwd(selected)
                setBrowsing(false)
              }}
              onCancel={() => setBrowsing(false)}
            />
          </div>
        ) : (
          <form onSubmit={(e) => void handleSubmit(e)} className="space-y-4 p-4">
            <div>
              <div className="mb-2 text-xs font-medium text-secondary">
                {hasTerminalCreate ? '选择 Agent 或终端' : '选择 Agent'}
              </div>
              <div className={`grid gap-2 ${hasTerminalCreate ? 'grid-cols-2 sm:grid-cols-4' : 'grid-cols-3'}`}>
                {options.map((item) => {
                  const selected = item.id === selectedId
                  const isShell = item.id === 'shell'
                  const disabledBtn = !isShell && !item.available
                  return (
                    <button
                      key={item.id}
                      type="button"
                      disabled={disabledBtn}
                      onClick={() => setSelectedId(item.id)}
                      data-testid={`new-chat-agent-${item.id}`}
                      className={`flex flex-col items-center gap-1.5 rounded-lg border px-2 py-3 text-xs transition-colors ${
                        selected
                          ? 'border-accent bg-accent/15 text-primary'
                          : 'border-border bg-surface text-secondary hover:bg-hover hover:text-primary'
                      } disabled:cursor-not-allowed disabled:opacity-40`}
                    >
                      {isShell ? (
                        <TerminalIcon className="h-5 w-5" />
                      ) : (
                        <AgentIcon agentType={item.id as AgentType} className="h-5 w-5" />
                      )}
                      <span className="truncate font-medium">{item.name}</span>
                      <span className="text-[10px] text-muted">
                        {isShell
                          ? 'Shell'
                          : !item.available
                            ? '未安装'
                            : item.running
                              ? '运行中'
                              : '就绪'}
                      </span>
                    </button>
                  )
                })}
              </div>
              {isTerminalSelected && (
                <p
                  className="mt-2 text-[11px] text-muted"
                  data-testid="new-chat-terminal-placement-hint"
                >
                  {hasOpenAcpChat
                    ? '当前已打开对话，将在输入框下方终端栏打开（可随时移到独立标签页）'
                    : '将在新标签页打开（打开对话后也可移到底部终端栏）'}
                </p>
              )}
            </div>

            <div>
              <label
                htmlFor="new-chat-cwd"
                className="mb-1.5 block text-xs font-medium text-secondary"
              >
                工作目录
              </label>
              <div className="flex gap-2">
                <input
                  id="new-chat-cwd"
                  type="text"
                  value={cwd}
                  onChange={(e) => setCwd(e.target.value)}
                  placeholder="留空则使用默认项目目录"
                  className="h-11 min-w-0 flex-1 rounded-md border border-border bg-base px-3 font-mono text-sm text-primary placeholder:text-muted transition-colors focus:border-accent focus:outline-none md:h-9 md:text-xs"
                />
                <button
                  type="button"
                  onClick={() => setBrowsing(true)}
                  className="inline-flex h-11 shrink-0 items-center gap-1.5 rounded-md border border-border bg-surface px-3.5 text-sm text-secondary transition-colors hover:bg-hover hover:text-primary md:h-9 md:px-3 md:text-xs"
                >
                  <FolderIcon className="h-3.5 w-3.5" />
                  <span>浏览</span>
                </button>
              </div>
              {pathPrefs.recentPaths.length > 0 && (
                <div className="mt-2 flex flex-wrap gap-1.5">
                  {pathPrefs.recentPaths.slice(0, 4).map((recent) => (
                    <button
                      key={recent}
                      type="button"
                      onClick={() => setCwd(recent)}
                      title={recent}
                      className="max-w-full truncate rounded border border-border-subtle bg-base px-2 py-0.5 font-mono text-[11px] text-secondary hover:bg-hover hover:text-primary"
                    >
                      {recent.split('/').pop() || recent}
                    </button>
                  ))}
                </div>
              )}
            </div>

            {error && (
              <div className="rounded border border-danger/40 bg-danger/10 px-3 py-2 text-xs text-danger">
                {error}
              </div>
            )}

            <div className="flex items-center justify-between gap-2 pt-1">
              {isTerminalSelected && onOpenAdvancedTerminal ? (
                <button
                  type="button"
                  onClick={() => {
                    onClose()
                    onOpenAdvancedTerminal()
                  }}
                  className="text-xs text-accent hover:underline"
                >
                  自定义命令 / 远程主机
                </button>
              ) : (
                <span />
              )}
              <div className="flex items-center gap-2">
                <button
                  type="button"
                  onClick={onClose}
                  className="min-h-[44px] rounded-md border border-border bg-surface px-4 py-2 text-sm text-secondary transition-colors hover:bg-hover hover:text-primary md:min-h-0 md:px-3 md:py-1.5 md:text-xs"
                >
                  取消
                </button>
                <button
                  type="submit"
                  disabled={submitting}
                  data-testid="new-chat-submit"
                  className="min-h-[44px] rounded-md bg-accent px-5 py-2 text-sm font-medium text-accent-foreground transition-colors hover:bg-accent/90 disabled:opacity-50 md:min-h-0 md:px-4 md:py-1.5 md:text-xs"
                >
                  {submitting ? '创建中...' : isTerminalSelected ? '打开终端' : '开始对话'}
                </button>
              </div>
            </div>
          </form>
        )}
      </div>
    </div>
  )
}
