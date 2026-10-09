// Joins terminal rows into one logical line for link detection. xterm marks
// soft-wrapped rows with isWrapped, but TUIs (Claude Code, Codex) and tmux
// redraws break long paths with real newlines plus indentation, so a row that
// fills the screen edge mid-path is also joined with the next row's text.
export interface LinkRow {
  text: string
  isWrapped: boolean
  /** True when the row's content reaches (or nearly reaches) the right edge. */
  reachesEdge: boolean
}

export interface LinkRowSegment {
  index: number
  /** Index into the joined text where this row's contribution starts. */
  start: number
  /** Leading characters of the row string skipped before joining. */
  offset: number
}

const DEFAULT_MAX_ROWS = 64
const PATH_CHAR = /[^\s"'`<>|*。，、；：！？（）【】「」『』《》“”‘’…]/
const CONTINUATION_PREFIX = /^[\s│┃]*/

function continuationOffset(previous: LinkRow, next: LinkRow): number | null {
  if (next.isWrapped) return 0
  if (!previous.reachesEdge) return null
  const tail = previous.text.trimEnd()
  if (!tail || !PATH_CHAR.test(tail.at(-1) ?? '')) return null
  const token = tail.slice(tail.search(/\S+$/))
  if (!token.includes('/')) return null
  const offset = next.text.match(CONTINUATION_PREFIX)?.[0].length ?? 0
  if (!PATH_CHAR.test(next.text.charAt(offset))) return null
  return offset
}

export function collectLinkRows(
  getRow: (index: number) => LinkRow | undefined,
  requestedIndex: number,
  maxRows = DEFAULT_MAX_ROWS
): { text: string; segments: LinkRowSegment[] } | null {
  const requested = getRow(requestedIndex)
  if (!requested) return null

  const rows: Array<{ index: number; row: LinkRow; offset: number }> = [
    { index: requestedIndex, row: requested, offset: 0 },
  ]
  while (rows.length < maxRows && rows[0].index > 0) {
    const previous = getRow(rows[0].index - 1)
    if (!previous) break
    const offset = continuationOffset(previous, rows[0].row)
    if (offset === null) break
    rows[0].offset = offset
    rows.unshift({ index: rows[0].index - 1, row: previous, offset: 0 })
  }
  while (rows.length < maxRows) {
    const last = rows[rows.length - 1]
    const next = getRow(last.index + 1)
    if (!next) break
    const offset = continuationOffset(last.row, next)
    if (offset === null) break
    rows.push({ index: last.index + 1, row: next, offset })
  }

  let text = ''
  const segments: LinkRowSegment[] = []
  rows.forEach(({ index, row, offset }, position) => {
    segments.push({ index, start: text.length, offset })
    const content = row.text.slice(offset)
    // Hard-broken rows lose their trailing padding so the path stays contiguous.
    const nextIsHardJoin = position < rows.length - 1 && !rows[position + 1].row.isWrapped
    text += nextIsHardJoin ? content.trimEnd() : content
  })
  return { text, segments }
}
