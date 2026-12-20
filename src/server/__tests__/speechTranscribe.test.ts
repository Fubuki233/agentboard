import { describe, expect, test } from 'bun:test'
import {
  buildAudioAppend,
  buildSessionFinish,
  buildSessionUpdate,
  createSpeechStream,
  createTranscriptSequencer,
  parseUpstreamEvent,
  readSpeechConfig,
  upstreamUrl,
  type UpstreamSocket,
} from '../speechTranscribe'

describe('config and url (C1)', () => {
  test('defaults and overrides', () => {
    expect(readSpeechConfig({})).toEqual({
      apiKey: null,
      wsUrl: 'wss://dashscope.aliyuncs.com/api-ws/v1/realtime',
      model: 'qwen3-asr-flash-realtime',
      language: null,
    })
    expect(
      readSpeechConfig({ DASHSCOPE_API_KEY: ' k ', AGENTBOARD_ASR_WS_URL: 'wss://x/rt', AGENTBOARD_ASR_MODEL: 'm', AGENTBOARD_ASR_LANGUAGE: ' zh ' })
    ).toEqual({ apiKey: 'k', wsUrl: 'wss://x/rt', model: 'm', language: 'zh' })
    expect(readSpeechConfig({ AGENTBOARD_ASR_API_KEY: 'a', DASHSCOPE_API_KEY: 'b' }).apiKey).toBe('a')
  })
  test('upstreamUrl adds model and keeps an existing query', () => {
    expect(upstreamUrl({ wsUrl: 'wss://x/rt', model: 'm' })).toBe('wss://x/rt?model=m')
    const u = new URL(upstreamUrl({ wsUrl: 'wss://x/rt?a=1', model: 'm' }))
    expect(u.searchParams.get('a')).toBe('1')
    expect(u.searchParams.get('model')).toBe('m')
  })
})

describe('event builders (C2)', () => {
  test('session.update with and without language', () => {
    const base = {
      type: 'session.update',
      session: {
        modalities: ['text'],
        input_audio_format: 'pcm',
        sample_rate: 16000,
        input_audio_transcription: {},
        turn_detection: { type: 'server_vad', threshold: 0.0, silence_duration_ms: 400 },
      },
    }
    const none = buildSessionUpdate(null)
    expect(none).toMatchObject(base)
    expect(none.event_id).toBeTruthy()
    const zh = buildSessionUpdate('zh')
    expect(zh.session.input_audio_transcription).toEqual({ language: 'zh' })
  })
  test('append and finish', () => {
    const a = buildAudioAppend(new Uint8Array([1, 2, 3]))
    expect(a).toMatchObject({ type: 'input_audio_buffer.append', audio: Buffer.from([1, 2, 3]).toString('base64') })
    expect(a.event_id).toBeTruthy()
    const f = buildSessionFinish()
    expect(f).toMatchObject({ type: 'session.finish' })
    expect(f.event_id).toBeTruthy()
  })
})

const T = 'conversation.item.input_audio_transcription'
const j = (o: unknown) => JSON.stringify(o)
const text = (id: string, t: string, stash = '') => j({ type: `${T}.text`, item_id: id, text: t, stash })
const done = (id: string, transcript: string) => j({ type: `${T}.completed`, item_id: id, transcript })
const failedEv = (id: string) => j({ type: `${T}.failed`, item_id: id })

describe('parseUpstreamEvent (C3)', () => {
  test('maps every event kind', () => {
    expect(parseUpstreamEvent(j({ type: 'session.updated' }))).toEqual({ kind: 'ready' })
    expect(parseUpstreamEvent(text('i1', 'hel', 'lo'))).toEqual({ kind: 'text', itemId: 'i1', text: 'hello' })
    expect(parseUpstreamEvent(done('i1', 'Hello.'))).toEqual({ kind: 'completed', itemId: 'i1', transcript: 'Hello.' })
    expect(parseUpstreamEvent(failedEv('i1'))).toEqual({ kind: 'failed', itemId: 'i1' })
    expect(parseUpstreamEvent(j({ type: 'session.finished' }))).toEqual({ kind: 'finished' })
    expect(parseUpstreamEvent(j({ type: 'error', error: { message: 'bad key' } }))).toEqual({ kind: 'error', message: 'bad key' })
  })
  test('other and invalid input is null; error without message gets a fallback', () => {
    expect(parseUpstreamEvent(j({ type: 'input_audio_buffer.speech_started' }))).toBeNull()
    expect(parseUpstreamEvent('garbage')).toBeNull()
    const e = parseUpstreamEvent(j({ type: 'error' }))
    expect(e?.kind).toBe('error')
  })
})

