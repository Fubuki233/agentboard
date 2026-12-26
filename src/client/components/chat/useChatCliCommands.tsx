/**
 * useChatCliCommands.tsx - The chat's agent-answered CLI commands for Claude
 * Code chats: /status (adds login, quota and session state), /cost, /login
 * (runs the agent's terminal login in a new terminal window), /logout (with a
 * confirmation), /rewind (picker of earlier user messages) and /progress (what
 * ChatProgress shows). Returns the command runner, the logout and rewind
 * dialogs for ChatPane to render, and the /progress state.
 */
import { useCallback, useEffect, useState, type Dispatch, type SetStateAction } from 'react'
import { ClockRewindIcon, XCloseIcon } from '@untitledui-icons/react/line'
import type { AcpChatSummary, ChatRewindPoint } from '@shared/acp'
import {
  fetchChatCliStatusApi,
  fetchChatCliUsageApi,
  fetchChatLoginMethodsApi,
  fetchChatRewindPointsApi,
  logoutChatAgentApi,
} from '../../lib/chatApi'
import { sendOnSharedConnection } from '../../hooks/useWebSocket'
import { useEscapeToClose } from '../../hooks/useEscapeToClose'
import { useChatStore } from '../../stores/chatStore'
import { useWorkspaceStore } from '../../stores/workspaceStore'
import { formatRelativeTime } from '../../utils/time'
import type { ChatProgressScope } from './ChatProgress'
import {
  formatCliStatusLines,
  formatCliUsage,
  formatLoginChoices,
  formatRewindRefusal,
  pickLoginMethod,
} from './chatCliFormat'

interface Options {
  chatId: string
  systemUser: string
  chat: AcpChatSummary | null
  running: boolean
  setNotice: Dispatch<SetStateAction<string | null>>
}

function errorText(err: unknown, fallback: string): string {
  return err instanceof Error && err.message ? err.message : fallback
}

function snippet(text: string, max = 40): string {
  const flat = text.replace(/\s+/g, ' ').trim()
  return flat.length > max ? `${flat.slice(0, max)}…` : flat
}

