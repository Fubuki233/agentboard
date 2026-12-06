// SlotPicker.tsx - Full-screen "who is working?" workspace slot chooser.
//
// Shown after sign-in (and on every fresh tab) so people sharing one login
// each enter their own slot. Manage mode edits a slot's profile and renames
// or deletes slots; the implicit default slot is shown as "Shared" and only
// its profile can be changed.
import { useCallback, useEffect, useState } from 'react'
import type { FormEvent } from 'react'
import { PlusIcon } from '@untitledui-icons/react/line'
import { DEFAULT_SLOT_ID, MAX_SLOT_NAME_LENGTH, type WorkspaceSlot } from '@shared/slots'
import { useAppTranslation } from '../i18n/useAppTranslation'
import {
  createSlot,
  deleteSlot,
  fetchSlots,
  renameSlot,
  SlotRequestError,
  type SlotApiError,
} from '../lib/workspaceSlot'
import { getProjectHue } from '../utils/projectColor'
import SeatProfileModal from './SeatProfileModal'

interface SlotPickerProps {
  systemUser: string
  onSelect: (slot: WorkspaceSlot) => void
  onSignOut?: () => void
}

type LoadState = 'loading' | 'ready' | 'error'

export function slotDisplayName(
  slot: Pick<WorkspaceSlot, 'id' | 'name'>,
  defaultName: string
): string {
  return slot.id === DEFAULT_SLOT_ID || !slot.name ? defaultName : slot.name
}

function errorCode(cause: unknown): SlotApiError {
  return cause instanceof SlotRequestError ? cause.code : 'unknown'
}

function SlotAvatar({ slot, label }: { slot: WorkspaceSlot; label: string }) {
  const initial = Array.from(label)[0]?.toUpperCase() ?? '?'
  const hue = getProjectHue(slot.id)
  return (
    <span
      className="flex h-20 w-20 items-center justify-center text-3xl font-semibold text-white shadow-lg sm:h-24 sm:w-24"
      style={{ backgroundColor: `hsl(${hue} 50% 42%)` }}
      aria-hidden="true"
    >
      {initial}
    </span>
  )
}

