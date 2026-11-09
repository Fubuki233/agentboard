/**
 * Web Audio API playback of the bundled notification sounds.
 * Clips are decoded once and cached; the catalog holds the available choices.
 */
import { appPath } from '../lib/basePath'
import { useSettingsStore } from '../stores/settingsStore'
import { resolveSound, type SoundOption, type SoundRole } from './soundCatalog'

// Lazy AudioContext singleton
let audioContext: AudioContext | null = null

// After sleep/wake, Safari's AudioContext can go zombie (reports "running" but
// produces no audio) or suspended (needs a fresh user gesture to resume).
// This flag tells App.tsx to re-register user-gesture listeners.
let _needsUserGesture = false

// Rate limiting: track last play time per sound type
const lastPlayTime: Record<string, number> = {}
const RATE_LIMIT_MS = 500 // Minimum ms between same sound type

function getAudioContext(): AudioContext | null {
  if (typeof window === 'undefined') return null

  // Handle closed context (can happen after iOS background/lifecycle events)
  if (audioContext?.state === 'closed') {
    audioContext = null
  }

  if (!audioContext) {
    const AudioContextCtor =
      window.AudioContext ?? (window as unknown as { webkitAudioContext?: typeof AudioContext }).webkitAudioContext
    if (!AudioContextCtor) return null
    audioContext = new AudioContextCtor()
  }
  return audioContext
}

/**
 * Close and recreate the AudioContext. Safari's context can become a zombie
 * after sleep/wake — reports state==="running" but produces no audio.
 */
function recreateAudioContext(): void {
  if (audioContext) {
    audioContext.close().catch(() => {})
    audioContext = null
  }
  getAudioContext()
}

export function needsUserGesture(): boolean {
  return _needsUserGesture
}

// Recover audio after sleep/wake.
function handleWakeDetected(): void {
  if (!audioContext) return
  // Always recreate — after real sleep the context is either zombie or suspended
  recreateAudioContext()
  _needsUserGesture = true
}

if (typeof window !== 'undefined') {
  // 'pageshow' fires on bfcache restore and some wake scenarios
  window.addEventListener('pageshow', (e) => {
    if (e.persisted) handleWakeDetected()
  })

  // Visibility change catches most desktop Safari wake scenarios
  document.addEventListener('visibilitychange', () => {
    if (document.visibilityState === 'visible') handleWakeDetected()
  })

  // Time-jump detection: catches ALL wake scenarios including ones that don't
  // fire visibilitychange (Power Nap, external display wake, etc.).
  // Polls every 5s; if >15s elapsed, the machine almost certainly slept.
  let lastTick = Date.now()
  setInterval(() => {
    const now = Date.now()
    if (now - lastTick > 15_000) {
      handleWakeDetected()
    }
    lastTick = now
  }, 5_000)
}

/**
 * Prime the AudioContext for later playback.
 * Call this from a user gesture (click/tap) to unlock audio on iOS/Safari.
 */
export async function primeAudio(): Promise<void> {
  const ctx = getAudioContext()
  if (ctx && ctx.state === 'suspended') {
    await ctx.resume().catch(() => {})
  }
  _needsUserGesture = false
}

async function ensureRunning(ctx: AudioContext): Promise<void> {
  if (ctx.state === 'suspended') {
    await ctx.resume().catch(() => {
      // Ignore resume failures (autoplay policy)
    })
  }
}

const decodedSounds = new Map<string, Promise<AudioBuffer | null>>()

function loadSound(ctx: AudioContext, sound: SoundOption): Promise<AudioBuffer | null> {
  let pending = decodedSounds.get(sound.file)
  if (!pending) {
    pending = fetch(appPath(`/sounds/${sound.file}`))
      .then((response) => response.arrayBuffer())
      .then((data) => ctx.decodeAudioData(data))
      .catch(() => {
        decodedSounds.delete(sound.file)
        return null
      })
    decodedSounds.set(sound.file, pending)
  }
  return pending
}

async function playSound(sound: SoundOption): Promise<void> {
  const ctx = getAudioContext()
  if (!ctx) return

  await ensureRunning(ctx)
  // Guard: don't create nodes if context is still suspended (autoplay blocked)
  if (ctx.state !== 'running') return

  const buffer = await loadSound(ctx, sound)
  if (!buffer) return

  const source = ctx.createBufferSource()
  const gain = ctx.createGain()
  source.buffer = buffer
  gain.gain.value = Math.min(1, useSettingsStore.getState().soundVolume * sound.gain)
  source.connect(gain)
  gain.connect(ctx.destination)
  source.onended = () => {
    source.disconnect()
    gain.disconnect()
  }
  source.start()
}

async function playRole(role: SoundRole): Promise<void> {
  // Rate limit to prevent burst notifications
  const now = Date.now()
  if (now - (lastPlayTime[role] || 0) < RATE_LIMIT_MS) return
  lastPlayTime[role] = now
  try {
    await playSound(resolveSound(role, useSettingsStore.getState().soundChoices?.[role]))
  } catch {
    // Ignore all playback errors
  }
}

/** Plays one specific clip, bypassing the rate limit, for settings previews. */
export async function previewSound(role: SoundRole, id: string): Promise<void> {
  try {
    await playSound(resolveSound(role, id))
  } catch {
    // Ignore all playback errors
  }
}

/** An agent is blocked and needs a decision. */
export const playPermissionSound = () => playRole('attention')

/** An agent finished its turn. */
export const playIdleSound = () => playRole('completion')

/** The connection to the server dropped. */
export const playFailureSound = () => playRole('failure')
