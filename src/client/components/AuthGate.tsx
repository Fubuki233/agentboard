import { useCallback, useEffect, useState } from 'react'
import type { FormEvent } from 'react'
import type { AuthStatusResponse } from '@shared/auth'
import App from '../App'
import {
  AUTH_REQUIRED_EVENT,
  getAuthStatus,
  login,
  logout,
} from '../lib/auth'
import { disconnectWebSocket } from '../hooks/useWebSocket'

type GateState = 'loading' | 'authenticated' | 'unauthenticated' | 'error'

export default function AuthGate() {
  const [gateState, setGateState] = useState<GateState>('loading')
  const [status, setStatus] = useState<AuthStatusResponse | null>(null)
  const [username, setUsername] = useState('')
  const [password, setPassword] = useState('')
  const [error, setError] = useState<string | null>(null)
  const [submitting, setSubmitting] = useState(false)

  const refresh = useCallback(async () => {
    setError(null)
    setGateState('loading')
    try {
      const nextStatus = await getAuthStatus()
      setStatus(nextStatus)
      setGateState(nextStatus.authenticated ? 'authenticated' : 'unauthenticated')
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : 'Unable to reach Agentboard.')
      setGateState('error')
    }
  }, [])

  useEffect(() => {
    void refresh()
  }, [refresh])

  useEffect(() => {
    const handleAuthRequired = () => {
      disconnectWebSocket()
      setPassword('')
      setError('Your session expired. Sign in again to continue.')
      setGateState('unauthenticated')
    }
    window.addEventListener(AUTH_REQUIRED_EVENT, handleAuthRequired)
    return () => window.removeEventListener(AUTH_REQUIRED_EVENT, handleAuthRequired)
  }, [])

  const handleSubmit = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault()
    if (submitting) return
    setSubmitting(true)
    setError(null)
    try {
      const nextStatus = await login({ username, password })
      setStatus(nextStatus)
      setPassword('')
      setGateState('authenticated')
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : 'Sign in failed.')
    } finally {
      setSubmitting(false)
    }
  }

  const handleSignOut = useCallback(async () => {
    setError(null)
    try {
      await logout()
      disconnectWebSocket()
      setStatus({ required: true, authenticated: false })
      setPassword('')
      setGateState('unauthenticated')
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : 'Sign out failed.')
    }
  }, [])

  if (gateState === 'authenticated') {
    return (
      <>
        <App
          authUsername={status?.required ? status.username : undefined}
          onSignOut={status?.required ? handleSignOut : undefined}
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
        <div className="flex items-center justify-between border-b border-border px-5 py-3">
          <span className="text-[11px] font-semibold tracking-[0.18em] text-secondary">AGENTBOARD</span>
          <span className="flex items-center gap-2 text-[10px] uppercase tracking-[0.14em] text-muted">
            <span className={`h-1.5 w-1.5 ${gateState === 'error' ? 'bg-danger' : gateState === 'loading' ? 'bg-approval' : 'bg-working'}`} />
            {gateState === 'loading' ? 'checking' : gateState === 'error' ? 'offline' : 'secured'}
          </span>
        </div>

        <div className="px-5 py-7 sm:px-8 sm:py-9">
          <p className="mb-2 text-[10px] uppercase tracking-[0.16em] text-accent">Remote console / auth gate</p>
          <h1 id="auth-title" className="text-xl font-semibold tracking-tight text-primary">
            {gateState === 'error' ? 'Connection unavailable' : gateState === 'loading' ? 'Verifying session' : 'Sign in to continue'}
          </h1>
          <p className="mt-2 text-xs leading-5 text-muted">
            {gateState === 'error'
              ? 'The server did not answer the authentication check.'
              : gateState === 'loading'
                ? 'Checking this device for an active session.'
                : 'Terminal access is protected. Your credentials stay on this server.'}
          </p>

          {gateState === 'loading' && (
            <div className="mt-8 h-px w-full overflow-hidden bg-border" role="status" aria-label="Checking authentication">
              <div className="h-full w-1/3 bg-accent motion-safe:animate-pulse" />
            </div>
          )}

          {gateState === 'error' && (
            <div className="mt-7">
              <p className="border-l-2 border-danger bg-danger/10 px-3 py-2 text-xs leading-5 text-danger" role="alert">
                {error}
              </p>
              <button type="button" className="btn btn-primary mt-4 h-[44px] w-full" onClick={() => void refresh()}>
                Retry connection
              </button>
            </div>
          )}

          {gateState === 'unauthenticated' && (
            <form className="mt-7 space-y-4" onSubmit={handleSubmit}>
              <label className="block">
                <span className="mb-1.5 block text-[11px] font-medium uppercase tracking-[0.1em] text-secondary">Username</span>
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
                <span className="mb-1.5 block text-[11px] font-medium uppercase tracking-[0.1em] text-secondary">Password</span>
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

              {error && (
                <p className="border-l-2 border-danger bg-danger/10 px-3 py-2 text-xs leading-5 text-danger" role="alert">
                  {error}
                </p>
              )}

              <button type="submit" className="btn btn-primary h-[44px] w-full text-sm" disabled={submitting}>
                {submitting ? 'Authenticating…' : 'Open console'}
              </button>
            </form>
          )}
        </div>

        <div className="flex items-center justify-between border-t border-border px-5 py-3 text-[10px] uppercase tracking-[0.12em] text-muted">
          <span>Session cookie</span>
          <span>HttpOnly · SameSite</span>
        </div>
      </section>
    </main>
  )
}
