/**
 * chatFirstPaint.ts - How many messages of a chat to mount at a time: enough to fill
 * the screen, starting from the newest when the chat is opened (see useMessageWindow).
 */
import type { ChatMessage } from '@shared/acp'

const MIN_MESSAGES = 3
const MAX_MESSAGES = 12
const ENOUGH_WEIGHT = 6000
/** A tool call or other part draws about as much as this many characters of text. */
const PART_WEIGHT = 300

/** Index of the first message to mount in a chat's first paint; 0 mounts them all. */
export function firstPaintStart(messages: ChatMessage[]): number {
  let start = messages.length
  let weight = 0
  while (start > 0) {
    start -= 1
    const message = messages[start]!
    weight += message.content.length + PART_WEIGHT * message.parts.length
    const taken = messages.length - start
    if (taken >= MAX_MESSAGES || (taken >= MIN_MESSAGES && weight >= ENOUGH_WEIGHT)) break
  }
  return start
}

/** Index after about a screenful of messages, counted downwards from `start`. */
export function screenfulEnd(messages: ChatMessage[], start: number): number {
  let end = start
  let weight = 0
  while (end < messages.length && (end - start < MIN_MESSAGES || weight < ENOUGH_WEIGHT)) {
    const message = messages[end]!
    weight += PART_WEIGHT * (1 + message.parts.length) + message.content.length
    end += 1
  }
  return end
}
