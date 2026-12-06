// SeatProfileModal.tsx - Edit who works in a workspace slot.
//
// The profile is what the agents in that slot are told about the person:
// name, emails, role and notes. Agents link the Notion user themselves (by
// email), so the Notion row only shows whether one is linked and lets the
// person unlink it.
import { useEffect, useState } from 'react'
import type { FormEvent } from 'react'
import { PlusIcon, XCloseIcon } from '@untitledui-icons/react/line'
import type { WorkspaceSlot } from '@shared/slots'
import {
  normalizeSeatProfilePatch,
  SEAT_PROFILE_LIMITS,
  MAX_SEAT_EMAILS,
  type SeatProfile,
  type SeatProfileField,
} from '@shared/seatProfile'
import { useAppTranslation } from '../i18n/useAppTranslation'
import { useEscapeToClose } from '../hooks/useEscapeToClose'
import {
  fetchSlots,
  SlotRequestError,
  updateSlotProfile,
  type SlotApiError,
} from '../lib/workspaceSlot'

interface SeatProfileModalProps {
  systemUser: string
  slotId: string
  onClose: () => void
  onSaved?: (slot: WorkspaceSlot) => void
}

type LoadState = 'loading' | 'ready' | 'error'

interface Draft {
  displayName: string
  emails: string[]
  role: string
  notionUserId: string
  notes: string
}

function toDraft(profile: SeatProfile | undefined): Draft {
  return {
    displayName: profile?.displayName ?? '',
    emails: profile?.emails.length ? [...profile.emails] : [''],
    role: profile?.role ?? '',
    notionUserId: profile?.notionUserId ?? '',
    notes: profile?.notes ?? '',
  }
}

/** The patch sent to the server: the whole profile, with empty email rows dropped. */
export function draftToPatch(draft: Draft): Record<SeatProfileField, unknown> {
  return {
    displayName: draft.displayName,
    emails: draft.emails.map((email) => email.trim()).filter(Boolean),
    role: draft.role,
    notionUserId: draft.notionUserId,
    notes: draft.notes,
  }
}

const FIELD_LABEL_CLASS = 'pt-2 text-xs text-secondary'