describe('transcript sequencer (C4)', () => {
  test('previews of the oldest item are shown, unchanged previews not repeated, then final', () => {
    const s = createTranscriptSequencer()
    expect(s.text('a', 'he')).toEqual([{ type: 'partial', text: 'he' }])
    expect(s.text('a', 'he')).toEqual([])
    expect(s.text('a', 'hello')).toEqual([{ type: 'partial', text: 'hello' }])
    expect(s.completed('a', 'Hello.')).toEqual([{ type: 'final', text: 'Hello.' }])
  })

  test('overlapping items: newer one is hidden until the older finishes, then shown immediately', () => {
    const s = createTranscriptSequencer()
    s.text('a', 'one')
    expect(s.text('b', 'two')).toEqual([])
    expect(s.completed('a', 'One.')).toEqual([
      { type: 'final', text: 'One.' },
      { type: 'partial', text: 'two' },
    ])
    expect(s.completed('b', 'Two.')).toEqual([{ type: 'final', text: 'Two.' }])
  })

  test('a newer item completed before it was shown is finalised right after the older one', () => {
    const s = createTranscriptSequencer()
    s.text('a', 'one')
    s.text('b', 'tw')
    expect(s.completed('b', 'Two.')).toEqual([])
    expect(s.completed('a', 'One.')).toEqual([
      { type: 'final', text: 'One.' },
      { type: 'final', text: 'Two.' },
    ])
  })

  test('failed finalises with the latest preview (empty if none); finished items ignore later events', () => {
    const s = createTranscriptSequencer()
    s.text('a', 'partial words')
    expect(s.failed('a')).toEqual([{ type: 'final', text: 'partial words' }])
    expect(s.text('a', 'late')).toEqual([])
    expect(s.completed('a', 'dup')).toEqual([])
    expect(s.failed('a')).toEqual([])
    const e = createTranscriptSequencer()
    expect(e.failed('z')).toEqual([{ type: 'final', text: '' }])
  })
})

class FakeUpstream implements UpstreamSocket {
  readyState = 1
  sent: Array<string | ArrayBufferLike | ArrayBufferView> = []
  closed = false
  private handlers: Record<string, Array<(e: { data?: unknown }) => void>> = {}
  send(d: string | ArrayBufferLike | ArrayBufferView) { this.sent.push(d) }
  close() { this.closed = true }
  addEventListener(type: string, fn: (e: { data?: unknown }) => void) { (this.handlers[type] ??= []).push(fn) }
  fire(type: string, data?: unknown) { this.handlers[type]?.forEach((f) => f({ data })) }
  types() {
    return this.sent.map((s) => String(JSON.parse(s as string).type))
  }
  audio() {
    return this.sent
      .map((s) => JSON.parse(s as string))
      .filter((m) => m.type === 'input_audio_buffer.append')
      .map((m) => Array.from(Buffer.from(m.audio, 'base64'))[0] as number)
  }
}

function setup(env: Record<string, string | undefined> = { AGENTBOARD_ASR_API_KEY: 'k' }) {
  const upstream = new FakeUpstream()
  const connects: Array<{ url: string; headers: Record<string, string> }> = []
  const stream = createSpeechStream({
    env,
    connect: (url, headers) => {
      connects.push({ url, headers })
      return upstream
    },
  })
  const out: Array<Record<string, unknown>> = []
  let closeCode: number | undefined
  let closedCalled = false
  const ws = {
    data: stream.socketData(null),
    send: (s: string) => { out.push(JSON.parse(s)) },
    close: (code?: number) => { closedCalled = true; closeCode = code },
  }
  return { stream, upstream, connects, ws, out, closed: () => (closedCalled ? { code: closeCode } : null) }
}
const chunk = (n: number) => new Uint8Array([n])
const ready = j({ type: 'session.updated' })
const stop = j({ type: 'stop' })