export function useChatCliCommands({ chatId, systemUser, chat, running, setNotice }: Options) {
  const rewindChat = useChatStore((state) => state.rewindChat)
  const [logoutOpen, setLogoutOpen] = useState(false)
  const [logoutBusy, setLogoutBusy] = useState(false)
  const [rewindOpen, setRewindOpen] = useState(false)
  const [rewindPoints, setRewindPoints] = useState<ChatRewindPoint[]>([])
  const [rewindLoading, setRewindLoading] = useState(false)
  const [rewindError, setRewindError] = useState<string | null>(null)
  const [rewindingId, setRewindingId] = useState<string | null>(null)
  const [progressScope, setProgressScope] = useState<ChatProgressScope | null>(null)

  useEffect(() => {
    setLogoutOpen(false)
    setRewindOpen(false)
    setProgressScope(null)
  }, [chatId])

  const closeLogout = useCallback(() => {
    if (!logoutBusy) setLogoutOpen(false)
  }, [logoutBusy])
  const closeRewind = useCallback(() => {
    if (!rewindingId) setRewindOpen(false)
  }, [rewindingId])
  useEscapeToClose(logoutOpen, closeLogout)
  useEscapeToClose(rewindOpen, closeRewind)

  /** Shows `base` at once, then adds the agent's answers when they arrive. */
  const showStatus = useCallback(
    async (base: string) => {
      setNotice(base)
      let extra: string[]
      try {
        extra = formatCliStatusLines(await fetchChatCliStatusApi(chatId, systemUser))
      } catch (err) {
        extra = [`登录：读取失败（${errorText(err, '未知错误')}）`]
      }
      if (extra.length === 0) return
      setNotice((current) => (current === base ? `${base}\n${extra.join('\n')}` : current))
    },
    [chatId, systemUser, setNotice]
  )

  const openRewind = useCallback(async () => {
    setRewindPoints([])
    setRewindError(null)
    setRewindOpen(true)
    setRewindLoading(true)
    try {
      setRewindPoints(await fetchChatRewindPointsApi(chatId, systemUser))
    } catch (err) {
      setRewindError(errorText(err, '无法读取可回退的消息'))
    } finally {
      setRewindLoading(false)
    }
  }, [chatId, systemUser])

  /** Runs /cost, /login, /logout, /rewind or /progress. */
  const run = useCallback(
    async (cmd: string, args: string) => {
      if (!chat) return
      if (cmd === 'progress') {
        setProgressScope(args.toLowerCase() === 'all' ? 'all' : 'session')
        return
      }
      if (cmd === 'cost') {
        try {
          setNotice(formatCliUsage(await fetchChatCliUsageApi(chatId, systemUser)))
        } catch (err) {
          setNotice(errorText(err, '无法读取用量'))
        }
        return
      }
      if (cmd === 'login') {
        let methods
        try {
          methods = await fetchChatLoginMethodsApi(chatId, systemUser)
        } catch (err) {
          setNotice(errorText(err, '无法读取登录方式'))
          return
        }
        if (methods.length === 0) {
          setNotice('当前 Agent 没有提供终端登录方式。')
          return
        }
        const method = pickLoginMethod(methods, args)
        if (!method) {
          setNotice(formatLoginChoices(methods))
          return
        }
        const sent = sendOnSharedConnection({
          type: 'session-create',
          projectPath: chat.cwd,
          name: 'claude-login',
          command: method.shellCommand,
        })
        if (!sent) {
          setNotice('未连接到服务器，无法打开终端。')
          return
        }
        useChatStore.getState().setSelectedChatId(null)
        useWorkspaceStore.getState().setView('terminal')
        setNotice(`已在终端窗口打开 ${method.name} 登录。`)
        return
      }
      if (running) {
        setNotice(`当前回复还没结束，结束后再用 /${cmd}。`)
        return
      }
      if (cmd === 'logout') {
        setLogoutOpen(true)
        return
      }
      if (cmd === 'rewind') {
        void openRewind()
      }
    },
    [chat, chatId, systemUser, running, setNotice, openRewind]
  )

  const confirmLogout = async () => {
    setLogoutBusy(true)
    try {
      const auth = await logoutChatAgentApi(chatId, systemUser)
      const account = auth?.state === 'authenticated' ? auth.accounts[0] : undefined
      setNotice(account ? `已退出登录，仍在使用 ${account.label}。` : '已退出登录。')
    } catch (err) {
      setNotice(errorText(err, '退出登录失败'))
    } finally {
      setLogoutBusy(false)
      setLogoutOpen(false)
    }
  }

  const pickRewindPoint = async (point: ChatRewindPoint) => {
    if (rewindingId) return
    setRewindingId(point.messageId)
    try {
      const result = await rewindChat(chatId, { systemUser, cursorId: point.cursorId })
      setRewindOpen(false)
      setNotice(
        result.rewound
          ? `已回退到「${snippet(point.text)}」之前。`
          : formatRewindRefusal(result.reason)
      )
    } catch (err) {
      setRewindOpen(false)
      setNotice(errorText(err, '回退失败'))
    } finally {
      setRewindingId(null)
    }
  }

  const newestFirst = [...rewindPoints].reverse()

  const dialogs = (
    <>
      {logoutOpen && (
        <div
          className="fixed inset-0 z-50 flex items-center justify-center bg-black/50 p-4"
          onClick={closeLogout}
        >
          <div
            role="dialog"
            aria-modal="true"
            aria-labelledby="chat-logout-title"
            data-testid="chat-logout-confirm"
            className="w-full max-w-sm rounded-xl border border-border bg-elevated p-5 shadow-2xl"
            onClick={(e) => e.stopPropagation()}
          >
            <h3 id="chat-logout-title" className="text-sm font-semibold text-primary">
              退出登录
            </h3>
            <p className="mt-2 text-xs leading-5 text-secondary">
              这会退出本机 Claude Code 的登录，所有会话都会受影响。
            </p>
            <div className="mt-4 flex justify-end gap-2">
              <button
                type="button"
                onClick={closeLogout}
                disabled={logoutBusy}
                className="min-h-[42px] rounded-md border border-border bg-surface px-4 py-1.5 text-sm text-secondary hover:bg-hover hover:text-primary disabled:opacity-60 md:min-h-0 md:px-3 md:text-xs"
              >
                取消
              </button>
              <button
                type="button"
                onClick={() => void confirmLogout()}
                disabled={logoutBusy}
                data-testid="chat-logout-confirm-button"
                className="min-h-[42px] rounded-md bg-danger px-4 py-1.5 text-sm font-medium text-white hover:bg-danger/90 disabled:opacity-60 md:min-h-0 md:px-3 md:text-xs"
              >
                退出登录
              </button>
            </div>
          </div>
        </div>
      )}

      {rewindOpen && (
        <div
          className="fixed inset-0 z-50 flex items-center justify-center bg-black/55 p-4"
          onClick={closeRewind}
        >
          <div
            role="dialog"
            aria-modal="true"
            aria-labelledby="chat-rewind-title"
            data-testid="chat-rewind-modal"
            className="flex max-h-[80dvh] w-full max-w-lg flex-col overflow-hidden rounded-xl border border-border bg-elevated shadow-2xl"
            onClick={(e) => e.stopPropagation()}
          >
            <div className="flex shrink-0 items-center justify-between border-b border-border-subtle px-4 py-3">
              <div className="flex items-center gap-2">
                <ClockRewindIcon className="h-4 w-4 text-accent" />
                <h3 id="chat-rewind-title" className="text-sm font-semibold text-primary">
                  回退到之前的消息
                </h3>
              </div>
              <button
                type="button"
                onClick={closeRewind}
                aria-label="关闭回退弹窗"
                className="flex h-8 w-8 items-center justify-center rounded-md text-muted hover:bg-hover hover:text-primary"
              >
                <XCloseIcon className="h-4 w-4" />
              </button>
            </div>
            <div className="min-h-0 flex-1 overflow-y-auto p-2">
              {rewindLoading ? (
                <div className="space-y-2 p-2 animate-pulse" data-testid="chat-rewind-loading">
                  {[0, 1, 2].map((i) => (
                    <div key={i} className="h-11 rounded-lg bg-surface" />
                  ))}
                </div>
              ) : rewindError ? (
                <div className="px-3 py-6 text-center text-xs text-danger" data-testid="chat-rewind-error">
                  {rewindError}
                </div>
              ) : newestFirst.length === 0 ? (
                <div className="px-3 py-6 text-center text-xs text-muted" data-testid="chat-rewind-empty">
                  没有可回退的消息
                </div>
              ) : (
                <div className="space-y-1">
                  {newestFirst.map((point) => {
                    const busy = rewindingId === point.messageId
                    return (
                      <button
                        key={point.cursorId}
                        type="button"
                        disabled={Boolean(rewindingId)}
                        onClick={() => void pickRewindPoint(point)}
                        data-testid={`chat-rewind-point-${point.messageId}`}
                        className="flex min-h-[48px] w-full items-center justify-between gap-3 rounded-lg px-3 py-2 text-left transition-colors hover:bg-hover disabled:opacity-60"
                      >
                        <span className="line-clamp-2 min-w-0 flex-1 whitespace-pre-wrap break-words text-sm text-primary md:text-xs">
                          {point.text}
                        </span>
                        <span className="shrink-0">
                          {busy ? (
                            <span className="inline-block h-4 w-4 animate-spin rounded-full border-2 border-muted border-t-accent" />
                          ) : (
                            <span className="text-[11px] tabular-nums text-muted">
                              {formatRelativeTime(point.createdAt)}
                            </span>
                          )}
                        </span>
                      </button>
                    )
                  })}
                </div>
              )}
            </div>
          </div>
        </div>
      )}
    </>
  )

  return { run, showStatus, dialogs, progressScope, setProgressScope }
}
