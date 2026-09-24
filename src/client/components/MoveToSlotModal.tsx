// MoveToSlotModal.tsx - Choose the workspace slot a running session moves to.
//
// Lists the server user's other slots; picking one sends `session-move-slot`
// through the caller, after which the session leaves this slot's sidebar.
import { useEffect, useState } from 'react'
import type { WorkspaceSlot } from '@shared/slots'
import { useAppTranslation } from '../i18n/useAppTranslation'
import { useEscapeToClose } from '../hooks/useEscapeToClose'
import { fetchSlots } from '../lib/workspaceSlot'
import { getProjectHue } from '../utils/projectColor'
import { slotDisplayName } from './SlotPicker'

interface MoveToSlotModalProps {
  systemUser: string
  currentSlotId: string
  sessionName: string
  onMove: (slotId: string) => void
  onClose: () => void
}

type LoadState = 'loading' | 'ready' | 'error'

export default function MoveToSlotModal({
  systemUser,
  currentSlotId,
  sessionName,
  onMove,
  onClose,
}: MoveToSlotModalProps) {
  const { t } = useAppTranslation()
  const [loadState, setLoadState] = useState<LoadState>('loading')
  const [slots, setSlots] = useState<WorkspaceSlot[]>([])
  useEscapeToClose(true, onClose)

  useEffect(() => {
    let cancelled = false
    fetchSlots(systemUser)
      .then((next) => {
        if (cancelled) return
        setSlots(next.filter((slot) => slot.id !== currentSlotId))
        setLoadState('ready')
      })
      .catch(() => {
        if (!cancelled) setLoadState('error')
      })
    return () => {
      cancelled = true
    }
  }, [currentSlotId, systemUser])

  const defaultName = t('slots.defaultName')

  return (
    <div
      className="fixed inset-0 z-[60] flex items-center justify-center bg-black/60 px-4"
      onClick={onClose}
      role="presentation"
    >
      <div
        className="w-full max-w-sm border border-border bg-elevated shadow-2xl"
        role="dialog"
        aria-modal="true"
        aria-labelledby="move-slot-title"
        onClick={(event) => event.stopPropagation()}
      >
        <div className="border-b border-border px-4 py-3">
          <h2 id="move-slot-title" className="text-sm font-semibold text-primary">
            {t('slots.moveTitle')}
          </h2>
          <p className="mt-0.5 truncate text-xs text-muted">{sessionName}</p>
        </div>

        <div className="max-h-[60vh] overflow-y-auto py-1">
          {loadState === 'loading' && (
            <p className="px-4 py-3 text-xs text-muted" role="status">{t('slots.loading')}</p>
          )}
          {loadState === 'error' && (
            <p className="px-4 py-3 text-xs text-danger" role="alert">{t('slots.loadFailed')}</p>
          )}
          {loadState === 'ready' && slots.length === 0 && (
            <p className="px-4 py-3 text-xs text-muted">{t('slots.noOtherSlots')}</p>
          )}
          {loadState === 'ready' && slots.map((slot) => {
            const label = slotDisplayName(slot, defaultName)
            return (
              <button
                key={slot.id}
                type="button"
                className="flex min-h-[44px] w-full items-center gap-3 px-4 py-2 text-left text-sm text-secondary hover:bg-hover hover:text-primary"
                onClick={() => onMove(slot.id)}
              >
                <span
                  className="flex h-7 w-7 shrink-0 items-center justify-center text-xs font-semibold text-white"
                  style={{ backgroundColor: `hsl(${getProjectHue(slot.id)} 50% 42%)` }}
                  aria-hidden="true"
                >
                  {Array.from(label)[0]?.toUpperCase() ?? '?'}
                </span>
                <span className="min-w-0 flex-1 truncate">{label}</span>
                <span className="shrink-0 text-[10px] text-muted">
                  {slot.sessionCount > 0
                    ? t('slots.sessionCount', { count: slot.sessionCount })
                    : t('slots.noSessions')}
                </span>
              </button>
            )
          })}
        </div>

        <div className="flex justify-end border-t border-border px-4 py-2">
          <button type="button" className="btn h-8 px-3 text-xs" onClick={onClose}>
            {t('slots.cancel')}
          </button>
        </div>
      </div>
    </div>
  )
}
