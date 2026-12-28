import { useCallback, useEffect, useRef, useState } from 'react'
import type { FormEvent } from 'react'
import type { AuthStatusResponse } from '@shared/auth'
import App from '../App'
import {
  AUTH_REQUIRED_EVENT,
  getAuthStatus,
  isCredentialRejection,
  login,
  logout,
} from '../lib/auth'
import { disconnectWebSocket } from '../hooks/useWebSocket'
import { useSettingsStore } from '../stores/settingsStore'
import { enterWorkspaceLayout } from '../stores/workspaceLayoutScope'
import { useAppTranslation } from '../i18n/useAppTranslation'
import LanguageSelect from './LanguageSelect'
import SlotPicker, { slotDisplayName } from './SlotPicker'
import type { WorkspaceSlot } from '@shared/slots'
import {
  clearSelectedSlot,
  fetchSlots,
  getSelectedSlot,
  setSelectedSlot,
} from '../lib/workspaceSlot'
import ConnectionSettingsModal from './ConnectionSettingsModal'
import {
  isCurrentBackend,
  selectLoginBackend,
  submitLoginToBackend,
} from '../lib/backendAddresses'
import {
  disableAutomaticLogin,
  loadSavedLogin,
  saveLogin,
  type SavedLogin,
} from '../lib/savedLogin'
import { autoLoginRetryDelayMs } from '../lib/autoLoginRetry'
import { forgetDrafts } from '../lib/newSessionDraft'

type GateState = 'loading' | 'authenticated' | 'unauthenticated' | 'error'
// 'checking' validates the tab's stored slot; 'picking' shows the slot picker.
type SlotState =
  | { kind: 'checking' }
  | { kind: 'picking' }
  | { kind: 'selected'; slot: WorkspaceSlot }

function reloadApp() {
  disconnectWebSocket()
  window.location.reload()
}

