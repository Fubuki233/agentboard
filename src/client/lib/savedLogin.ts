export interface SavedLogin {
  username: string
  password: string
}

interface NativeLoginBridge {
  getSavedLogin?: () => string
  saveLogin?: (username: string, password: string) => boolean
  clearSavedLogin?: () => void
}

interface PasswordCredentialWithPassword extends Credential {
  password?: string
}

interface PasswordCredentialConstructor {
  new(data: { id: string; name: string; password: string }): Credential
}

const MAX_USERNAME_LENGTH = 128
const MAX_PASSWORD_LENGTH = 1024

function nativeLoginBridge(): NativeLoginBridge | null {
  if (typeof window === 'undefined') return null
  return (window.ReactNativeWebView as unknown as NativeLoginBridge | undefined) ?? null
}

export function parseSavedLogin(value: unknown): SavedLogin | null {
  if (!value || typeof value !== 'object') return null
  const candidate = value as Partial<SavedLogin>
  if (
    typeof candidate.username !== 'string' ||
    typeof candidate.password !== 'string' ||
    candidate.username.length === 0 ||
    candidate.password.length === 0 ||
    candidate.username.length > MAX_USERNAME_LENGTH ||
    candidate.password.length > MAX_PASSWORD_LENGTH
  ) return null
  return { username: candidate.username, password: candidate.password }
}

export async function loadSavedLogin(): Promise<SavedLogin | null> {
  const bridge = nativeLoginBridge()
  if (bridge?.getSavedLogin) {
    try {
      const raw = bridge.getSavedLogin()
      return raw ? parseSavedLogin(JSON.parse(raw)) : null
    } catch {
      return null
    }
  }

  if (typeof navigator === 'undefined' || !navigator.credentials?.get) return null
  try {
    const credential = await navigator.credentials.get({
      mediation: 'silent',
      password: true,
    } as CredentialRequestOptions) as PasswordCredentialWithPassword | null
    return parseSavedLogin({
      username: credential?.id,
      password: credential?.password,
    })
  } catch {
    return null
  }
}

export async function saveLogin(login: SavedLogin): Promise<boolean> {
  const validated = parseSavedLogin(login)
  if (!validated) return false

  const bridge = nativeLoginBridge()
  if (bridge?.saveLogin) {
    try {
      return bridge.saveLogin(validated.username, validated.password)
    } catch {
      return false
    }
  }

  if (typeof navigator === 'undefined' || !navigator.credentials?.store) return false
  const PasswordCredentialClass = (
    globalThis as typeof globalThis & { PasswordCredential?: PasswordCredentialConstructor }
  ).PasswordCredential
  if (!PasswordCredentialClass) return false
  try {
    await navigator.credentials.store(new PasswordCredentialClass({
      id: validated.username,
      name: validated.username,
      password: validated.password,
    }))
    return true
  } catch {
    return false
  }
}

export async function disableAutomaticLogin(): Promise<void> {
  const bridge = nativeLoginBridge()
  if (bridge?.clearSavedLogin) {
    try {
      bridge.clearSavedLogin()
    } catch {
      // A failed native cleanup must not prevent logout.
    }
    return
  }

  if (typeof navigator === 'undefined' || !navigator.credentials?.preventSilentAccess) return
  try {
    await navigator.credentials.preventSilentAccess()
  } catch {
    // Credential-manager support varies by browser and browsing mode.
  }
}
