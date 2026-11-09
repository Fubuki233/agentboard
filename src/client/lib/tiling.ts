/**
 * tiling.ts - Auto-tile layouts for the multi-terminal view.
 * Every pane count fills the whole area, as with Windows Snap and macOS Split View.
 */
export const MAX_PANES = 9

export interface TileLayout {
  columns: number
  rows: number
  tiles: Array<{ column: number; columnSpan: number; row: number; rowSpan: number }>
}

const gcd = (a: number, b: number): number => (b === 0 ? a : gcd(b, a % b))
const lcm = (a: number, b: number) => (a * b) / gcd(a, b)

export function computeTileLayout(count: number): TileLayout {
  if (count <= 0) return { columns: 1, rows: 1, tiles: [] }

  // Three panes use one tall primary and a stacked pair, Windows' snap layout.
  if (count === 3) {
    return {
      columns: 2,
      rows: 2,
      tiles: [
        { column: 1, columnSpan: 1, row: 1, rowSpan: 2 },
        { column: 2, columnSpan: 1, row: 1, rowSpan: 1 },
        { column: 2, columnSpan: 1, row: 2, rowSpan: 1 },
      ],
    }
  }

  const rows = count <= 2 ? 1 : count <= 6 ? 2 : 3
  const perRow = Array.from({ length: rows }, (_, row) =>
    Math.floor(count / rows) + (row < count % rows ? 1 : 0)
  )
  // A column count divisible by every row's size lets each row fill the width.
  const columns = perRow.reduce(lcm, 1)
  const tiles: TileLayout['tiles'] = []
  perRow.forEach((inRow, row) => {
    const columnSpan = columns / inRow
    for (let index = 0; index < inRow; index += 1) {
      tiles.push({ column: index * columnSpan + 1, columnSpan, row: row + 1, rowSpan: 1 })
    }
  })
  return { columns, rows, tiles }
}

export type DropZone = 'left' | 'right' | 'top' | 'bottom' | 'center'

const EDGE = 0.25

/** Which part of a pane the pointer is over; x and y are 0..1 inside the pane. */
export function getDropZone(x: number, y: number): DropZone {
  const edges: Array<[DropZone, number]> = [
    ['left', x],
    ['right', 1 - x],
    ['top', y],
    ['bottom', 1 - y],
  ]
  const [zone, distance] = edges.reduce((best, edge) => (edge[1] < best[1] ? edge : best))
  return distance < EDGE ? zone : 'center'
}
