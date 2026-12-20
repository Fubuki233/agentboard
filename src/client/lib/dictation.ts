/**
 * dictation.ts - Pure helpers for live voice input: microphone samples to 16 kHz PCM16, and turning a
 * growing transcript into keystrokes that keep the agent's input box in step with what was said.
 */

export const DICTATION_SAMPLE_RATE = 16000
const BACKSPACE = '\x7f'

/** Average-downsample mono float samples to 16 kHz and encode as little-endian 16-bit PCM. */
export function encodePcm16(samples: Float32Array, inputRate: number, outputRate = DICTATION_SAMPLE_RATE): ArrayBuffer {
  const ratio = inputRate / outputRate
  const length = ratio <= 1 ? samples.length : Math.floor(samples.length / ratio)
  const view = new DataView(new ArrayBuffer(length * 2))
  for (let i = 0; i < length; i++) {
    let value: number
    if (ratio <= 1) {
      value = samples[i] ?? 0
    } else {
      const start = Math.floor(i * ratio)
      const end = Math.min(samples.length, Math.floor((i + 1) * ratio))
      let sum = 0
      for (let j = start; j < end; j++) sum += samples[j] ?? 0
      value = end > start ? sum / (end - start) : 0
    }
    const clamped = Math.max(-1, Math.min(1, value))
    view.setInt16(i * 2, clamped < 0 ? clamped * 0x8000 : clamped * 0x7fff, true)
  }
  return view.buffer
}

/** Whether user keystrokes submit the input (Enter), which ends dictation. */
export function isSubmitKey(data: string): boolean {
  return data.includes('\r')
}

const chars = (text: string) => Array.from(text)
const ASCII_WORD_END = /[A-Za-z0-9.,!?;:)'"]$/
const ASCII_WORD_START = /^[A-Za-z0-9(]/

/**
 * Types a live transcript into a terminal input. Each sentence is revised as recognition improves;
 * only the part that changed is erased (one backspace per character) and retyped, and a finished
 * sentence is never touched again.
 */
export function createDictationTyper(send: (data: string) => void) {
  let typed = '' // what this typer has typed for the sentence in progress
  let previous = '' // the last finished sentence, to decide on a separating space

  const show = (text: string) => {
    // English after English needs a space between sentences; Chinese does not.
    const target = ASCII_WORD_END.test(previous) && ASCII_WORD_START.test(text) ? ` ${text}` : text
    const from = chars(typed)
    const to = chars(target)
    let same = 0
    while (same < from.length && same < to.length && from[same] === to[same]) same++
    const output = BACKSPACE.repeat(from.length - same) + to.slice(same).join('')
    if (output) send(output)
    typed = target
  }

  return {
    partial(text: string) {
      show(text)
    },
    final(text: string) {
      show(text)
      if (text) previous = text
      typed = ''
    },
    /** Characters typed for the unfinished sentence (exposed for tests). */
    get pending() {
      return typed
    },
  }
}
