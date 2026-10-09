// Resolves a path the user typed into the file manager/preview header. Relative
// input is tried against the folder being browsed first, then handed to the
// server as-is so it can fall back to the session root and project-tree search.
import { parseFileReference } from './filePathDetection'

export interface ResolvedTypedReference<T> {
  resolved: T
  line?: number
  column?: number
}

export async function resolveTypedFileReference<T>(
  value: string,
  currentPath: string,
  resolve: (requestedPath: string) => Promise<T>
): Promise<ResolvedTypedReference<T> | null> {
  const reference = parseFileReference(value)
  if (!reference.path) return null
  const location = { line: reference.line, column: reference.column }
  if (/^(?:\/|~(?:\/|$))/.test(reference.path)) {
    return { resolved: await resolve(reference.path), ...location }
  }
  try {
    return { resolved: await resolve(`${currentPath.replace(/\/+$/, '')}/${reference.path}`), ...location }
  } catch {
    return { resolved: await resolve(reference.path), ...location }
  }
}
