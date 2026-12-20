/**
 * useVoiceInput.ts - Live dictation: stream the microphone to the server and type the transcript as it grows.
 *
 * toggle() starts listening and stops it again. While listening, every revision of the current sentence is
 * passed to onInput as keystrokes (see createDictationTyper), so the text appears in the agent's input box
 * while the user is still speaking. Nothing is ever submitted. Failures surface as `error`.
 * cancel() stops at once and drops whatever has not arrived yet (used when the user sends the message).
 */
import { useCallback, useEffect, useRef, useState } from 'react'
import { fetchSpeechStatus, speechSocketUrl, type SpeechServerEvent } from '../lib/speechApi'
import { createDictationTyper, encodePcm16 } from '../lib/dictation'
import { useAppTranslation } from '../i18n/useAppTranslation'

export type VoiceInputState = 'idle' | 'connecting' | 'recording' | 'finishing'

const ERROR_VISIBLE_MS = 8000
/** After stop, wait this long for the last sentence before giving up on the socket. */
const FINISH_TIMEOUT_MS = 8000
const FRAME_SIZE = 4096

let speechStatus: Promise<boolean> | null = null

/** Whether the server has a speech service configured; asked once per page load. */
export function useSpeechEnabled(): boolean {
  const [enabled, setEnabled] = useState(false)
  useEffect(() => {
    let active = true
    speechStatus ??= fetchSpeechStatus()
    void speechStatus.then((value) => {
      if (active) setEnabled(value)
    })
    return () => {
      active = false
    }
  }, [])
  return enabled
}

/** Test hook: forget the cached status so the next mount asks the server again. */
export function resetSpeechStatusCache() {
  speechStatus = null
}

interface Capture {
  context: AudioContext
  stream: MediaStream | null
  nodes: AudioNode[]
}

export function useVoiceInput({ onInput }: { onInput: (data: string) => void }) {
  const { t } = useAppTranslation()
  const [state, setState] = useState<VoiceInputState>('idle')
  const [error, setError] = useState<string | null>(null)
  const onInputRef = useRef(onInput)
  onInputRef.current = onInput
  const stateRef = useRef<VoiceInputState>('idle')
  const socketRef = useRef<WebSocket | null>(null)
  const captureRef = useRef<Capture | null>(null)
  const finishTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null)
  const errorTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null)
  const mountedRef = useRef(true)

  const update = useCallback((next: VoiceInputState) => {
    stateRef.current = next
    if (mountedRef.current) setState(next)
  }, [])

  const showError = useCallback((message: string | null) => {
    if (errorTimerRef.current) clearTimeout(errorTimerRef.current)
    errorTimerRef.current = null
    if (!mountedRef.current) return
    setError(message)
    if (message) errorTimerRef.current = setTimeout(() => setError(null), ERROR_VISIBLE_MS)
  }, [])

  const releaseMic = useCallback(() => {
    const capture = captureRef.current
    captureRef.current = null
    if (!capture) return
    capture.nodes.forEach((node) => node.disconnect())
    capture.stream?.getTracks().forEach((track) => track.stop())
    void capture.context.close().catch(() => {})
  }, [])

  /** Tear everything down and return to idle. */
  const finish = useCallback(
    (message: string | null = null) => {
      if (finishTimerRef.current) clearTimeout(finishTimerRef.current)
      finishTimerRef.current = null
      releaseMic()
      const socket = socketRef.current
      socketRef.current = null
      if (socket && socket.readyState <= WebSocket.OPEN) socket.close()
      if (message) showError(message)
      update('idle')
    },
    [releaseMic, showError, update]
  )

  const start = async () => {
    const AudioContextClass = window.AudioContext ?? (window as { webkitAudioContext?: typeof AudioContext }).webkitAudioContext
    if (!navigator.mediaDevices?.getUserMedia || !AudioContextClass) {
      showError(t('voice.unsupported'))
      return
    }
    showError(null)
    update('connecting')
    // Created inside the click so iOS lets it run.
    const capture: Capture = { context: new AudioContextClass(), stream: null, nodes: [] }
    captureRef.current = capture

    const typer = createDictationTyper((data) => onInputRef.current(data))
    const socket = new WebSocket(speechSocketUrl())
    socket.binaryType = 'arraybuffer'
    socketRef.current = socket
    socket.onmessage = (message) => {
      if (socketRef.current !== socket) return
      let event: SpeechServerEvent
      try {
        event = JSON.parse(String(message.data)) as SpeechServerEvent
      } catch {
        return
      }
      if (event.type === 'partial') typer.partial(event.text)
      else if (event.type === 'final') typer.final(event.text)
      else if (event.type === 'done') finish()
      else if (event.type === 'error') finish(t('voice.failedWithReason', { reason: event.message }))
    }
    socket.onclose = () => {
      if (socketRef.current !== socket) return
      finish(stateRef.current === 'finishing' ? null : t('voice.failedWithReason', { reason: t('voice.disconnected') }))
    }

    try {
      capture.stream = await navigator.mediaDevices.getUserMedia({
        audio: { channelCount: 1, echoCancellation: true, noiseSuppression: true },
      })
    } catch {
      if (captureRef.current === capture) finish(t('voice.micDenied'))
      return
    }
    if (captureRef.current !== capture) {
      capture.stream.getTracks().forEach((track) => track.stop())
      return
    }

    const source = capture.context.createMediaStreamSource(capture.stream)
    // ScriptProcessor is deprecated but works in every browser without a separate worklet file.
    const processor = capture.context.createScriptProcessor(FRAME_SIZE, 1, 1)
    processor.onaudioprocess = (event) => {
      if (socket.readyState !== WebSocket.OPEN || stateRef.current !== 'recording') return
      socket.send(encodePcm16(event.inputBuffer.getChannelData(0), capture.context.sampleRate))
    }
    source.connect(processor)
    processor.connect(capture.context.destination)
    capture.nodes = [source, processor]
    void capture.context.resume().catch(() => {})
    update('recording')
  }

  const stop = () => {
    const socket = socketRef.current
    releaseMic()
    if (!socket || socket.readyState !== WebSocket.OPEN) {
      finish()
      return
    }
    update('finishing')
    socket.send(JSON.stringify({ type: 'stop' }))
    finishTimerRef.current = setTimeout(() => finish(), FINISH_TIMEOUT_MS)
  }

  const toggle = () => {
    if (stateRef.current === 'idle') void start()
    else if (stateRef.current === 'connecting' || stateRef.current === 'recording') stop()
  }

  useEffect(() => {
    mountedRef.current = true
    return () => {
      mountedRef.current = false
      if (errorTimerRef.current) clearTimeout(errorTimerRef.current)
      if (finishTimerRef.current) clearTimeout(finishTimerRef.current)
      releaseMic()
      const socket = socketRef.current
      socketRef.current = null
      socket?.close()
    }
  }, [releaseMic])

  /** Stop now and ignore anything still in flight, so late text cannot land in the next message. */
  const cancel = () => {
    if (stateRef.current !== 'idle') finish()
  }

  return { state, error, toggle, cancel }
}
