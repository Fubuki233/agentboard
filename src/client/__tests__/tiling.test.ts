import { describe, expect, test } from 'bun:test'
import { MAX_PANES, computeTileLayout, getDropZone, type TileLayout } from '../lib/tiling'

type Tile = TileLayout['tiles'][number]

/** Marks every grid cell covered by a tile; returns the count per cell. */
function coverage(layout: TileLayout): number[][] {
  const grid = Array.from({ length: layout.rows }, () => Array.from({ length: layout.columns }, () => 0))
  for (const tile of layout.tiles) {
    for (let r = tile.row; r < tile.row + tile.rowSpan; r += 1) {
      for (let c = tile.column; c < tile.column + tile.columnSpan; c += 1) {
        const cell = grid[r - 1]?.[c - 1]
        if (cell === undefined) throw new Error(`tile outside grid: ${JSON.stringify(tile)}`)
        grid[r - 1]![c - 1] = cell + 1
      }
    }
  }
  return grid
}

const area = (tile: Tile) => tile.columnSpan * tile.rowSpan

describe('MAX_PANES', () => {
  test('is 9', () => {
    expect(MAX_PANES).toBe(9)
  })
})

describe('computeTileLayout invariants', () => {
  test('zero panes gives no tiles', () => {
    expect(computeTileLayout(0).tiles).toEqual([])
  })

  for (let n = 1; n <= MAX_PANES; n += 1) {
    test(`${n} panes: one tile per pane`, () => {
      expect(computeTileLayout(n).tiles).toHaveLength(n)
    })

    test(`${n} panes: no two tiles overlap`, () => {
      const grid = coverage(computeTileLayout(n))
      for (const row of grid) for (const count of row) expect(count).toBeLessThanOrEqual(1)
    })

    test(`${n} panes: tiles exactly cover every grid cell`, () => {
      const layout = computeTileLayout(n)
      const grid = coverage(layout)
      for (const row of grid) for (const count of row) expect(count).toBe(1)
      const total = layout.tiles.reduce((sum, tile) => sum + area(tile), 0)
      expect(total).toBe(layout.columns * layout.rows)
    })
  }
})

describe('computeTileLayout shapes', () => {
  test('one pane fills a single cell', () => {
    const layout = computeTileLayout(1)
    expect(layout.columns).toBe(1)
    expect(layout.rows).toBe(1)
    expect(layout.tiles).toEqual([{ column: 1, columnSpan: 1, row: 1, rowSpan: 1 }])
  })

  test('two panes sit side by side in two columns and one row', () => {
    const layout = computeTileLayout(2)
    expect(layout.columns).toBe(2)
    expect(layout.rows).toBe(1)
  })

  test('three panes: tile 0 is a tall primary, tiles 1 and 2 stack in the second column', () => {
    const { tiles } = computeTileLayout(3)
    expect(tiles[0]).toEqual({ column: 1, columnSpan: 1, row: 1, rowSpan: 2 })
    expect(tiles[1]).toEqual({ column: 2, columnSpan: 1, row: 1, rowSpan: 1 })
    expect(tiles[2]).toEqual({ column: 2, columnSpan: 1, row: 2, rowSpan: 1 })
  })

  test('four panes form a 2 by 2 grid', () => {
    const layout = computeTileLayout(4)
    expect(layout.columns).toBe(2)
    expect(layout.rows).toBe(2)
    expect(layout.tiles.every((tile) => tile.columnSpan === 1 && tile.rowSpan === 1)).toBe(true)
  })

  test('five panes: three tiles in row 1 (span 2) and two in row 2 (span 3)', () => {
    const layout = computeTileLayout(5)
    expect(layout.columns).toBe(6)
    expect(layout.rows).toBe(2)
    const row1 = layout.tiles.filter((tile) => tile.row === 1)
    const row2 = layout.tiles.filter((tile) => tile.row === 2)
    expect(row1.map((tile) => [tile.column, tile.columnSpan])).toEqual([
      [1, 2],
      [3, 2],
      [5, 2],
    ])
    expect(row2.map((tile) => [tile.column, tile.columnSpan])).toEqual([
      [1, 3],
      [4, 3],
    ])
  })

  test('six panes form a 3 by 2 grid', () => {
    const layout = computeTileLayout(6)
    expect(layout.columns).toBe(3)
    expect(layout.rows).toBe(2)
  })

  test('nine panes use three rows', () => {
    const layout = computeTileLayout(9)
    expect(layout.rows).toBe(3)
    expect(layout.columns).toBe(3)
  })
})

describe('getDropZone', () => {
  test('near the left edge is left', () => {
    expect(getDropZone(0.1, 0.5)).toBe('left')
  })

  test('near the right edge is right', () => {
    expect(getDropZone(0.9, 0.5)).toBe('right')
  })

  test('near the top edge is top', () => {
    expect(getDropZone(0.5, 0.1)).toBe('top')
  })

  test('near the bottom edge is bottom', () => {
    expect(getDropZone(0.5, 0.9)).toBe('bottom')
  })

  test('the middle is center', () => {
    expect(getDropZone(0.5, 0.5)).toBe('center')
  })
})
