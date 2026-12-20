/**
 * speechApi.ts - Client side of voice input: whether the server can transcribe, and the live socket URL.
 */
import { appPath } from './basePath'

export async function fetchSpeechStatus(): Promise<boolean> {
  try {
    const res = await fetch('/api/speech/status')
    if (!res.ok) return false
    const body = (await res.json()) as { enabled?: unknown }
    return body.enabled === true
  } catch {
    return false
  }
}

export function speechSocketUrl(): string {
  const scheme = window.location.protocol === 'https:' ? 'wss' : 'ws'
  return `${scheme}://${window.location.host}${appPath('/ws/speech')}`
}

/** Messages the server sends on the speech socket. */
export type SpeechServerEvent =
  | { type: 'ready' }
  | { type: 'partial'; text: string }
  | { type: 'final'; text: string }
  | { type: 'done' }
  | { type: 'error'; message: string }
