/**
 * keyboardTrace.ts - Diagnostics for a phone's keyboard closing in the middle of typing.
 * When the visible area grows back shortly after text was typed into a chat, it logs what
 * the page saw: whether the input still has focus, and what took it. Never logs the text.
 */
import { clientLog } from '../utils/clientLog'

const COMPOSER = '[data-testid="chat-composer-input"]'
const TYPED_WITHIN_MS = 5000
const KEYBOARD_MIN_HEIGHT = 120
const STACK_FRAMES = 10

const nameOf = (target: EventTarget | null): string | null =>
  target instanceof Element
    ? target.closest('[data-testid]')?.getAttribute('data-testid') ?? target.tagName.toLowerCase()
    : null

export function installKeyboardTrace(): () => void {
  const viewport = typeof window === 'undefined' ? null : window.visualViewport
  if (!viewport || typeof document === 'undefined') return () => {}

  let typed: { at: number; input: Element } | null = null
  let pointer: { at: number; on: string | null } | null = null
  let lost: { at: number; to: string | null; stack: string } | null = null
  let height = viewport.height
  let width = viewport.width

  const onInput = (event: Event) => {
    if (event.target instanceof Element && event.target.matches(COMPOSER)) {
      typed = { at: performance.now(), input: event.target }
    }
  }
  const onPointer = (event: Event) => {
    pointer = { at: performance.now(), on: nameOf(event.target) }
  }
  const onFocusOut = (event: FocusEvent) => {
    if (!(event.target instanceof Element) || !event.target.matches(COMPOSER)) return
    const stack = (new Error().stack ?? '').split('\n').slice(2, 2 + STACK_FRAMES)
    lost = { at: performance.now(), to: nameOf(event.relatedTarget), stack: stack.map((line) => line.trim()).join(' | ') }
  }
  const onResize = () => {
    const grown = viewport.height - height
    const rotated = viewport.width !== width
    height = viewport.height
    width = viewport.width
    const now = performance.now()
    if (rotated || grown < KEYBOARD_MIN_HEIGHT || !typed || now - typed.at > TYPED_WITHIN_MS) return
    clientLog('keyboard_closed_while_typing', {
      msSinceTyped: Math.round(now - typed.at),
      stillFocused: document.activeElement === typed.input,
      inputRemoved: !typed.input.isConnected,
      msSincePointer: pointer && Math.round(now - pointer.at),
      pointerOn: pointer?.on ?? null,
      focusLost: lost && lost.at >= typed.at
        ? { msAgo: Math.round(now - lost.at), to: lost.to, stack: lost.stack }
        : null,
      visibility: document.visibilityState,
    }, 'warn')
    typed = null
  }

  document.addEventListener('input', onInput, true)
  document.addEventListener('pointerdown', onPointer, true)
  document.addEventListener('focusout', onFocusOut, true)
  viewport.addEventListener('resize', onResize)
  return () => {
    document.removeEventListener('input', onInput, true)
    document.removeEventListener('pointerdown', onPointer, true)
    document.removeEventListener('focusout', onFocusOut, true)
    viewport.removeEventListener('resize', onResize)
  }
}
