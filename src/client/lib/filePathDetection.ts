export interface DetectedFilePath {
  display: string
  path: string
  line?: number
  column?: number
  start: number
  end: number
}

const FILE_PATH_CANDIDATE = /(?:~\/|\.{1,2}\/|\/|(?:[A-Za-z0-9_.-]+\/)+)[^\s"'`<>|]+|[A-Za-z0-9_@+-][A-Za-z0-9_.@+-]*\.[A-Za-z][A-Za-z0-9]{0,9}(?::\d+(?::\d+)?|\(\d+(?:,\d+)?\))?/g
const COLON_LOCATION = /:(\d+)(?::(\d+))?$/
const PAREN_LOCATION = /\((\d+)(?:,(\d+))?\)$/
const TRAILING_PUNCTUATION = /[.,;!?]+$/
const CLOSING_PAIRS: Array<[string, string]> = [
  ['(', ')'],
  ['[', ']'],
  ['{', '}'],
]

function count(value: string, character: string): number {
  return value.split(character).length - 1
}

function stripTrailingSyntax(value: string): string {
  let result = value.replace(TRAILING_PUNCTUATION, '')
  let changed = true
  while (changed) {
    changed = false
    for (const [opening, closing] of CLOSING_PAIRS) {
      if (result.endsWith(closing) && count(result, closing) > count(result, opening)) {
        result = result.slice(0, -1)
        changed = true
      }
    }
  }
  return result.replace(TRAILING_PUNCTUATION, '')
}

function parseLocation(value: string): { path: string; line?: number; column?: number } {
  const cleaned = stripTrailingSyntax(value.trim())
  const location = cleaned.match(COLON_LOCATION) ?? cleaned.match(PAREN_LOCATION)
  if (!location) return { path: cleaned }

  const line = Number(location[1])
  const column = location[2] ? Number(location[2]) : undefined
  return {
    path: cleaned.slice(0, location.index),
    ...(line > 0 ? { line } : {}),
    ...(column && column > 0 ? { column } : {}),
  }
}

export function normalizeDetectedFilePath(value: string): string {
  return parseLocation(value).path
}

function isWebUrlPath(line: string, start: number): boolean {
  const tokenStart = Math.max(
    line.lastIndexOf(' ', start - 1),
    line.lastIndexOf('\t', start - 1)
  ) + 1
  const prefix = line.slice(tokenStart, start).toLowerCase()
  return prefix.endsWith('http:') || prefix.endsWith('https:') || prefix.includes('://')
}

function looksLikeFile(path: string): boolean {
  const name = path.split('/').at(-1) ?? ''
  return name.includes('.') || /^(dockerfile|gemfile|license|makefile|procfile|readme)$/i.test(name)
}

export function detectFilePaths(line: string): DetectedFilePath[] {
  const matches: DetectedFilePath[] = []
  FILE_PATH_CANDIDATE.lastIndex = 0
  for (const match of line.matchAll(FILE_PATH_CANDIDATE)) {
    const start = match.index
    if (isWebUrlPath(line, start)) continue
    const display = stripTrailingSyntax(match[0])
    const reference = parseLocation(display)
    if (!reference.path || !looksLikeFile(reference.path)) continue
    matches.push({
      display,
      ...reference,
      start,
      end: start + display.length,
    })
  }
  return matches
}
