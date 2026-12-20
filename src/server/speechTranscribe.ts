/**
 * speechTranscribe.ts - Live voice input: relay browser microphone audio to Alibaba Cloud real-time ASR.
 *
 * The browser opens /ws/speech and streams 16 kHz mono PCM16 as binary frames; the server forwards them to
 * DashScope's Qwen-ASR realtime WebSocket (qwen3-asr-flash-realtime, server-side sentence detection) and
 * sends back each sentence as it grows ({type:'partial'}) and when it settles ({type:'final'}).
 * The API key never reaches the browser.
 */
import type { Hono } from 'hono'

const DEFAULT_WS_URL = 'wss://dashscope.aliyuncs.com/api-ws/v1/realtime'
const DEFAULT_MODEL = 'qwen3-asr-flash-realtime'
export const SPEECH_SAMPLE_RATE = 16000
/** Hard stop so a forgotten microphone cannot stream (and bill) forever. */
export const SPEECH_MAX_SESSION_MS = 10 * 60_000
/** Audio that arrives before the session is configured is held, up to about five seconds of it. */
const MAX_PENDING_CHUNKS = 60

export interface SpeechConfig {
  apiKey: string | null
  wsUrl: string
  model: string
  /** Optional language hint (e.g. 'zh'); unset lets the model detect it per sentence. */
  language: string | null
}

type Env = Record<string, string | undefined>

export function readSpeechConfig(env: Env = process.env): SpeechConfig {
  const apiKey = (env.AGENTBOARD_ASR_API_KEY || env.DASHSCOPE_API_KEY || '').trim()
  const wsUrl = (env.AGENTBOARD_ASR_WS_URL || '').trim() || DEFAULT_WS_URL
  const model = (env.AGENTBOARD_ASR_MODEL || '').trim() || DEFAULT_MODEL
  const language = (env.AGENTBOARD_ASR_LANGUAGE || '').trim()
  return { apiKey: apiKey || null, wsUrl, model, language: language || null }
}

export function upstreamUrl(config: Pick<SpeechConfig, 'wsUrl' | 'model'>): string {
  const url = new URL(config.wsUrl)
  url.searchParams.set('model', config.model)
  return url.toString()
}

let eventCounter = 0
const eventId = () => `event_ab${Date.now().toString(36)}${(eventCounter++).toString(36)}`

/** Configure the realtime session: 16 kHz PCM, server-side sentence detection. */
export function buildSessionUpdate(language: string | null) {
  return {
    event_id: eventId(),
    type: 'session.update',
    session: {
      modalities: ['text'],
      input_audio_format: 'pcm',
      sample_rate: SPEECH_SAMPLE_RATE,
      input_audio_transcription: language ? { language } : {},
      turn_detection: { type: 'server_vad', threshold: 0.0, silence_duration_ms: 400 },
    },
  }
}

export function buildAudioAppend(chunk: Uint8Array) {
  return { event_id: eventId(), type: 'input_audio_buffer.append', audio: Buffer.from(chunk).toString('base64') }
}

export function buildSessionFinish() {
  return { event_id: eventId(), type: 'session.finish' }
}

/** What the browser is told. */
export type SpeechClientEvent =
  | { type: 'ready' }
  | { type: 'partial'; text: string }
  | { type: 'final'; text: string }
  | { type: 'done' }
  | { type: 'error'; message: string }

/** The upstream events the relay acts on. */
export type QwenAsrEvent =
  | { kind: 'ready' }
  | { kind: 'text'; itemId: string; text: string }
  | { kind: 'completed'; itemId: string; transcript: string }
  | { kind: 'failed'; itemId: string }
  | { kind: 'finished' }
  | { kind: 'error'; message: string }

