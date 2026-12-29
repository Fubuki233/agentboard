import { beforeEach, describe, expect, test } from 'bun:test'
import {
  MAX_PANES,
  NEW_SESSION_PANEL_ID,
  capTerminalPanes,
  filePanelId,
  isFilePanelId,
  isToolPanelId,
  keepPanes,
  parseFilePanelId,
  planFileOpen,
  terminalPaneCount,
} from '../lib/filePanels'
import { useWorkspaceStore } from '../stores/workspaceStore'

const terminals = (count: number) => Array.from({ length: count }, (_, i) => `t${i}`)

describe('file panel ids', () => {
  test('F1: id round-trips session and path, including awkward characters', () => {
    const id = filePanelId('a:b', '/x/with "quote" and :colon/файл.md')
    expect(isFilePanelId(id)).toBe(true)
    expect(parseFilePanelId(id)).toEqual({ sessionId: 'a:b', path: '/x/with "quote" and :colon/файл.md' })
    expect(filePanelId('s', '/p')).toBe(filePanelId('s', '/p'))
    expect(filePanelId('s', '/p')).not.toBe(filePanelId('s', '/q'))
    expect(parseFilePanelId('session-1')).toBeNull()
    expect(isFilePanelId('file:not-json')).toBe(false)
  })
})

describe('planFileOpen', () => {
  test('F3: a file that is already open is focused, not added', () => {
    const id = filePanelId('s', '/a.md')
    expect(planFileOpen(['t0', id], [{ id: 't0', preview: false }], id)).toEqual({ focus: id })
    // Open in another group still counts.
    expect(planFileOpen(['t0', id], [{ id: 't0', preview: false }], id)).toEqual({ focus: id })
  })

  test('F4: the unpinned file preview in the active group is replaced; pinned ones stay', () => {
    const a = filePanelId('s', '/a.md')
    const b = filePanelId('s', '/b.md')
    expect(planFileOpen(['t0', a], [{ id: 't0', preview: false }, { id: a, preview: true }], b))
      .toEqual({ add: b, replace: a })
    expect(planFileOpen(['t0', a], [{ id: 't0', preview: false }, { id: a, preview: false }], b))
      .toEqual({ add: b, replace: null })
  })
})

describe('terminal cap and pruning', () => {
  test('F6: file tabs are not counted, and addSession allows 9 terminals plus files', () => {
    const files = [filePanelId('t0', '/a'), filePanelId('t0', '/b'), filePanelId('t0', '/c')]
    expect(terminalPaneCount([...terminals(9), ...files])).toBe(9)
    expect(keepPanes([...terminals(9), ...files], new Set(terminals(9)))).toHaveLength(12)

    useWorkspaceStore.setState({ panes: [...files, ...terminals(8)] })
    expect(useWorkspaceStore.getState().addSession('t8')).toBe(true)
    expect(useWorkspaceStore.getState().addSession('t9')).toBe(false)
    expect(MAX_PANES).toBe(9)
  })

  test('F7: prune keeps file tabs of live sessions and drops those of ended ones', () => {
    const live = filePanelId('s1', '/a')
    const dead = filePanelId('gone', '/a')
    expect(keepPanes(['s1', live, dead, 'gone'], new Set(['s1']))).toEqual(['s1', live])

    useWorkspaceStore.setState({ panes: ['s1', live, dead, 'gone'] })
    useWorkspaceStore.getState().pruneSessions(new Set(['s1']))
    expect(useWorkspaceStore.getState().panes).toEqual(['s1', live])
  })

  test('F7: restoring a saved layout keeps file tabs and caps only terminals', () => {
    const file = filePanelId('t0', '/a')
    const saved = [file, ...terminals(11)]
    const restored = capTerminalPanes(saved)
    expect(restored).toContain(file)
    expect(terminalPaneCount(restored)).toBe(9)
  })
})

describe('new session panel', () => {
  test('A9: it is a tool panel that pruning and capping keep and the terminal count ignores', () => {
    expect(NEW_SESSION_PANEL_ID).toBe('new-session')
    expect(isToolPanelId(NEW_SESSION_PANEL_ID)).toBe(true)
    expect(keepPanes([NEW_SESSION_PANEL_ID, 'gone'], new Set<string>())).toEqual([NEW_SESSION_PANEL_ID])
    const capped = capTerminalPanes([...terminals(11), NEW_SESSION_PANEL_ID])
    expect(capped).toContain(NEW_SESSION_PANEL_ID)
    expect(terminalPaneCount(capped)).toBe(9)
  })
})

beforeEach(() => {
  useWorkspaceStore.setState({ panes: [], fileRequest: null, fileTabsAvailable: false })
})

describe('retired panels', () => {
  test('capping and pruning a saved layout drop the explorer and ports panels', () => {
    const saved = ['explorer', 's1', 'ports']
    expect(capTerminalPanes(saved)).toEqual(['s1'])
    expect(keepPanes(saved, new Set(['s1']))).toEqual(['s1'])
  })
})
