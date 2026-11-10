// Detects clickable file/directory references in terminal text, including
// source locations (`:12:5`, `(12,5)`, `:12-20`, `#L12`), CJK prose around them
// and middles or endings that TUIs elide (`…/hooks/x.ts`, `src/…/x.ts`,
// `reports/truth-au…`); the server resolves an elided reference by searching.
export interface DetectedFilePath {
  display: string
  path: string
  line?: number
  column?: number
  start: number
  end: number
}

// Full-width punctuation never belongs to a path; agents writing Chinese glue it
// directly after file names (`修改了 src/a.ts。`).
const FULL_WIDTH_STOPS = '。，、；：！？（）【】「」『』《》“”‘’…'
const PATH_CHAR = `[^\\s"'\`<>|*${FULL_WIDTH_STOPS}]`
/** Stands in for an elided `…/` segment so it stays inside a match; same length as `…`. */
const ELIDED_MARK = '\uE000'
const ELIDED_SEGMENT = /…(?=\/)/g
const restoreElided = (value: string) => value.replaceAll(ELIDED_MARK, '…')
const LOCATION_SUFFIX = String.raw`(?::\d+(?::\d+|-\d+)?|\(\d+(?:,\d+)?\)|#L\d+(?:C\d+)?(?:-L?\d+(?:C\d+)?)?)?`
const FILE_PATH_CANDIDATE = new RegExp(
  String.raw`(?:~\/|\.{1,2}\/|\/|${ELIDED_MARK}\/|(?:[A-Za-z0-9_.@+-]+\/)+)${PATH_CHAR}*` +
  String.raw`|[A-Za-z0-9_@+-][A-Za-z0-9_.@+-]*\.[A-Za-z][A-Za-z0-9]{0,9}${LOCATION_SUFFIX}`,
  'g'
)
const LOCATIONS: Array<{ pattern: RegExp; line: number; column?: number }> = [
  { pattern: /:(\d+)(?::(\d+))?$/, line: 1, column: 2 },
  { pattern: /:(\d+)-\d+$/, line: 1 },
  { pattern: /\((\d+)(?:,(\d+))?\)$/, line: 1, column: 2 },
  { pattern: /#L(\d+)(?:C(\d+))?(?:-L?\d+(?:C\d+)?)?$/, line: 1, column: 2 },
]
// Extension (plus optional location) immediately followed by CJK prose:
// `src/a.ts完成` ends the reference after `.ts`.
const EXTENSION_BEFORE_CJK = new RegExp(
  String.raw`\.[A-Za-z][A-Za-z0-9]{0,9}${LOCATION_SUFFIX}(?=[぀-ヿ㐀-鿿가-힯])`
)
const TRAILING_PUNCTUATION = /[.,;:!?]+$/
const KNOWN_EXTENSIONLESS = /^(dockerfile|gemfile|license|makefile|procfile|readme)$/i
const CLOSING_PAIRS: Array<[string, string]> = [
  ['(', ')'],
  ['[', ']'],
  ['{', '}'],
]

function count(value: string, character: string): number {
  return value.split(character).length - 1
}

function trimCjkAfterExtension(value: string): string {
  const nameStart = value.lastIndexOf('/') + 1
  const match = value.slice(nameStart).match(EXTENSION_BEFORE_CJK)
  if (!match || match.index === undefined) return value
  return value.slice(0, nameStart + match.index + match[0].length)
}

function stripTrailingSyntax(value: string): string {
  let result = trimCjkAfterExtension(value).replace(TRAILING_PUNCTUATION, '')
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

function parseLocation(value: string): { path: string; line?: number; column?: number } {
  const cleaned = stripTrailingSyntax(value.trim())
  for (const location of LOCATIONS) {
    const match = cleaned.match(location.pattern)
    if (!match || match.index === undefined) continue
    const line = Number(match[location.line])
    const column = location.column && match[location.column] ? Number(match[location.column]) : undefined
    return {
      path: cleaned.slice(0, match.index),
      ...(line > 0 ? { line } : {}),
      ...(column && column > 0 ? { column } : {}),
    }
  }
  return { path: cleaned }
}

export function normalizeDetectedFilePath(value: string): string {
  return parseLocation(value).path
}

/** Parse a user-typed reference such as `src/App.tsx:12:4` into path + location. */
export function parseFileReference(value: string): { path: string; line?: number; column?: number } {
  return parseLocation(value)
}

function isWebUrlPath(line: string, start: number): boolean {
  const tokenStart = Math.max(
    line.lastIndexOf(' ', start - 1),
    line.lastIndexOf('\t', start - 1)
  ) + 1
  const prefix = line.slice(tokenStart, start).toLowerCase()
  return prefix.endsWith('http:') || prefix.endsWith('https:') || prefix.includes('://')
}

/**
 * Files are recognized by extension or well-known name. Extensionless paths and
 * directories need enough structure to rule out prose like `and/or` or slash
 * commands like `/model`: an explicit `./`, `../`, `~/` prefix, two absolute
 * segments, three relative segments, or a trailing slash.
 */
function isPathReference(path: string): boolean {
  const segments = path.split('/').filter(Boolean)
  if (segments.length === 0) return false
  if (segments.every((segment) => /^[\d.:-]+$/.test(segment))) return false
  const name = segments.at(-1) ?? ''
  if (!path.endsWith('/') && (/[^.]\.[^.]/.test(name) || KNOWN_EXTENSIONLESS.test(name))) return true
  if (/^(?:~|\.{1,2})\/./.test(path)) return true
  if (path.startsWith('/')) return segments.length >= 2
  return segments.length >= 3 || (path.endsWith('/') && path.length >= 3)
}

export function detectFilePaths(line: string): DetectedFilePath[] {
  const matches: DetectedFilePath[] = []
  const masked = line.replace(ELIDED_SEGMENT, ELIDED_MARK)
  FILE_PATH_CANDIDATE.lastIndex = 0
  for (const match of masked.matchAll(FILE_PATH_CANDIDATE)) {
    const start = match.index
    if (isWebUrlPath(masked, start)) continue
    const raw = restoreElided(match[0])
    let display = restoreElided(stripTrailingSyntax(match[0]))
    // A name cut short at the end keeps its ellipsis so the server can complete it.
    // After a line number the name is whole; only the location may be cut, so drop the ….
    const cutShort = line.charAt(start + raw.length) === '…'
    if (cutShort && display === raw && !display.endsWith('/') && display.includes('/') && !parseLocation(display).line) {
      display += '…'
    }
    const reference = parseLocation(display)
    if (!reference.path || !isPathReference(reference.path)) continue
    matches.push({
      display,
      ...reference,
      start,
      end: start + display.length,
    })
  }
  return matches
}
