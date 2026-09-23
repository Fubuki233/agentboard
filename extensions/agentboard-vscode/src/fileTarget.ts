import path from 'node:path'

export interface FileTarget {
  path: string
  line?: number
  column?: number
}

const COLON_LOCATION = /:(\d+)(?::(\d+))?$/
const PAREN_LOCATION = /\((\d+)(?:,(\d+))?\)$/

export function parseFileTarget(value: string, projectPath?: string): FileTarget {
  const trimmed = value.trim()
  const location = trimmed.match(COLON_LOCATION) ?? trimmed.match(PAREN_LOCATION)
  const rawPath = location?.index === undefined ? trimmed : trimmed.slice(0, location.index)
  const resolvedPath = path.isAbsolute(rawPath)
    ? path.normalize(rawPath)
    : path.resolve(projectPath || process.cwd(), rawPath)
  const line = location?.[1] ? Number(location[1]) : undefined
  const column = location?.[2] ? Number(location[2]) : undefined
  return {
    path: resolvedPath,
    ...(line && line > 0 ? { line } : {}),
    ...(column && column > 0 ? { column } : {}),
  }
}
