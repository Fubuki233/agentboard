/**
 * explorerPaths.ts - Pure path and list helpers for the docked explorer.
 * Paths are absolute POSIX paths as the file API returns them.
 */

export function joinPath(parent: string, name: string): string {
  return parent.endsWith('/') ? `${parent}${name}` : `${parent}/${name}`
}

export function parentPath(path: string): string {
  const index = path.replace(/\/+$/, '').lastIndexOf('/')
  return index <= 0 ? '/' : path.slice(0, index)
}

export function baseName(path: string): string {
  const trimmed = path.replace(/\/+$/, '')
  return trimmed.slice(trimmed.lastIndexOf('/') + 1) || trimmed || '/'
}

export function isSameOrInside(path: string, ancestor: string): boolean {
  if (path === ancestor) return true
  const prefix = ancestor.endsWith('/') ? ancestor : `${ancestor}/`
  return path.startsWith(prefix)
}

/** Path relative to the project root; "." for the root, the absolute path when outside it. */
export function relativePath(path: string, root: string): string {
  if (path === root) return '.'
  if (!isSameOrInside(path, root)) return path
  return path.slice(root.endsWith('/') ? root.length : root.length + 1)
}

/** Moves `path` along with a renamed or moved `from`; null when it is unrelated. */
export function rebasePath(path: string, from: string, to: string): string | null {
  if (!isSameOrInside(path, from)) return null
  return to + path.slice(from.length)
}

/** Drops paths already covered by a selected ancestor, keeping the original order. */
export function topLevelPaths(paths: readonly string[]): string[] {
  const unique = [...new Set(paths)]
  return unique.filter((path) => !unique.some((other) => other !== path && isSameOrInside(path, other)))
}

/** Items that can move into `target`: not already there and not the target or one of its ancestors. */
export function movablePaths(paths: readonly string[], target: string): string[] {
  return topLevelPaths(paths).filter((path) => parentPath(path) !== target && !isSameOrInside(target, path))
}

/** Items that can be copied into `target`; a folder cannot be copied into itself. */
export function copyablePaths(paths: readonly string[], target: string): string[] {
  return topLevelPaths(paths).filter((path) => !isSameOrInside(target, path))
}

export type NameProblem = 'empty' | 'invalid' | 'exists'

/** Checks a new name against the folder it will live in. `current` is the name being renamed. */
export function validateEntryName(name: string, siblings: readonly string[], current?: string): NameProblem | null {
  const trimmed = name.trim()
  if (!trimmed) return 'empty'
  if (trimmed === '.' || trimmed === '..' || trimmed.includes('/') || trimmed.includes('\0')) return 'invalid'
  if (trimmed !== current && siblings.includes(trimmed)) return 'exists'
  return null
}

/** Selection length for the rename input: the name without its last extension, as in VS Code. */
export function renameSelectionEnd(name: string, kind: 'file' | 'directory'): number {
  if (kind === 'directory') return name.length
  const dot = name.lastIndexOf('.')
  return dot > 0 ? dot : name.length
}

/** Rows to render for a fixed row height, padded by `overscan` rows on each side. */
export function visibleRange(
  scrollTop: number,
  viewportHeight: number,
  rowHeight: number,
  count: number,
  overscan = 8
): { start: number; end: number } {
  const first = Math.floor(Math.max(0, scrollTop) / rowHeight)
  const visible = Math.ceil(Math.max(0, viewportHeight) / rowHeight) + 1
  return {
    start: Math.max(0, first - overscan),
    end: Math.min(count, first + visible + overscan),
  }
}

/** scrollTop that brings row `index` fully into view, or null when it already is. */
export function scrollTopFor(index: number, rowHeight: number, scrollTop: number, viewportHeight: number): number | null {
  const top = index * rowHeight
  const bottom = top + rowHeight
  if (top < scrollTop) return top
  if (bottom > scrollTop + viewportHeight) return Math.max(0, bottom - viewportHeight)
  return null
}
