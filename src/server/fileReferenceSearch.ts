// Finds a relative file reference that does not exist at the session root by
// searching the project tree for an entry ending with that path. Agents print
// paths relative to a subdirectory (`src/x.ts` inside `packages/web`) or bare
// file names, which a root-relative lookup alone cannot open.
import path from 'node:path'
import fs from 'node:fs/promises'

export const REFERENCE_SEARCH_SKIP_DIRS = [
  '.git', 'node_modules', 'dist', 'build', '.next', 'target', '.venv', 'venv', '__pycache__',
]
export const REFERENCE_SEARCH_MAX_DEPTH = 12
export const REFERENCE_SEARCH_MAX_ENTRIES = 20_000

/** Normalized root-relative suffix to search for, or null when not searchable. */
export function referenceSearchSuffix(requested: string): { suffix: string; directoryOnly: boolean } | null {
  if (requested.startsWith('/') || requested.startsWith('~')) return null
  const segments = requested.split(/[\\/]/).filter((segment) => segment && segment !== '.')
  if (segments.length === 0 || segments.includes('..')) return null
  return { suffix: segments.join('/'), directoryOnly: /[\\/]$/.test(requested) }
}

/** Shortest root-relative match first; ties resolve alphabetically. */
function compareMatches(left: string, right: string): number {
  return left.length - right.length || (left < right ? -1 : left > right ? 1 : 0)
}

export async function searchFileReference(root: string, requested: string): Promise<string | null> {
  const query = referenceSearchSuffix(requested)
  if (!query) return null
  const skip = new Set(REFERENCE_SEARCH_SKIP_DIRS)
  const matches: string[] = []
  const queue: Array<{ dir: string; relative: string; depth: number }> = [{ dir: root, relative: '', depth: 0 }]
  let visited = 0

  while (queue.length > 0 && visited < REFERENCE_SEARCH_MAX_ENTRIES) {
    const current = queue.shift()!
    let entries: Array<import('node:fs').Dirent>
    try {
      entries = await fs.readdir(current.dir, { withFileTypes: true })
    } catch {
      continue
    }
    for (const entry of entries) {
      visited += 1
      if (visited > REFERENCE_SEARCH_MAX_ENTRIES) break
      const relative = current.relative ? `${current.relative}/${entry.name}` : entry.name
      const isDirectory = entry.isDirectory()
      if ((relative === query.suffix || relative.endsWith(`/${query.suffix}`))
        && (!query.directoryOnly || isDirectory)) {
        matches.push(relative)
      }
      if (isDirectory && !skip.has(entry.name) && current.depth < REFERENCE_SEARCH_MAX_DEPTH) {
        queue.push({ dir: path.join(current.dir, entry.name), relative, depth: current.depth + 1 })
      }
    }
  }

  const best = matches.sort(compareMatches)[0]
  return best ? path.join(root, best) : null
}

/** Python twin of searchFileReference for the SSH file helper script. */
export const REMOTE_REFERENCE_SEARCH_PY = String.raw`
def search_reference(requested):
    if requested.startswith("/") or requested.startswith("~"):
        return None
    segments = [s for s in requested.replace("\\", "/").split("/") if s and s != "."]
    if not segments or ".." in segments:
        return None
    suffix = "/".join(segments)
    directory_only = requested.endswith("/") or requested.endswith("\\")
    skip = set(${JSON.stringify(REFERENCE_SEARCH_SKIP_DIRS)})
    matches = []
    queue = [(root, "", 0)]
    visited = 0
    while queue and visited < ${REFERENCE_SEARCH_MAX_ENTRIES}:
        directory, relative_dir, depth = queue.pop(0)
        try:
            names = sorted(os.listdir(directory))
        except OSError:
            continue
        for name in names:
            visited += 1
            if visited > ${REFERENCE_SEARCH_MAX_ENTRIES}:
                break
            relative = relative_dir + "/" + name if relative_dir else name
            full = os.path.join(directory, name)
            is_dir = os.path.isdir(full) and not os.path.islink(full)
            if (relative == suffix or relative.endswith("/" + suffix)) and (not directory_only or is_dir):
                matches.append(relative)
            if is_dir and name not in skip and depth < ${REFERENCE_SEARCH_MAX_DEPTH}:
                queue.append((full, relative, depth + 1))
    if not matches:
        return None
    matches.sort(key=lambda value: (len(value), value))
    return os.path.join(root, matches[0])
`