export default function SeatProfileModal({
  systemUser,
  slotId,
  onClose,
  onSaved,
}: SeatProfileModalProps) {
  const { t } = useAppTranslation()
  const [loadState, setLoadState] = useState<LoadState>('loading')
  const [reloadKey, setReloadKey] = useState(0)
  const [draft, setDraft] = useState<Draft>(() => toDraft(undefined))
  const [invalidField, setInvalidField] = useState<SeatProfileField | null>(null)
  const [requestError, setRequestError] = useState<SlotApiError | null>(null)
  const [saving, setSaving] = useState(false)
  useEscapeToClose(true, onClose)

  useEffect(() => {
    let cancelled = false
    setLoadState('loading')
    fetchSlots(systemUser)
      .then((slots) => {
        if (cancelled) return
        const slot = slots.find((item) => item.id === slotId)
        if (!slot) {
          setRequestError('not_found')
          setLoadState('error')
          return
        }
        setDraft(toDraft(slot.profile))
        setLoadState('ready')
      })
      .catch(() => {
        if (!cancelled) setLoadState('error')
      })
    return () => {
      cancelled = true
    }
  }, [systemUser, slotId, reloadKey])

  const update = (changes: Partial<Draft>) => {
    setDraft((current) => ({ ...current, ...changes }))
    setInvalidField(null)
    setRequestError(null)
  }

  const setEmail = (index: number, value: string) =>
    update({ emails: draft.emails.map((email, i) => (i === index ? value : email)) })

  const removeEmail = (index: number) => {
    const emails = draft.emails.filter((_, i) => i !== index)
    update({ emails: emails.length ? emails : [''] })
  }

  const handleSubmit = (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault()
    const patch = draftToPatch(draft)
    const parsed = normalizeSeatProfilePatch(patch)
    if (!parsed.ok) {
      setInvalidField(parsed.field ?? null)
      return
    }
    setSaving(true)
    setRequestError(null)
    updateSlotProfile(systemUser, slotId, parsed.patch)
      .then((slot) => {
        onSaved?.(slot)
        onClose()
      })
      .catch((cause: unknown) => {
        if (cause instanceof SlotRequestError && cause.code === 'invalid_profile' && cause.field) {
          setInvalidField(cause.field)
        } else {
          setRequestError(cause instanceof SlotRequestError ? cause.code : 'unknown')
        }
      })
      .finally(() => setSaving(false))
  }

  const fieldError = (field: SeatProfileField) =>
    invalidField === field ? (
      <p className="mt-1 text-xs text-danger" role="alert">
        {t(`seatProfile.invalid.${field}`, {
          max: field === 'emails' ? MAX_SEAT_EMAILS : SEAT_PROFILE_LIMITS[field],
        })}
      </p>
    ) : null

  const canAddEmail = draft.emails.length < MAX_SEAT_EMAILS && draft.emails.every((email) => email.trim())

  return (
    <div
      className="fixed inset-0 z-[60] flex items-center justify-center bg-black/60 px-4"
      onClick={onClose}
      role="presentation"
    >
      <div
        className="flex max-h-[90dvh] w-full max-w-md flex-col border border-border bg-elevated shadow-2xl"
        role="dialog"
        aria-modal="true"
        aria-labelledby="seat-profile-title"
        onClick={(event) => event.stopPropagation()}
      >
        <div className="border-b border-border px-4 py-3">
          <h2 id="seat-profile-title" className="text-sm font-semibold text-primary">
            {t('seatProfile.title')}
          </h2>
        </div>

        {loadState === 'loading' && (
          <p className="px-4 py-6 text-xs text-muted" role="status">{t('seatProfile.loading')}</p>
        )}

        {loadState === 'error' && (
          <div className="px-4 py-4">
            <p className="text-xs text-danger" role="alert">
              {requestError === 'not_found' ? t('slots.errors.not_found') : t('seatProfile.loadFailed')}
            </p>
            {requestError !== 'not_found' && (
              <button
                type="button"
                className="btn mt-3 h-8 px-3 text-xs"
                onClick={() => setReloadKey((key) => key + 1)}
              >
                {t('slots.retry')}
              </button>
            )}
          </div>
        )}

        {loadState === 'ready' && (
          <form className="flex min-h-0 flex-1 flex-col" onSubmit={handleSubmit} noValidate>
            <div className="grid min-h-0 flex-1 grid-cols-[5rem_1fr] items-start gap-x-3 gap-y-3 overflow-y-auto px-4 py-4">
              <label htmlFor="seat-profile-name" className={FIELD_LABEL_CLASS}>
                {t('seatProfile.name')}
              </label>
              <div>
                <input
                  id="seat-profile-name"
                  className="input h-9 text-sm"
                  value={draft.displayName}
                  maxLength={SEAT_PROFILE_LIMITS.displayName}
                  onChange={(event) => update({ displayName: event.target.value })}
                  autoFocus
                />
                {fieldError('displayName')}
              </div>

              <span id="seat-profile-emails" className={FIELD_LABEL_CLASS}>
                {t('seatProfile.emails')}
              </span>
              <div role="group" aria-labelledby="seat-profile-emails">
                <ul className="flex flex-col gap-2">
                  {draft.emails.map((email, index) => (
                    <li key={index} className="flex items-center gap-2">
                      <input
                        type="email"
                        className="input h-9 min-w-0 flex-1 text-sm"
                        value={email}
                        maxLength={SEAT_PROFILE_LIMITS.emails}
                        onChange={(event) => setEmail(index, event.target.value)}
                        aria-label={t('seatProfile.emailN', { n: index + 1 })}
                      />
                      {(draft.emails.length > 1 || email) && (
                        <button
                          type="button"
                          className="btn h-9 w-9 shrink-0 p-0"
                          onClick={() => removeEmail(index)}
                          aria-label={t('seatProfile.removeEmail', { email: email || index + 1 })}
                          title={t('seatProfile.removeEmail', { email: email || index + 1 })}
                        >
                          <XCloseIcon width={14} height={14} className="mx-auto" />
                        </button>
                      )}
                    </li>
                  ))}
                </ul>
                {canAddEmail && (
                  <button
                    type="button"
                    className="mt-2 inline-flex h-8 items-center gap-1 text-xs text-secondary hover:text-primary"
                    onClick={() => update({ emails: [...draft.emails, ''] })}
                  >
                    <PlusIcon width={14} height={14} />
                    {t('seatProfile.addEmail')}
                  </button>
                )}
                {fieldError('emails')}
              </div>

              <label htmlFor="seat-profile-role" className={FIELD_LABEL_CLASS}>
                {t('seatProfile.role')}
              </label>
              <div>
                <input
                  id="seat-profile-role"
                  className="input h-9 text-sm"
                  value={draft.role}
                  maxLength={SEAT_PROFILE_LIMITS.role}
                  onChange={(event) => update({ role: event.target.value })}
                />
                {fieldError('role')}
              </div>

              <span className={FIELD_LABEL_CLASS}>Notion</span>
              <div className="flex min-h-9 items-center justify-between gap-3">
                <span className="text-sm text-primary">
                  {draft.notionUserId ? t('seatProfile.notionLinked') : t('seatProfile.notionUnlinked')}
                </span>
                {draft.notionUserId && (
                  <button
                    type="button"
                    className="btn h-8 shrink-0 px-3 text-xs"
                    onClick={() => update({ notionUserId: '' })}
                  >
                    {t('seatProfile.notionUnlink')}
                  </button>
                )}
              </div>

              <label htmlFor="seat-profile-notes" className={FIELD_LABEL_CLASS}>
                {t('seatProfile.notes')}
              </label>
              <div>
                <textarea
                  id="seat-profile-notes"
                  className="input min-h-[5rem] resize-y text-sm"
                  value={draft.notes}
                  maxLength={SEAT_PROFILE_LIMITS.notes}
                  onChange={(event) => update({ notes: event.target.value })}
                />
                {fieldError('notes')}
              </div>
            </div>

            {requestError && (
              <p className="mx-4 mb-3 border-l-2 border-danger bg-danger/10 px-3 py-2 text-xs text-danger" role="alert">
                {t(`slots.errors.${requestError}`)}
              </p>
            )}

            <div className="flex justify-end gap-2 border-t border-border px-4 py-2">
              <button type="button" className="btn h-8 px-3 text-xs" onClick={onClose}>
                {t('slots.cancel')}
              </button>
              <button type="submit" className="btn btn-primary h-8 px-3 text-xs" disabled={saving}>
                {t('slots.save')}
              </button>
            </div>
          </form>
        )}
      </div>
    </div>
  )
}
