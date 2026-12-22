/**
 * SessionMenu.tsx - The menu every session surface opens, for tmux terminals and ACP chats.
 * It hangs below its button, or opens at the cursor and stays inside the window.
 */
import type { ComponentType, SVGProps } from 'react'
import {
  ArchiveIcon,
  ArrowUpRightIcon,
  ClockRewindIcon,
  Copy01Icon,
  Download01Icon,
  Edit02Icon,
  GitBranch01Icon,
  LayoutBottomIcon,
  LogOut01Icon,
  MessageSquare01Icon,
  MinusSquareIcon,
  Pin01Icon,
  Pin02Icon,
  Settings01Icon,
  SwitchHorizontal01Icon,
  TerminalIcon,
  UsersRightIcon,
  XCloseIcon,
  XSquareIcon,
} from '@untitledui-icons/react/line'
import { useAppTranslation } from '../i18n/useAppTranslation'
import { useEscapeToClose } from '../hooks/useEscapeToClose'
import { buildSessionMenu, type SessionMenuActions, type SessionMenuId, type SessionMenuItem } from '../lib/sessionMenu'

const ICONS: Record<SessionMenuId, ComponentType<SVGProps<SVGSVGElement>>> = {
  closeTab: XCloseIcon,
  closeOthers: MinusSquareIcon,
  pinTab: Pin02Icon,
  openInTab: ArrowUpRightIcon,
  moveToBottom: LayoutBottomIcon,
  rename: Edit02Icon,
  togglePin: Pin01Icon,
  toAcp: MessageSquare01Icon,
  toTmux: TerminalIcon,
  duplicate: Copy01Icon,
  fork: GitBranch01Icon,
  resume: ClockRewindIcon,
  exportMarkdown: Download01Icon,
  hibernate: ArchiveIcon,
  moveToSlot: UsersRightIcon,
  end: XSquareIcon,
  settings: Settings01Icon,
  switchSlot: SwitchHorizontal01Icon,
  signOut: LogOut01Icon,
}

const MENU_WIDTH = 192
const EDGE = 8

export type MenuAnchor = { x: number; y: number } | null

function placeAt({ x, y }: { x: number; y: number }, groups: SessionMenuItem[][]) {
  const rowHeight = window.innerWidth < 768 ? 44 : 30
  const height = groups.reduce((sum, group) => sum + group.length * rowHeight + 9, EDGE)
  return {
    left: Math.max(EDGE, Math.min(x, window.innerWidth - MENU_WIDTH - EDGE)),
    top: Math.max(EDGE, Math.min(y, window.innerHeight - height - EDGE)),
  }
}

interface SessionMenuProps {
  actions: SessionMenuActions
  isPinned?: boolean
  /** Short text at the end of an item, such as the current seat. */
  details?: Partial<Record<SessionMenuId, string>>
  /** Items that are shown but cannot be used right now. */
  disabled?: readonly SessionMenuId[]
  /** Cursor position; without one the menu hangs below its positioned parent. */
  anchor?: MenuAnchor
  onClose: () => void
}

export default function SessionMenu({ actions, isPinned, details, disabled, anchor, onClose }: SessionMenuProps) {
  const { t } = useAppTranslation()
  useEscapeToClose(true, onClose)
  const groups = buildSessionMenu(actions, isPinned)

  return (
    <>
      <div
        className="fixed inset-0 z-30"
        onClick={(event) => {
          event.stopPropagation()
          onClose()
        }}
        onContextMenu={(event) => {
          event.preventDefault()
          event.stopPropagation()
          onClose()
        }}
      />
      <div
        role="menu"
        data-testid="session-menu"
        className={`${anchor ? 'fixed' : 'absolute right-0 top-full mt-1'} z-40 max-h-[calc(100dvh-64px)] w-48 overflow-y-auto rounded-lg border border-border bg-elevated py-1 text-sm shadow-lg md:text-[13px]`}
        style={anchor ? placeAt(anchor, groups) : undefined}
        onClick={(event) => event.stopPropagation()}
        onDoubleClick={(event) => event.stopPropagation()}
        onContextMenu={(event) => {
          event.preventDefault()
          event.stopPropagation()
        }}
      >
        {groups.map((group, index) => (
          <div key={group[0]!.id} className={index > 0 ? 'mt-1 border-t border-border-subtle pt-1' : undefined}>
            {group.map(({ id, labelKey, danger, run }) => {
              const Icon = ICONS[id]
              return (
                <button
                  key={id}
                  type="button"
                  role="menuitem"
                  data-testid={`session-menu-${id}`}
                  disabled={disabled?.includes(id)}
                  onClick={() => {
                    onClose()
                    run()
                  }}
                  className={`flex min-h-[44px] w-full items-center gap-2 px-3 py-1.5 text-left disabled:cursor-not-allowed disabled:opacity-40 md:min-h-[30px] ${
                    danger ? 'text-danger hover:bg-danger/10' : 'text-primary hover:bg-hover'
                  }`}
                >
                  <Icon className={`h-4 w-4 shrink-0 md:h-3.5 md:w-3.5 ${danger ? '' : 'text-muted'}`} />
                  {t(labelKey)}
                  {details?.[id] && <span className="ml-auto max-w-[80px] truncate text-xs text-muted">{details[id]}</span>}
                </button>
              )
            })}
          </div>
        ))}
      </div>
    </>
  )
}
