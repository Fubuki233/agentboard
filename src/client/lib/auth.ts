import type {
  AuthErrorResponse,
  AuthStatusResponse,
  LoginRequest,
} from '@shared/auth'

export const AUTH_REQUIRED_EVENT = 'agentboard:auth-required'

/** A sign-in request the server answered with an error status. */
export class AuthRequestError extends Error {
  readonly status: number | null

  constructor(message: string, status: number | null) {
    super(message)
    this.name = 'AuthRequestError'
    this.status = status
  }
}

/** Only a 401 means the saved password is wrong; anything else is worth retrying. */
export function isCredentialRejection(error: unknown): boolean {
  return error instanceof AuthRequestError && error.status === 401
}

async function readError(response: Response, fallback: string): Promise<string> {
  try {
    const body = await response.json() as AuthErrorResponse
    return typeof body.error === 'string' ? body.error : fallback
  } catch {
    return fallback
  }
}

export async function getAuthStatus(): Promise<AuthStatusResponse> {
  const response = await fetch('/api/auth/status', {
    cache: 'no-store',
    credentials: 'same-origin',
  })
  if (!response.ok) {
    throw new Error(await readError(response, 'Unable to check authentication status.'))
  }
  return response.json() as Promise<AuthStatusResponse>
}

export async function login(credentials: LoginRequest): Promise<AuthStatusResponse> {
  const response = await fetch('/api/auth/login', {
    method: 'POST',
    credentials: 'same-origin',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(credentials),
  })
  if (!response.ok) {
    throw new AuthRequestError(await readError(response, 'Sign in failed.'), response.status)
  }
  return response.json() as Promise<AuthStatusResponse>
}

export async function logout(): Promise<void> {
  const response = await fetch('/api/auth/logout', {
    method: 'POST',
    credentials: 'same-origin',
  })
  if (!response.ok && response.status !== 401) {
    throw new Error(await readError(response, 'Sign out failed.'))
  }
}

export function notifyAuthRequired(): void {
  window.dispatchEvent(new Event(AUTH_REQUIRED_EVENT))
}
