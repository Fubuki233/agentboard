/**
 * urlDetection.ts - Finds web addresses in a terminal line that has already had
 * TUI-broken rows joined back together, so a URL split across rows is one link.
 * Full-width punctuation ends a URL (agents write Chinese right after it), and
 * a URL cut short with `…` is skipped: the rest of the address is not on
 * screen, so opening it would land on the wrong page.
 */
export interface DetectedUrl {
  text: string
  start: number
  end: number
}

const STOPS = `\\s"'<>。，、；：！？（）【】「」『』《》“”‘’…`
const URL_PATTERN = new RegExp(
  `https?:\\/\\/[^${STOPS}]+|\\b(?:localhost|\\d{1,3}(?:\\.\\d{1,3}){3}):\\d{1,5}(?:\\/[^${STOPS}]*)?`,
  'g'
)
const TRAILING_PUNCTUATION = /[.,;:!?]+$/
const CLOSING_PAIRS: Array<[string, string]> = [['(', ')'], ['[', ']'], ['{', '}']]
const ELLIPSIS = '…'

const count = (value: string, character: string) => value.split(character).length - 1

function trimTrailing(value: string): string {
  let result = value.replace(TRAILING_PUNCTUATION, '')
  let changed = true
  while (changed) {
    changed = false
    for (const [opening, closing] of CLOSING_PAIRS) {
      if (result.endsWith(closing) && count(result, closing) > count(result, opening)) {
        result = result.slice(0, -1).replace(TRAILING_PUNCTUATION, '')
        changed = true
      }
    }
  }
  return result
}

export function detectUrls(line: string): DetectedUrl[] {
  const urls: DetectedUrl[] = []
  URL_PATTERN.lastIndex = 0
  for (const match of line.matchAll(URL_PATTERN)) {
    if (line.charAt(match.index + match[0].length) === ELLIPSIS) continue
    const text = trimTrailing(match[0])
    if (!text) continue
    urls.push({ text, start: match.index, end: match.index + text.length })
  }
  return urls
}