describe('relay (C5)', () => {
  test('connects with auth headers, sends session.update on open, queues then flushes audio in order, tells client ready once', () => {
    const s = setup()
    s.stream.open(s.ws)
    expect(s.connects[0]!.url).toBe('wss://dashscope.aliyuncs.com/api-ws/v1/realtime?model=qwen3-asr-flash-realtime')
    expect(s.connects[0]!.headers).toEqual({ Authorization: 'Bearer k', 'OpenAI-Beta': 'realtime=v1' })
    s.upstream.fire('open')
    expect(s.upstream.types()).toEqual(['session.update'])
    s.stream.message(s.ws, chunk(1))
    s.stream.message(s.ws, chunk(2))
    expect(s.upstream.types()).toEqual(['session.update'])
    s.upstream.fire('message', ready)
    expect(s.upstream.audio()).toEqual([1, 2])
    expect(s.out.filter((m) => m.type === 'ready')).toHaveLength(1)
    s.stream.message(s.ws, chunk(3))
    expect(s.upstream.audio()).toEqual([1, 2, 3])
  })

  test('queue keeps 60 chunks, dropping the oldest', () => {
    const s = setup()
    s.stream.open(s.ws)
    s.upstream.fire('open')
    for (let i = 1; i <= 62; i++) s.stream.message(s.ws, chunk(i))
    s.upstream.fire('message', ready)
    const a = s.upstream.audio()
    expect(a).toHaveLength(60)
    expect(a[0]).toBe(3)
    expect(a.at(-1)).toBe(62)
  })

  test('stop after ready finishes immediately; stop before ready finishes right after session.updated', () => {
    const a = setup()
    a.stream.open(a.ws)
    a.upstream.fire('open')
    a.upstream.fire('message', ready)
    a.stream.message(a.ws, stop)
    expect(a.upstream.types()).toEqual(['session.update', 'session.finish'])

    const b = setup()
    b.stream.open(b.ws)
    b.upstream.fire('open')
    b.stream.message(b.ws, chunk(1))
    b.stream.message(b.ws, stop)
    expect(b.upstream.types()).toEqual(['session.update'])
    b.upstream.fire('message', ready)
    expect(b.upstream.types()).toEqual(['session.update', 'input_audio_buffer.append', 'session.finish'])
  })

  test('sequencer output is forwarded and session.finished sends done then closes 1000', () => {
    const s = setup()
    s.stream.open(s.ws)
    s.upstream.fire('open')
    s.upstream.fire('message', ready)
    s.upstream.fire('message', text('a', 'hi'))
    s.upstream.fire('message', done('a', 'Hi.'))
    s.upstream.fire('message', j({ type: 'session.finished' }))
    expect(s.out).toEqual([{ type: 'ready' }, { type: 'partial', text: 'hi' }, { type: 'final', text: 'Hi.' }, { type: 'done' }])
    expect(s.closed()?.code).toBe(1000)
  })

  test('upstream error event or early close gives error then close 1011', () => {
    const a = setup()
    a.stream.open(a.ws)
    a.upstream.fire('open')
    a.upstream.fire('message', j({ type: 'error', error: { message: 'boom' } }))
    expect(a.out.at(-1)).toMatchObject({ type: 'error', message: 'boom' })
    expect(a.closed()?.code).toBe(1011)

    const b = setup()
    b.stream.open(b.ws)
    b.upstream.fire('open')
    b.upstream.fire('close')
    expect(b.out.at(-1)?.type).toBe('error')
    expect(b.closed()?.code).toBe(1011)
  })

  test('no key: error and close without connecting; client close closes upstream', () => {
    const a = setup({})
    a.stream.open(a.ws)
    expect(a.out[0]?.type).toBe('error')
    expect(a.closed()).not.toBeNull()
    expect(a.connects).toHaveLength(0)

    const b = setup()
    b.stream.open(b.ws)
    b.stream.close(b.ws)
    expect(b.upstream.closed).toBe(true)
  })
})