export function parseUpstreamEvent(raw: unknown): QwenAsrEvent | null {
  let event: Record<string, unknown>
  try {
    event = (typeof raw === 'string' ? JSON.parse(raw) : raw) as Record<string, unknown>
  } catch {
    return null
  }
  if (!event || typeof event !== 'object') return null
  const itemId = typeof event.item_id === 'string' ? event.item_id : ''
  switch (event.type) {
    case 'session.updated':
      return { kind: 'ready' }
    case 'conversation.item.input_audio_transcription.text': {
      // `text` is settled, `stash` may still change; together they are the sentence as heard so far.
      const text = (typeof event.text === 'string' ? event.text : '') + (typeof event.stash === 'string' ? event.stash : '')
      return { kind: 'text', itemId, text }
    }
    case 'conversation.item.input_audio_transcription.completed':
      return { kind: 'completed', itemId, transcript: typeof event.transcript === 'string' ? event.transcript : '' }
    case 'conversation.item.input_audio_transcription.failed':
      return { kind: 'failed', itemId }
    case 'session.finished':
      return { kind: 'finished' }
    case 'error': {
      const message = (event.error as { message?: unknown } | undefined)?.message
      return { kind: 'error', message: typeof message === 'string' ? message : 'Speech recognition failed' }
    }
    default:
      return null
  }
}

/**
 * Sentences can overlap: the next one may start streaming before the previous one is final. The browser
 * types one sentence at a time, so only the oldest open sentence is shown; later ones wait (keeping their
 * latest preview) until everything before them is final.
 */
export function createTranscriptSequencer() {
  const order: string[] = []
  const latest = new Map<string, string>()
  const done = new Map<string, string>()
  const shown = new Map<string, string>()

  const track = (itemId: string) => {
    if (!order.includes(itemId) && !done.has(itemId)) order.push(itemId)
  }

  const drain = (): SpeechClientEvent[] => {
    const out: SpeechClientEvent[] = []
    while (order.length > 0) {
      const head = order[0]!
      if (done.has(head)) {
        out.push({ type: 'final', text: done.get(head)! })
        order.shift()
        latest.delete(head)
        shown.delete(head)
        continue
      }
      const preview = latest.get(head)
      if (preview !== undefined && shown.get(head) !== preview) {
        out.push({ type: 'partial', text: preview })
        shown.set(head, preview)
      }
      break
    }
    return out
  }

  return {
    text(itemId: string, text: string) {
      track(itemId)
      latest.set(itemId, text)
      return drain()
    },
    completed(itemId: string, transcript: string) {
      track(itemId)
      done.set(itemId, transcript)
      return drain()
    },
    /** A sentence the service could not finish keeps whatever was already shown for it. */
    failed(itemId: string) {
      track(itemId)
      done.set(itemId, latest.get(itemId) ?? '')
      return drain()
    },
  }
}

/** The subset of a WebSocket the relay uses; injectable for tests. */
export interface UpstreamSocket {
  readonly readyState: number
  send(data: string | ArrayBufferLike | ArrayBufferView): void
  close(code?: number, reason?: string): void
  addEventListener(type: 'open' | 'message' | 'close' | 'error', listener: (event: { data?: unknown }) => void): void
}

export type ConnectUpstream = (url: string, headers: Record<string, string>) => UpstreamSocket

const connectWithBun: ConnectUpstream = (url, headers) =>
  // Bun's WebSocket accepts handshake headers; browsers' does not, which is why this runs server-side.
  new WebSocket(url, { headers } as unknown as string[]) as unknown as UpstreamSocket

export interface SpeechSocketData {
  kind: 'speech'
  authSessionId: string | null
  relay: SpeechRelay | null
}

export function isSpeechSocketData(data: unknown): data is SpeechSocketData {
  return typeof data === 'object' && data !== null && (data as { kind?: unknown }).kind === 'speech'
}

/** Minimal server-side socket surface (Bun's ServerWebSocket satisfies it). */
export interface SpeechClientSocket {
  data: SpeechSocketData
  send(data: string): unknown
  close(code?: number, reason?: string): void
}

const OPEN = 1

class SpeechRelay {
  private upstream: UpstreamSocket | null = null
  private readonly sequencer = createTranscriptSequencer()
  private started = false
  private stopRequested = false
  private ended = false
  private pending: Uint8Array[] = []
  private readonly limitTimer: ReturnType<typeof setTimeout>

  constructor(
    private readonly client: SpeechClientSocket,
    config: SpeechConfig & { apiKey: string },
    connect: ConnectUpstream
  ) {
    this.limitTimer = setTimeout(() => this.stop(), SPEECH_MAX_SESSION_MS)
    try {
      this.upstream = connect(upstreamUrl(config), {
        Authorization: `Bearer ${config.apiKey}`,
        'OpenAI-Beta': 'realtime=v1',
      })
    } catch (error) {
      this.fail(error instanceof Error ? error.message : 'Speech service unreachable')
      return
    }
    const upstream = this.upstream
    upstream.addEventListener('open', () => upstream.send(JSON.stringify(buildSessionUpdate(config.language))))
    upstream.addEventListener('message', (event) => this.onUpstream(event.data))
    upstream.addEventListener('error', () => this.fail('Speech service connection failed'))
    upstream.addEventListener('close', () => this.fail('Speech service disconnected'))
  }

