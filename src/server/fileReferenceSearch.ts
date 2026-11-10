// Finds a relative file reference that does not exist at the session root by
// searching the project tree for an entry ending with that path. Agents print
// paths relative to a subdirectory (`src/x.ts` inside `packages/web`) or bare
// file names, which a root-relative lookup alone cannot open. TUIs also elide
// the middle of long paths (`…/hooks/x.ts`, `src/…/x.ts`); the part after the
// last `…` is searched and the part before the first one must lead the match.
// A name cut short at the end (`reports/truth-au…`) resolves to the one entry
// in that directory starting with the visible stem, or to the directory itself
// when several do.
import path from 'node:path'
import fs from 'node:fs/promises'
import os from 'node:os'

export const REFERENCE_SEARCH_SKIP_DIRS = [
  '.git', 'node_modules', 'dist', 'build', '.next', 'target', '.venv', 'venv', '__pycache__',
]
export const REFERENCE_SEARCH_MAX_DEPTH = 12
export const REFERENCE_SEARCH_MAX_ENTRIES = 20_000

export const ELIDED_SEGMENT = '…'

export interface ReferenceQuery {
  suffix: string
  /** Leading root-relative segments an elided reference must start with. */
  prefix: string | null
  directoryOnly: boolean
}

/** Normalized root-relative suffix to search for, or null when not searchable. */
export function referenceSearchSuffix(requested: string): ReferenceQuery | null {
  const absolute = requested.startsWith('/') || requested.startsWith('~')
  const segments = requested.split(/[\\/]/).filter((segment) => segment && segment !== '.')
  const directoryOnly = /[\\/]$/.test(requested)
  const lastElided = segments.lastIndexOf(ELIDED_SEGMENT)
  if (lastElided >= 0) {
    const suffix = segments.slice(lastElided + 1)
    // An absolute prefix points outside the project; only the visible tail is usable.
    const prefix = absolute ? [] : segments.slice(0, segments.indexOf(ELIDED_SEGMENT))
    const usable = (part: string[]) => !part.includes('..') && !part.some((segment) => segment.includes(ELIDED_SEGMENT))
    if (suffix.length === 0 || !usable(suffix) || !usable(prefix) || prefix[0] === '~') return null
    return { suffix: suffix.join('/'), prefix: prefix.length ? prefix.join('/') : null, directoryOnly }
  }
  if (absolute || segments.length === 0 || segments.includes('..')) return null
  return { suffix: segments.join('/'), prefix: null, directoryOnly }
}

export function matchesReference(relative: string, query: ReferenceQuery): boolean {
  if (relative !== query.suffix && !relative.endsWith(`/${query.suffix}`)) return false
  if (!query.prefix) return true
  return relative.startsWith(`${query.prefix}/`) && relative.length > query.prefix.length + query.suffix.length + 1
}

/** Shortest root-relative match first; ties resolve alphabetically. */
function compareMatches(left: string, right: string): number {
  return left.length - right.length || (left < right ? -1 : left > right ? 1 : 0)
}

/** Directory and visible stem of a reference whose last name is cut short with `…`. */
export function tailElision(requested: string): { directory: string; stem: string } | null {
  if (!requested.endsWith(ELIDED_SEGMENT)) return null
  const body = requested.slice(0, -ELIDED_SEGMENT.length)
  const slash = body.lastIndexOf('/')
  if (slash < 0) return null
  const stem = body.slice(slash + 1)
  if (!stem || stem.includes(ELIDED_SEGMENT)) return null
  return { directory: body.slice(0, slash) || '/', stem }
}

async function resolveTailElided(root: string, requested: string): Promise<string | null> {
  const elision = tailElision(requested)
  if (!elision) return null
  let directory = elision.directory
  if (directory.includes(ELIDED_SEGMENT)) {
    const found = await searchFileReference(root, `${directory}/`)
    if (!found) return null
    directory = found
  }
  const expanded = directory === '~'
    ? os.homedir()
    : directory.startsWith('~/') ? path.join(os.homedir(), directory.slice(2)) : directory
  const absolute = path.resolve(root, expanded)
  let names: string[]
  try {
    names = await fs.readdir(absolute)
  } catch {
    return null
  }
  const matches = names.filter((name) => name.startsWith(elision.stem)).sort()
  if (matches.length === 1) return path.join(absolute, matches[0])
  return matches.length > 1 ? absolute : null
}

export async function searchFileReference(root: string, requested: string): Promise<string | null> {
  if (requested.endsWith(ELIDED_SEGMENT)) return resolveTailElided(root, requested)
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
      if (matchesReference(relative, query) && (!query.directoryOnly || isDirectory)) {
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
    if requested.endswith("\u2026"):
        body = requested[:-1]
        slash = body.rfind("/")
        stem = body[slash + 1:]
        if slash < 0 or not stem or "\u2026" in stem:
            return None
        directory = body[:slash] or "/"
        if "\u2026" in directory:
            directory = search_reference(directory + "/")
            if not directory:
                return None
        directory = os.path.join(root, os.path.expanduser(directory))
        try:
            names = sorted(os.listdir(directory))
        except OSError:
            return None
        matches = [name for name in names if name.startswith(stem)]
        if len(matches) == 1:
            return os.path.join(directory, matches[0])
        return directory if matches else None
    absolute = requested.startswith("/") or requested.startswith("~")
    segments = [s for s in requested.replace("\\", "/").split("/") if s and s != "."]
    directory_only = requested.endswith("/") or requested.endswith("\\")
    elided = "\u2026"
    prefix = ""
    if elided in segments:
        last = len(segments) - 1 - segments[::-1].index(elided)
        tail = segments[last + 1:]
        head = [] if absolute else segments[:segments.index(elided)]
        def usable(part):
            return ".." not in part and not any(elided in s for s in part)
        if not tail or not usable(tail) or not usable(head) or (head and head[0] == "~"):
            return None
        suffix = "/".join(tail)
        prefix = "/".join(head)
    else:
        if absolute or not segments or ".." in segments:
            return None
        suffix = "/".join(segments)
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
            matched = relative == suffix or relative.endswith("/" + suffix)
            if matched and prefix:
                matched = relative.startswith(prefix + "/") and len(relative) > len(prefix) + len(suffix) + 1
            if matched and (not directory_only or is_dir):
                matches.append(relative)
            if is_dir and name not in skip and depth < ${REFERENCE_SEARCH_MAX_DEPTH}:
                queue.append((full, relative, depth + 1))
    if not matches:
        return None
    matches.sort(key=lambda value: (len(value), value))
    return os.path.join(root, matches[0])
`