export default function SlotPicker({ systemUser, onSelect, onSignOut }: SlotPickerProps) {
  const { t } = useAppTranslation()
  const [loadState, setLoadState] = useState<LoadState>('loading')
  const [slots, setSlots] = useState<WorkspaceSlot[]>([])
  const [managing, setManaging] = useState(false)
  const [adding, setAdding] = useState(false)
  const [newName, setNewName] = useState('')
  const [editingId, setEditingId] = useState<string | null>(null)
  const [editName, setEditName] = useState('')
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<SlotApiError | null>(null)
  const [profileSlotId, setProfileSlotId] = useState<string | null>(null)

  const defaultName = t('slots.defaultName')
  const labelFor = (slot: WorkspaceSlot) => slotDisplayName(slot, defaultName)

  const load = useCallback(async () => {
    setLoadState('loading')
    try {
      setSlots(await fetchSlots(systemUser))
      setLoadState('ready')
    } catch {
      setLoadState('error')
    }
  }, [systemUser])

  useEffect(() => {
    void load()
  }, [load])

  const run = async (action: () => Promise<void>) => {
    setBusy(true)
    setError(null)
    try {
      await action()
    } catch (cause) {
      setError(errorCode(cause))
    } finally {
      setBusy(false)
    }
  }

  const handleCreate = (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault()
    void run(async () => {
      const slot = await createSlot(systemUser, newName)
      setSlots((current) => [...current, slot])
      setNewName('')
      setAdding(false)
    })
  }

  const handleRename = (event: FormEvent<HTMLFormElement>, slotId: string) => {
    event.preventDefault()
    void run(async () => {
      const slot = await renameSlot(systemUser, slotId, editName)
      setSlots((current) => current.map((item) => (item.id === slot.id ? slot : item)))
      setEditingId(null)
    })
  }

  const handleDelete = (slot: WorkspaceSlot) => {
    if (!window.confirm(t('slots.confirmDelete', { name: labelFor(slot) }))) return
    void run(async () => {
      await deleteSlot(systemUser, slot.id)
      setSlots((current) => current.filter((item) => item.id !== slot.id))
    })
  }

  return (
    <main className="flex min-h-[100dvh] w-full flex-col items-center justify-center overflow-y-auto bg-base px-4 py-10 text-primary">
      <div className="w-full max-w-3xl text-center">
        <h1 className="text-2xl font-semibold tracking-tight sm:text-3xl">{t('slots.title')}</h1>
        <p className="mt-2 text-sm text-secondary">{t('slots.subtitle')}</p>
        <p className="mt-1 font-mono text-[11px] text-muted">{systemUser}</p>

        {loadState === 'loading' && (
          <div className="mx-auto mt-10 h-px w-48 overflow-hidden bg-border" role="status" aria-label={t('slots.loading')}>
            <div className="h-full w-1/3 bg-accent motion-safe:animate-pulse" />
          </div>
        )}

        {loadState === 'error' && (
          <div className="mx-auto mt-10 max-w-sm">
            <p className="border-l-2 border-danger bg-danger/10 px-3 py-2 text-left text-xs text-danger" role="alert">
              {t('slots.loadFailed')}
            </p>
            <button type="button" className="btn btn-primary mt-4 h-[44px] w-full" onClick={() => void load()}>
              {t('slots.retry')}
            </button>
          </div>
        )}

        {loadState === 'ready' && (
          <ul className="mt-10 flex flex-wrap items-start justify-center gap-6 sm:gap-8" aria-label={t('slots.title')}>
            {slots.map((slot) => {
              const label = labelFor(slot)
              const isDefault = slot.id === DEFAULT_SLOT_ID
              const editing = editingId === slot.id
              return (
                <li key={slot.id} className="flex w-28 flex-col items-center sm:w-32">
                  <button
                    type="button"
                    className="group flex flex-col items-center gap-2 outline-none disabled:cursor-default"
                    onClick={() => onSelect(slot)}
                    disabled={managing || busy}
                    aria-label={label}
                  >
                    <span className="border-2 border-transparent transition-colors group-hover:border-primary group-focus-visible:border-accent">
                      <SlotAvatar slot={slot} label={label} />
                    </span>
                    {!editing && (
                      <span className="max-w-full truncate text-sm text-secondary group-hover:text-primary">
                        {label}
                      </span>
                    )}
                  </button>
                  {editing ? (
                    <form className="mt-2 w-full" onSubmit={(event) => handleRename(event, slot.id)}>
                      <input
                        className="input h-8 text-center text-xs"
                        value={editName}
                        maxLength={MAX_SLOT_NAME_LENGTH}
                        onChange={(event) => setEditName(event.target.value)}
                        aria-label={t('slots.namePlaceholder')}
                        autoFocus
                      />
                      <div className="mt-1 flex gap-1">
                        <button type="submit" className="btn btn-primary h-7 flex-1 px-1 text-[10px]" disabled={busy}>
                          {t('slots.save')}
                        </button>
                        <button type="button" className="btn h-7 flex-1 px-1 text-[10px]" onClick={() => setEditingId(null)}>
                          {t('slots.cancel')}
                        </button>
                      </div>
                    </form>
                  ) : (
                    <span className="mt-0.5 text-[10px] text-muted">
                      {slot.sessionCount > 0
                        ? t('slots.sessionCount', { count: slot.sessionCount })
                        : t('slots.noSessions')}
                    </span>
                  )}
                  {managing && !editing && (
                    <div className="mt-2 flex flex-wrap justify-center gap-1">
                      <button
                        type="button"
                        className="btn h-7 px-2 text-[10px]"
                        onClick={() => {
                          setProfileSlotId(slot.id)
                          setError(null)
                        }}
                        disabled={busy}
                      >
                        {t('slots.profile')}
                      </button>
                      {!isDefault && (
                      <button
                        type="button"
                        className="btn h-7 px-2 text-[10px]"
                        onClick={() => {
                          setEditingId(slot.id)
                          setEditName(slot.name)
                          setError(null)
                        }}
                        disabled={busy}
                      >
                        {t('slots.rename')}
                      </button>
                      )}
                      {!isDefault && (
                      <button
                        type="button"
                        className="btn btn-danger h-7 px-2 text-[10px]"
                        onClick={() => handleDelete(slot)}
                        disabled={busy}
                      >
                        {t('slots.delete')}
                      </button>
                      )}
                    </div>
                  )}
                </li>
              )
            })}

            {!managing && (
              <li className="flex w-28 flex-col items-center sm:w-32">
                {adding ? (
                  <form className="flex w-full flex-col items-center gap-2" onSubmit={handleCreate}>
                    <span className="flex h-20 w-20 items-center justify-center border-2 border-dashed border-border text-muted sm:h-24 sm:w-24" aria-hidden="true">
                      <PlusIcon width={28} height={28} />
                    </span>
                    <input
                      className="input h-8 text-center text-xs"
                      value={newName}
                      maxLength={MAX_SLOT_NAME_LENGTH}
                      placeholder={t('slots.namePlaceholder')}
                      aria-label={t('slots.namePlaceholder')}
                      onChange={(event) => setNewName(event.target.value)}
                      autoFocus
                    />
                    <div className="flex w-full gap-1">
                      <button type="submit" className="btn btn-primary h-7 flex-1 px-1 text-[10px]" disabled={busy}>
                        {t('slots.create')}
                      </button>
                      <button
                        type="button"
                        className="btn h-7 flex-1 px-1 text-[10px]"
                        onClick={() => {
                          setAdding(false)
                          setNewName('')
                          setError(null)
                        }}
                      >
                        {t('slots.cancel')}
                      </button>
                    </div>
                  </form>
                ) : (
                  <button
                    type="button"
                    className="group flex flex-col items-center gap-2 outline-none"
                    onClick={() => {
                      setAdding(true)
                      setError(null)
                    }}
                  >
                    <span className="flex h-20 w-20 items-center justify-center border-2 border-dashed border-border text-muted transition-colors group-hover:border-primary group-hover:text-primary group-focus-visible:border-accent sm:h-24 sm:w-24">
                      <PlusIcon width={28} height={28} />
                    </span>
                    <span className="text-sm text-secondary group-hover:text-primary">{t('slots.add')}</span>
                  </button>
                )}
              </li>
            )}
          </ul>
        )}

        {error && (
          <p className="mx-auto mt-6 max-w-sm border-l-2 border-danger bg-danger/10 px-3 py-2 text-left text-xs text-danger" role="alert">
            {t(`slots.errors.${error}`)}
          </p>
        )}

        {loadState === 'ready' && (
          <div className="mt-10 flex items-center justify-center gap-2">
            {slots.length > 0 && (
              <button
                type="button"
                className="btn h-9 px-4 text-[11px] uppercase tracking-[0.08em]"
                onClick={() => {
                  setManaging((value) => !value)
                  setEditingId(null)
                  setAdding(false)
                  setError(null)
                }}
              >
                {managing ? t('slots.done') : t('slots.manage')}
              </button>
            )}
            {onSignOut && (
              <button type="button" className="btn h-9 px-4 text-[11px] uppercase tracking-[0.08em]" onClick={onSignOut}>
                {t('slots.signOut')}
              </button>
            )}
          </div>
        )}
      </div>

      {profileSlotId && (
        <SeatProfileModal
          systemUser={systemUser}
          slotId={profileSlotId}
          onClose={() => setProfileSlotId(null)}
          onSaved={(saved) =>
            setSlots((current) => current.map((item) => (item.id === saved.id ? saved : item)))
          }
        />
      )}
    </main>
  )
}