  audio(chunk: Uint8Array) {
    if (this.ended || this.stopRequested) return
    if (this.started && this.upstream?.readyState === OPEN) {
      this.upstream.send(JSON.stringify(buildAudioAppend(chunk)))
      return
    }
    this.pending.push(chunk)
    if (this.pending.length > MAX_PENDING_CHUNKS) this.pending.shift()
  }

  stop() {
    if (this.ended || this.stopRequested) return
    this.stopRequested = true
    // Not configured yet: session.finish goes out right after session.updated (see onUpstream).
    if (this.started && this.upstream?.readyState === OPEN) this.upstream.send(JSON.stringify(buildSessionFinish()))
  }

  dispose() {
    if (this.ended) return
    this.ended = true
    clearTimeout(this.limitTimer)
    this.pending = []
    try {
      this.upstream?.close()
    } catch {
      // already closed
    }
  }

  private onUpstream(raw: unknown) {
    if (this.ended) return
    const event = parseUpstreamEvent(typeof raw === 'string' ? raw : new TextDecoder().decode(raw as ArrayBuffer))
    if (!event) return
    switch (event.kind) {
      case 'ready':
        if (this.started) return
        this.started = true
        for (const chunk of this.pending) this.upstream?.send(JSON.stringify(buildAudioAppend(chunk)))
        this.pending = []
        if (this.stopRequested) this.upstream?.send(JSON.stringify(buildSessionFinish()))
        this.forward([{ type: 'ready' }])
        return
      case 'text':
        this.forward(this.sequencer.text(event.itemId, event.text))
        return
      case 'completed':
        this.forward(this.sequencer.completed(event.itemId, event.transcript))
        return
      case 'failed':
        this.forward(this.sequencer.failed(event.itemId))
        return
      case 'finished':
        this.forward([{ type: 'done' }])
        this.dispose()
        this.client.close(1000, 'done')
        return
      case 'error':
        this.fail(event.message)
    }
  }

  private forward(events: SpeechClientEvent[]) {
    for (const event of events) this.client.send(JSON.stringify(event))
  }

  private fail(message: string) {
    if (this.ended) return
    this.client.send(JSON.stringify({ type: 'error', message } satisfies SpeechClientEvent))
    this.dispose()
    this.client.close(1011, 'speech error')
  }
}

export interface SpeechStreamDeps {
  env?: Env
  connect?: ConnectUpstream
}

export function createSpeechStream(deps: SpeechStreamDeps = {}) {
  const config = () => readSpeechConfig(deps.env ?? process.env)
  const connect = deps.connect ?? connectWithBun
  return {
    socketData(authSessionId: string | null): SpeechSocketData {
      return { kind: 'speech', authSessionId, relay: null }
    },
    open(ws: SpeechClientSocket) {
      const current = config()
      if (!current.apiKey) {
        ws.send(JSON.stringify({ type: 'error', message: 'Voice input is not configured' } satisfies SpeechClientEvent))
        ws.close(1011, 'not configured')
        return
      }
      ws.data.relay = new SpeechRelay(ws, { ...current, apiKey: current.apiKey }, connect)
    },
    message(ws: SpeechClientSocket, message: string | BufferSource) {
      const relay = ws.data.relay
      if (!relay) return
      if (typeof message === 'string') {
        try {
          if ((JSON.parse(message) as { type?: unknown }).type === 'stop') relay.stop()
        } catch {
          // ignore malformed control messages
        }
        return
      }
      relay.audio(ArrayBuffer.isView(message) ? new Uint8Array(message.buffer, message.byteOffset, message.byteLength) : new Uint8Array(message))
    },
    close(ws: SpeechClientSocket) {
      ws.data.relay?.dispose()
      ws.data.relay = null
    },
  }
}

export function registerSpeechRoutes(app: Hono, deps: { env?: Env } = {}) {
  app.get('/api/speech/status', (c) => c.json({ enabled: readSpeechConfig(deps.env ?? process.env).apiKey !== null }))
}
