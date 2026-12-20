/**
 * useCompletionHighlight.ts - Marks open panes whose session has just finished.
 * New finishes pulse; a finish nobody has seen keeps a steady border until viewed.
 */
import { useCallback, useEffect, useMemo, useRef, type RefObject } from 'react'
import type { DockviewApi } from 'dockview-react'
import type { Session } from '@shared/types'
import { useSessionStore } from '../stores/sessionStore'
import { useChatStore } from '../stores/chatStore'
import { chatPanelId } from '../lib/filePanels'
import { newlyFinished, paneIsDone, playPaneAnimation } from '../lib/completionHighlight'
import { isPageVisible, turnJustEnded } from '../utils/unreadSessions'

const PULSE_MS = 1800
const SINGLE_PULSE_MS = 600

type PanelParams = { sessionId?: string; chatId?: string; kind?: string } | undefined

export function useCompletionHighlight(apiRef: RefObject<DockviewApi | null>, ready: boolean): () => void {
  const unreadSessionIds = useSessionStore((state) => state.unreadSessionIds)
  const sessions = useSessionStore((state) => state.sessions)
  const unreadChatIds = useChatStore((state) => state.unreadChatIds)
  const lastCompletedChatEvent = useChatStore((state) => state.lastCompletedChatEvent)
  const unread = useMemo(
    () => new Set([...unreadSessionIds, ...unreadChatIds.map((id) => chatPanelId(id))]),
    [unreadSessionIds, unreadChatIds]
  )
  const unreadRef = useRef(unread)
  unreadRef.current = unread
  const running = useRef(new Map<string, () => void>())

  const syncMarks = useCallback(() => {
    for (const group of apiRef.current?.groups ?? []) {
      const params = group.activePanel?.params as PanelParams
      const active =
        params?.kind === 'chat' && params.chatId
          ? chatPanelId(params.chatId)
          : params?.sessionId
      group.element.classList.toggle('ab-pane-done', paneIsDone(active, unreadRef.current))
    }
  }, [apiRef])

  const play = useCallback((sessionId: string, className: string, ms: number) => {
    const panel = apiRef.current?.getPanel(sessionId)
    // A finished tab behind another one flashes itself, in TerminalTab.
    if (!panel || panel.group.activePanel?.id !== sessionId) return
    const key = `${panel.group.id}:${className}`
    running.current.get(key)?.()
    running.current.set(key, playPaneAnimation(panel.group.element, className, ms))
  }, [apiRef])

  // Seeded on first run, so finishes from before this view opened only show as steady.
  const previousUnread = useRef<ReadonlySet<string> | null>(null)
  useEffect(() => {
    if (!ready) return
    syncMarks()
    const before = previousUnread.current
    previousUnread.current = unread
    if (before) for (const id of newlyFinished(before, unread)) play(id, 'ab-pane-done-pulse', PULSE_MS)
  }, [unread, ready, syncMarks, play])

  // The focused pane never goes unread, so it needs its own trigger.
  const previousSessions = useRef(new Map<string, Session>())
  useEffect(() => {
    const before = previousSessions.current
    previousSessions.current = new Map(sessions.map((session) => [session.id, session]))
    if (!ready || !isPageVisible()) return
    const selectedId = useSessionStore.getState().selectedSessionId
    const session = sessions.find((item) => item.id === selectedId)
    if (session && turnJustEnded(before.get(session.id), session)) play(session.id, 'ab-pane-done-once', SINGLE_PULSE_MS)
  }, [sessions, ready, play])

  // The focused chat pane never goes unread, so pulse it when its turn completes.
  const lastCompletedChatNonce = useRef<number>(lastCompletedChatEvent?.nonce ?? 0)
  useEffect(() => {
    if (!lastCompletedChatEvent) return
    if (lastCompletedChatEvent.nonce === lastCompletedChatNonce.current) return
    lastCompletedChatNonce.current = lastCompletedChatEvent.nonce
    if (!ready || !isPageVisible()) return
    const selectedChatId = useChatStore.getState().selectedChatId
    if (selectedChatId === lastCompletedChatEvent.chatId) {
      play(chatPanelId(lastCompletedChatEvent.chatId), 'ab-pane-done-once', SINGLE_PULSE_MS)
    }
  }, [lastCompletedChatEvent, ready, play])

  useEffect(() => {
    const animations = running.current
    return () => {
      for (const cancel of animations.values()) cancel()
      animations.clear()
    }
  }, [])

  return syncMarks
}
