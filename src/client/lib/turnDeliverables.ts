/**
 * turnDeliverables.ts - Pure frontend helper to extract and aggregate a single
 * turn's modified files, line-level diff stats, and deduplicated output paths
 * from `ChatPart[]` for the end-of-turn deliverables card and Diff Review tab.
 */
import type { ChatPart, ChatTurnDiffFile } from '@shared/acp'

const MAX_LCS_CELLS = 100_000

function splitLines(text: string): string[] {
  if (!text) return []
  return text.replace(/\r\n/g, '\n').split('\n')
}

export function computeClientDiffLineStats(
  oldText: string,
  newText: string
): { added: number; removed: number } {
  if (oldText === newText) return { added: 0, removed: 0 }
  const oldLines = splitLines(oldText)
  const newLines = splitLines(newText)
  if (oldLines.length === 0) return { added: newLines.length, removed: 0 }
  if (newLines.length === 0) return { added: 0, removed: oldLines.length }

  let start = 0
  while (
    start < oldLines.length &&
    start < newLines.length &&
    oldLines[start] === newLines[start]
  ) {
    start += 1
  }

  let oldEnd = oldLines.length
  let newEnd = newLines.length
  while (
    oldEnd > start &&
    newEnd > start &&
    oldLines[oldEnd - 1] === newLines[newEnd - 1]
  ) {
    oldEnd -= 1
    newEnd -= 1
  }

  const a = oldLines.slice(start, oldEnd)
  const b = newLines.slice(start, newEnd)
  if (a.length === 0) return { added: b.length, removed: 0 }
  if (b.length === 0) return { added: 0, removed: a.length }

  if (a.length * b.length <= MAX_LCS_CELLS) {
    let prev = new Uint32Array(b.length + 1)
    let curr = new Uint32Array(b.length + 1)
    for (let i = 1; i <= a.length; i += 1) {
      const lineA = a[i - 1]
      for (let j = 1; j <= b.length; j += 1) {
        if (lineA === b[j - 1]) {
          curr[j] = (prev[j - 1] ?? 0) + 1
        } else {
          const up = prev[j] ?? 0
          const left = curr[j - 1] ?? 0
          curr[j] = up >= left ? up : left
        }
      }
      const swap = prev
      prev = curr
      curr = swap
      curr.fill(0)
    }
    const common = prev[b.length] ?? 0
    return { added: b.length - common, removed: a.length - common }
  }

  const counts = new Map<string, number>()
  for (const line of a) counts.set(line, (counts.get(line) ?? 0) + 1)
  let shared = 0
  for (const line of b) {
    const remaining = counts.get(line) ?? 0
    if (remaining > 0) {
      shared += 1
      counts.set(line, remaining - 1)
    }
  }
  return { added: b.length - shared, removed: a.length - shared }
}

export interface TurnDeliverables {
  files: ChatTurnDiffFile[]
  /** Output paths that do not have an inline diff block in `files`. */
  extraPaths: string[]
  /** All unique modified / delivered file paths in display order. */
  allPaths: string[]
  totalAdded: number
  totalRemoved: number
}

export function extractTurnDeliverables(parts: readonly ChatPart[]): TurnDeliverables {
  const byPath = new Map<
    string,
    { path: string; oldText: string; newText: string; edits: number }
  >()
  const outputOrder: string[] = []
  const outputSeen = new Set<string>()

  const addPath = (filePath: string) => {
    if (!outputSeen.has(filePath)) {
      outputSeen.add(filePath)
      outputOrder.push(filePath)
    }
  }

  for (const part of parts) {
    if (part.type === 'tool' && part.diffs?.length) {
      for (const diff of part.diffs) {
        const filePath = diff.path?.trim()
        if (!filePath) continue
        addPath(filePath)
        const existing = byPath.get(filePath)
        if (!existing) {
          byPath.set(filePath, {
            path: filePath,
            oldText: diff.oldText ?? '',
            newText: diff.newText ?? '',
            edits: 1,
          })
        } else {
          existing.newText = diff.newText ?? ''
          existing.edits += 1
        }
      }
    } else if (part.type === 'outputs') {
      for (const rawPath of part.paths) {
        const filePath = rawPath?.trim()
        if (filePath) addPath(filePath)
      }
    }
  }

  const files: ChatTurnDiffFile[] = []
  let totalAdded = 0
  let totalRemoved = 0
  for (const entry of byPath.values()) {
    const { added, removed } = computeClientDiffLineStats(entry.oldText, entry.newText)
    totalAdded += added
    totalRemoved += removed
    files.push({
      path: entry.path,
      oldText: entry.oldText,
      newText: entry.newText,
      added,
      removed,
      status: entry.oldText.length === 0 ? 'added' : 'modified',
      edits: entry.edits,
    })
  }

  const extraPaths = outputOrder.filter((p) => !byPath.has(p))

  return {
    files,
    extraPaths,
    allPaths: outputOrder,
    totalAdded,
    totalRemoved,
  }
}
