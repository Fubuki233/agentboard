import { beforeEach, describe, expect, test } from 'bun:test'
import {
  EXPLORER_PANEL_ID,
  MAX_PANES,
  capTerminalPanes,
  filePanelId,
  keepPanes,
  pickContentGroup,
  terminalPaneCount,
} from '../lib/filePanels'
import { tabScrollDelta } from '../lib/tabScroll'
import { useWorkspaceStore } from '../stores/workspaceStore'

const terminals = (n: number) => Array.from({ length: n }, (_, i) => `s${i}`)

describe('D5 pickContentGroup', () => {
  const groups = [
    { id: 'g-explorer', panelIds: [EXPLORER_PANEL_ID] },
    { id: 'g-term', panelIds: ['s0', 's1'] },
  ]
  test('explorer-only active group yields a content group', () => {
    expect(pickContentGroup(groups, 'g-explorer')).toBe('g-term')
  })
  test('a content group stays the target, even when it also holds the explorer', () => {
    expect(pickContentGroup(groups, 'g-term')).toBe('g-term')
    const mixed = [{ id: 'g1', panelIds: ['s0', EXPLORER_PANEL_ID] }]
    expect(pickContentGroup(mixed, 'g1')).toBe('g1')
  })
  test('null when only explorer groups exist or there are no groups', () => {
    expect(pickContentGroup([groups[0]], 'g-explorer')).toBeNull()
    expect(pickContentGroup([], null)).toBeNull()
  })
})

describe('D6 explorer is ignored by prune and limit', () => {
  test('keepPanes keeps the explorer but still drops stale terminals and files', () => {
    const valid = new Set(['s0'])
    const ids = [EXPLORER_PANEL_ID, 's0', 'gone', filePanelId('gone', '/a'), filePanelId('s0', '/a')]
    expect(keepPanes(ids, valid)).toEqual([EXPLORER_PANEL_ID, 's0', filePanelId('s0', '/a')])
  })
  test('explorer does not count toward the terminal limit', () => {
    const ids = [EXPLORER_PANEL_ID, ...terminals(MAX_PANES)]
    expect(terminalPaneCount(ids)).toBe(MAX_PANES)
    expect(capTerminalPanes(ids)).toEqual(ids)
    expect(keepPanes(ids, new Set(terminals(MAX_PANES)))).toEqual(ids)
  })
  test('over the limit only terminals are dropped, never the explorer', () => {
    const ids = [...terminals(MAX_PANES + 1), EXPLORER_PANEL_ID]
    const capped = capTerminalPanes(ids)
    expect(capped).toContain(EXPLORER_PANEL_ID)
    expect(terminalPaneCount(capped)).toBe(MAX_PANES)
  })
})

describe('store setFilePanelOpen', () => {
  beforeEach(() => useWorkspaceStore.setState({ filePanelOpen: false, panes: ['s0'] }))
  test('sets the flag explicitly and leaves panes alone', () => {
    useWorkspaceStore.getState().setFilePanelOpen(true)
    expect(useWorkspaceStore.getState().filePanelOpen).toBe(true)
    useWorkspaceStore.getState().setFilePanelOpen(true)
    expect(useWorkspaceStore.getState().filePanelOpen).toBe(true)
    useWorkspaceStore.getState().setFilePanelOpen(false)
    expect(useWorkspaceStore.getState().filePanelOpen).toBe(false)
    expect(useWorkspaceStore.getState().panes).toEqual(['s0'])
  })
})

describe('tabScrollDelta', () => {
  const row = { left: 100, right: 400 }
  test('fully visible tab needs no scroll', () => {
    expect(tabScrollDelta(row, { left: 120, right: 200 })).toBe(0)
    expect(tabScrollDelta(row, { left: 100, right: 400 })).toBe(0)
  })
  test('tab hidden on the left scrolls negative to its left edge', () => {
    expect(tabScrollDelta(row, { left: 60, right: 140 })).toBe(-40)
  })
  test('tab hidden on the right scrolls positive to its right edge', () => {
    expect(tabScrollDelta(row, { left: 350, right: 450 })).toBe(50)
  })
  test('a tab wider than the row never scrolls past its left edge', () => {
    expect(tabScrollDelta(row, { left: 150, right: 600 })).toBe(50)
  })
})