export default function AuthGate() {
  const { t } = useAppTranslation()
  const translationRef = useRef(t)
  translationRef.current = t
  const [gateState, setGateState] = useState<GateState>('loading')
  const [status, setStatus] = useState<AuthStatusResponse | null>(null)
  const [username, setUsername] = useState('')
  const [password, setPassword] = useState('')
  const [error, setError] = useState<string | null>(null)
  const [submitting, setSubmitting] = useState(false)
  const [selectingBackend, setSelectingBackend] = useState(false)
  const [automaticLogin, setAutomaticLogin] = useState(false)
  const [rememberPassword, setRememberPassword] = useState(false)
  const [settingsOpen, setSettingsOpen] = useState(false)
  const autoLoginAttemptedRef = useRef(false)
  const autoLoginBlockedRef = useRef(false)
  const loginInFlightRef = useRef(false)
  const autoRetryAttemptRef = useRef(0)
  const autoRetryTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null)
  const [autoRetryTick, setAutoRetryTick] = useState(0)
  const [slotState, setSlotState] = useState<SlotState>({ kind: 'checking' })
  const selectedSystemUser = useSettingsStore((state) => state.selectedSystemUser)
  const setSelectedSystemUser = useSettingsStore((state) => state.setSelectedSystemUser)
  const activeSystemUser = selectedSystemUser ?? status?.defaultSystemUser ?? ''

  const applyAvailableSystemUser = useCallback((nextStatus: AuthStatusResponse) => {
    const current = useSettingsStore.getState().selectedSystemUser
    const availableUsers = nextStatus.systemUsers ?? []
    const nextUser = availableUsers.includes(current ?? '')
      ? current
      : nextStatus.defaultSystemUser ?? availableUsers[0] ?? null
    setSelectedSystemUser(nextUser)
  }, [setSelectedSystemUser])

  const refresh = useCallback(async () => {
    setError(null)
    setGateState('loading')
    try {
      const nextStatus = await getAuthStatus()
      applyAvailableSystemUser(nextStatus)
      setStatus(nextStatus)
      setGateState(nextStatus.authenticated ? 'authenticated' : 'unauthenticated')
      if (!nextStatus.authenticated && typeof window !== 'undefined') {
        const loginError = new URLSearchParams(window.location.search).get('loginError')
        if (loginError) {
          autoLoginBlockedRef.current = true
          autoLoginAttemptedRef.current = true
          setRememberPassword(false)
          setPassword('')
          void disableAutomaticLogin()
          setError(loginError === 'rate-limited'
            ? translationRef.current('auth.rateLimited')
            : translationRef.current('auth.signInFailed'))
          if (window.history?.replaceState) {
            const nextUrl = `${window.location.pathname}${window.location.hash}`
            window.history.replaceState({}, '', nextUrl)
          }
        }
      }
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : translationRef.current('auth.unreachable'))
      setGateState('error')
    }
  }, [applyAvailableSystemUser])

  useEffect(() => {
    void refresh()
  }, [refresh])

  // Each identity keeps its own terminal layout; load it before the workspace mounts.
  const enterSlot = useCallback((slot: WorkspaceSlot) => {
    enterWorkspaceLayout(activeSystemUser, slot.id)
    setSlotState({ kind: 'selected', slot })
  }, [activeSystemUser])

  useEffect(() => {
    if (gateState !== 'authenticated' || slotState.kind !== 'checking') return
    const storedSlot = getSelectedSlot()
    if (!storedSlot) {
      setSlotState({ kind: 'picking' })
      return
    }
    let cancelled = false
    // Confirm the tab's slot still exists before connecting with it.
    fetchSlots(activeSystemUser)
      .then((slots) => {
        if (cancelled) return
        const slot = slots.find((item) => item.id === storedSlot)
        if (slot) {
          enterSlot(slot)
        } else {
          clearSelectedSlot()
          setSlotState({ kind: 'picking' })
        }
      })
      .catch(() => {
        if (!cancelled) setSlotState({ kind: 'picking' })
      })
    return () => {
      cancelled = true
    }
  }, [activeSystemUser, enterSlot, gateState, slotState.kind])

  useEffect(() => {
    const handleAuthRequired = () => {
      disconnectWebSocket()
      autoLoginAttemptedRef.current = false
      autoLoginBlockedRef.current = false
      setPassword('')
      setError(t('auth.expired'))
      setGateState('unauthenticated')
    }
    window.addEventListener(AUTH_REQUIRED_EVENT, handleAuthRequired)
    return () => window.removeEventListener(AUTH_REQUIRED_EVENT, handleAuthRequired)
  }, [t])

  const performLogin = useCallback(async (
    credentials: SavedLogin,
    remember: boolean,
    automatic: boolean,
  ) => {
    if (loginInFlightRef.current) return
    loginInFlightRef.current = true
    setSubmitting(true)
    setSelectingBackend(true)
    setAutomaticLogin(automatic)
    setError(null)
    try {
      const selectedBackend = await selectLoginBackend()
      if (!selectedBackend) {
        throw new Error(t('auth.noBackendAvailable'))
      }
      if (!isCurrentBackend(selectedBackend.address)) {
        if (remember) await saveLogin(credentials)
        else await disableAutomaticLogin()
        submitLoginToBackend(selectedBackend.address, credentials)
        return
      }
      setSelectingBackend(false)
      const nextStatus = await login(credentials)
      if (remember) await saveLogin(credentials)
      else await disableAutomaticLogin()
      applyAvailableSystemUser(nextStatus)
      setStatus(nextStatus)
      setPassword('')
      autoRetryAttemptRef.current = 0
      if (automatic) {
        // Signing back in on its own (expired session, restarted server) keeps the slot in use.
        setSlotState({ kind: 'checking' })
      } else {
        // A deliberate sign-in starts at the slot picker, like choosing a profile.
        clearSelectedSlot()
        setSlotState({ kind: 'picking' })
      }
      setGateState('authenticated')
    } catch (cause) {
      if (automatic && isCredentialRejection(cause)) {
        await disableAutomaticLogin()
        setRememberPassword(false)
        setPassword('')
      } else if (automatic) {
        // The server is restarting or unreachable; the saved password is still good.
        autoRetryAttemptRef.current += 1
        if (autoRetryTimerRef.current) clearTimeout(autoRetryTimerRef.current)
        autoRetryTimerRef.current = setTimeout(() => {
          autoRetryTimerRef.current = null
          autoLoginAttemptedRef.current = false
          setAutoRetryTick((tick) => tick + 1)
        }, autoLoginRetryDelayMs(autoRetryAttemptRef.current))
      }
      setError(cause instanceof Error ? cause.message : t('auth.signInFailed'))
    } finally {
      loginInFlightRef.current = false
      setSelectingBackend(false)
      setAutomaticLogin(false)
      setSubmitting(false)
    }
  }, [applyAvailableSystemUser, t])

  useEffect(() => {
    if (
      gateState !== 'unauthenticated' ||
      submitting ||
      autoLoginAttemptedRef.current ||
      autoLoginBlockedRef.current
    ) return
    autoLoginAttemptedRef.current = true
    void loadSavedLogin().then((savedLogin) => {
      if (!savedLogin || autoLoginBlockedRef.current) return
      setUsername(savedLogin.username)
      setPassword(savedLogin.password)
      setRememberPassword(true)
      void performLogin(savedLogin, true, true)
    })
  }, [gateState, performLogin, submitting, autoRetryTick])

  useEffect(() => () => {
    if (autoRetryTimerRef.current) clearTimeout(autoRetryTimerRef.current)
  }, [])

  const handleSubmit = (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault()
    void performLogin({ username, password }, rememberPassword, false)
  }

  const handleSignOut = useCallback(async () => {
    setError(null)
    try {
      await logout()
      clearSelectedSlot()
      forgetDrafts()
      setSlotState({ kind: 'checking' })
      autoLoginAttemptedRef.current = true
      autoLoginBlockedRef.current = true
      await disableAutomaticLogin()
      disconnectWebSocket()
      setStatus((current) => ({
        required: true,
        authenticated: false,
        systemUsers: current?.systemUsers,
        defaultSystemUser: current?.defaultSystemUser,
      }))
      setPassword('')
      setRememberPassword(false)
      setGateState('unauthenticated')
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : t('auth.signOutFailed'))
    }
  }, [t])

  if (gateState === 'authenticated' && slotState.kind !== 'selected') {
    if (slotState.kind === 'checking') {
      return (
        <main className="flex min-h-[100dvh] w-full items-center justify-center bg-base" role="status" aria-label={t('slots.loading')}>
          <div className="h-px w-48 overflow-hidden bg-border">
            <div className="h-full w-1/3 bg-accent motion-safe:animate-pulse" />
          </div>
        </main>
      )
    }
    return (
      <SlotPicker
        systemUser={activeSystemUser}
        onSelect={(slot) => {
          setSelectedSlot(slot.id)
          enterSlot(slot)
        }}
        onSignOut={status?.required ? handleSignOut : undefined}
      />
    )
  }

  if (gateState === 'authenticated' && slotState.kind === 'selected') {
    return (
      <>
        <App
          authUsername={status?.required ? status.username : undefined}
          onSignOut={status?.required ? handleSignOut : undefined}
          systemUsers={status?.systemUsers ?? []}
          systemUser={activeSystemUser || undefined}
          onSystemUserChange={() => {
            // Slots belong to a server user, so a new user starts at the picker.
            clearSelectedSlot()
            reloadApp()
          }}
          slotName={slotDisplayName(slotState.slot, t('slots.defaultName'))}
          onSwitchSlot={() => {
            clearSelectedSlot()
            reloadApp()
          }}
        />
        {error && (
          <div className="fixed bottom-4 left-1/2 z-50 w-[calc(100%_-_2rem)] max-w-sm -translate-x-1/2 border border-danger/40 bg-elevated px-4 py-3 text-xs text-danger shadow-xl" role="alert">
            {error}
          </div>
        )}
      </>
    )
  }

  return (
    <main className="relative flex min-h-[100dvh] w-full items-center justify-center overflow-y-auto bg-base px-5 py-10 text-primary sm:px-8">
      <div className="pointer-events-none absolute inset-y-0 left-0 hidden w-16 border-r border-border-subtle sm:block" aria-hidden="true">
        <span className="absolute left-[29px] top-[18%] h-2 w-2 bg-accent" />
        <span className="absolute left-[31px] top-[calc(18%+8px)] h-[64%] w-px bg-border" />
        <span className="absolute bottom-[18%] left-[29px] h-2 w-2 border border-muted" />
      </div>

      <section className="w-full max-w-[420px] border border-border bg-elevated shadow-2xl shadow-black/30" aria-labelledby="auth-title">
        <div className="flex min-h-[47px] items-center justify-between border-b border-border px-5 py-2.5">
          <span className={`h-1.5 w-1.5 ${gateState === 'error' ? 'bg-danger' : gateState === 'loading' ? 'bg-approval' : 'bg-working'}`} />
          <button
            type="button"
            className="btn px-2.5 py-1 text-[10px] uppercase tracking-[0.08em]"
            onClick={() => setSettingsOpen(true)}
          >
            {t('settings.title')}
          </button>
        </div>

        <div className="px-5 py-7 sm:px-8 sm:py-9">
          <div className="flex items-start justify-end gap-4">
            <h1 id="auth-title" className="sr-only">
              {t('auth.title')}
            </h1>
            <LanguageSelect id="login-language" showLabel={false} className="w-32" />
          </div>

          {gateState === 'loading' && (
            <div className="mt-8 h-px w-full overflow-hidden bg-border" role="status" aria-label={t('auth.checking')}>
              <div className="h-full w-1/3 bg-accent motion-safe:animate-pulse" />
            </div>
          )}

          {gateState === 'error' && (
            <div className="mt-7">
              <p className="border-l-2 border-danger bg-danger/10 px-3 py-2 text-xs leading-5 text-danger" role="alert">
                {error}
              </p>
              <button type="button" className="btn btn-primary mt-4 h-[44px] w-full" onClick={() => void refresh()}>
                {t('auth.retry')}
              </button>
            </div>
          )}

          {gateState === 'unauthenticated' && (
            <form className="mt-7 space-y-4" onSubmit={handleSubmit}>
              <label className="block">
                <span className="mb-1.5 block text-[11px] font-medium uppercase tracking-[0.1em] text-secondary">{t('auth.serverUser')}</span>
                <select
                  className="input h-[44px]"
                  name="systemUser"
                  value={selectedSystemUser ?? status?.defaultSystemUser ?? ''}
                  onChange={(event) => setSelectedSystemUser(event.target.value)}
                  disabled={submitting || !(status?.systemUsers?.length ?? 0)}
                  required
                >
                  {(status?.systemUsers ?? []).map((systemUser) => (
                    <option key={systemUser} value={systemUser}>{systemUser}</option>
                  ))}
                </select>
              </label>
              <label className="block">
                <span className="mb-1.5 block text-[11px] font-medium uppercase tracking-[0.1em] text-secondary">{t('auth.username')}</span>
                <input
                  className="input h-[44px]"
                  name="username"
                  autoComplete="username"
                  autoCapitalize="none"
                  spellCheck={false}
                  value={username}
                  onChange={(event) => setUsername(event.target.value)}
                  disabled={submitting}
                  required
                  autoFocus
                />
              </label>

              <label className="block">
                <span className="mb-1.5 block text-[11px] font-medium uppercase tracking-[0.1em] text-secondary">{t('auth.password')}</span>
                <input
                  className="input h-[44px]"
                  name="password"
                  type="password"
                  autoComplete="current-password"
                  value={password}
                  onChange={(event) => setPassword(event.target.value)}
                  disabled={submitting}
                  required
                />
              </label>

              <label className="flex cursor-pointer items-start gap-2.5 text-xs text-secondary">
                <input
                  className="mt-0.5 h-4 w-4 shrink-0 accent-accent"
                  name="rememberPassword"
                  type="checkbox"
                  checked={rememberPassword}
                  onChange={(event) => setRememberPassword(event.target.checked)}
                  disabled={submitting}
                />
                <span className="text-primary">{t('auth.rememberPassword')}</span>
              </label>

              {error && (
                <p className="border-l-2 border-danger bg-danger/10 px-3 py-2 text-xs leading-5 text-danger" role="alert">
                  {error}
                </p>
              )}

              <button
                type="submit"
                className="btn btn-primary h-[44px] w-full text-sm"
                disabled={submitting}
                aria-busy={selectingBackend || undefined}
                aria-label={selectingBackend ? t('auth.selectingBackend') : undefined}
              >
                {selectingBackend
                  ? (
                    <>
                      <svg
                        className="h-4 w-4 animate-spin"
                        viewBox="0 0 24 24"
                        fill="none"
                        aria-hidden="true"
                      >
                        <circle cx="12" cy="12" r="9" stroke="currentColor" strokeWidth="2" opacity="0.25" />
                        <path d="M21 12a9 9 0 0 0-9-9" stroke="currentColor" strokeWidth="2" strokeLinecap="round" />
                      </svg>
                      <span className="sr-only">{t('auth.selectingBackend')}</span>
                    </>
                  )
                  : automaticLogin
                    ? t('auth.automaticLogin')
                    : submitting
                      ? t('auth.loggingIn')
                      : t('auth.title')}
              </button>
            </form>
          )}
        </div>

        <div className="min-h-[37px] border-t border-border" aria-hidden="true" />
      </section>
      <ConnectionSettingsModal
        isOpen={settingsOpen}
        onClose={() => setSettingsOpen(false)}
      />
    </main>
  )
}
