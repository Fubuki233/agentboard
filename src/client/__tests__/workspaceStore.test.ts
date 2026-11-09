import { beforeEach, describe, expect, test } from 'bun:test'
import { useWorkspaceStore } from '../stores/workspaceStore'

beforeEach(() => {
  useWorkspaceStore.setState({
    view: 'single',
    layout: '2x2',
    slots: [null, null, null, null],
    mobileBoardOpen: false,
  })
})

const slots = () => useWorkspaceStore.getState().slots

describe('workspaceStore defaults', () => {
  test('starts in single view with a 2x2 layout and 4 empty slots', () => {
    // getInitialState, not a module-load snapshot: other test files may mutate
    // the shared store before this file's tests run.
    const initialState = useWorkspaceStore.getInitialState()
    expect(initialState.view).toBe('single')
    expect(initialState.layout).toBe('2x2')
    expect(initialState.slots).toHaveLength(4)
    expect(initialState.slots.every((id) => id === null)).toBe(true)
  })
})

describe('placeSession without a slot', () => {
  test('fills the first empty slot and returns true', () => {
    expect(useWorkspaceStore.getState().placeSession('a')).toBe(true)
    expect(slots()).toEqual(['a', null, null, null])
    expect(useWorkspaceStore.getState().placeSession('b')).toBe(true)
    expect(slots()).toEqual(['a', 'b', null, null])
  })

  test('returns true without duplicating an already placed session', () => {
    useWorkspaceStore.getState().placeSession('a')
    useWorkspaceStore.getState().placeSession('b')
    expect(useWorkspaceStore.getState().placeSession('a')).toBe(true)
    expect(slots()).toEqual(['a', 'b', null, null])
  })

  test('returns false and changes nothing when the grid is full', () => {
    for (const id of ['a', 'b', 'c', 'd']) useWorkspaceStore.getState().placeSession(id)
    const before = slots()
    expect(useWorkspaceStore.getState().placeSession('e')).toBe(false)
    expect(slots()).toEqual(before)
    expect(slots()).toEqual(['a', 'b', 'c', 'd'])
  })

  test('a full grid still returns true for an already placed session', () => {
    for (const id of ['a', 'b', 'c', 'd']) useWorkspaceStore.getState().placeSession(id)
    expect(useWorkspaceStore.getState().placeSession('c')).toBe(true)
    expect(slots()).toEqual(['a', 'b', 'c', 'd'])
  })
})

describe('placeSession with a slot', () => {
  test('returns false for out-of-range slots and changes nothing', () => {
    useWorkspaceStore.getState().placeSession('a')
    expect(useWorkspaceStore.getState().placeSession('b', -1)).toBe(false)
    expect(useWorkspaceStore.getState().placeSession('b', 4)).toBe(false)
    expect(useWorkspaceStore.getState().placeSession('b', 99)).toBe(false)
    expect(slots()).toEqual(['a', null, null, null])
  })

  test('onto an empty slot moves an already-placed session and nulls its old slot', () => {
    useWorkspaceStore.getState().placeSession('a')
    expect(useWorkspaceStore.getState().placeSession('a', 2)).toBe(true)
    expect(slots()).toEqual([null, null, 'a', null])
  })

  test('onto an empty slot places a session not on the grid', () => {
    expect(useWorkspaceStore.getState().placeSession('x', 3)).toBe(true)
    expect(slots()).toEqual([null, null, null, 'x'])
  })

  test('onto an occupied slot by a placed session swaps them', () => {
    useWorkspaceStore.getState().placeSession('a')
    useWorkspaceStore.getState().placeSession('b')
    expect(useWorkspaceStore.getState().placeSession('a', 1)).toBe(true)
    expect(slots()).toEqual(['b', 'a', null, null])
  })

  test('onto an occupied slot by a session not on the grid replaces the occupant', () => {
    useWorkspaceStore.getState().placeSession('a')
    expect(useWorkspaceStore.getState().placeSession('x', 0)).toBe(true)
    expect(slots()).toEqual(['x', null, null, null])
  })

  test('placing at slot 0 with a placed session at slot 0 keeps it in place', () => {
    useWorkspaceStore.getState().placeSession('a')
    expect(useWorkspaceStore.getState().placeSession('a', 0)).toBe(true)
    expect(slots()).toEqual(['a', null, null, null])
  })
})

describe('setLayout', () => {
  test('capacities: 1x2 is 2, 2x2 is 4, 3x2 is 6', () => {
    useWorkspaceStore.getState().setLayout('1x2')
    expect(useWorkspaceStore.getState().slots).toHaveLength(2)
    useWorkspaceStore.getState().setLayout('2x2')
    expect(useWorkspaceStore.getState().slots).toHaveLength(4)
    useWorkspaceStore.getState().setLayout('3x2')
    expect(useWorkspaceStore.getState().slots).toHaveLength(6)
  })

  test('records the new layout', () => {
    useWorkspaceStore.getState().setLayout('3x2')
    expect(useWorkspaceStore.getState().layout).toBe('3x2')
  })

  test('compacts occupied sessions to the front, preserving order', () => {
    useWorkspaceStore.setState({ slots: [null, 'a', null, 'b'] })
    useWorkspaceStore.getState().setLayout('3x2')
    expect(slots()).toEqual(['a', 'b', null, null, null, null])
  })

  test('drops overflow when shrinking', () => {
    useWorkspaceStore.setState({ slots: ['a', null, 'b', 'c'] })
    useWorkspaceStore.getState().setLayout('1x2')
    expect(slots()).toEqual(['a', 'b'])
  })

  test('growing keeps all sessions and adds empty slots', () => {
    useWorkspaceStore.setState({ slots: ['a', 'b', 'c', 'd'] })
    useWorkspaceStore.getState().setLayout('3x2')
    expect(slots()).toEqual(['a', 'b', 'c', 'd', null, null])
  })
})

describe('removeSession', () => {
  test('nulls the slot without shifting other sessions', () => {
    useWorkspaceStore.setState({ slots: ['a', 'b', 'c', null] })
    useWorkspaceStore.getState().removeSession('b')
    expect(slots()).toEqual(['a', null, 'c', null])
  })

  test('is a no-op for a session not on the grid', () => {
    useWorkspaceStore.setState({ slots: ['a', null, null, null] })
    useWorkspaceStore.getState().removeSession('zzz')
    expect(slots()).toEqual(['a', null, null, null])
  })
})

describe('pruneSessions', () => {
  test('nulls ids that are not in the valid set and keeps the others in place', () => {
    useWorkspaceStore.setState({ slots: ['a', 'b', 'c', 'd'] })
    useWorkspaceStore.getState().pruneSessions(new Set(['a', 'c']))
    expect(slots()).toEqual(['a', null, 'c', null])
  })

  test('an empty valid set clears every slot', () => {
    useWorkspaceStore.setState({ slots: ['a', 'b', null, 'd'] })
    useWorkspaceStore.getState().pruneSessions(new Set())
    expect(slots()).toEqual([null, null, null, null])
  })

  test('keeps everything when all ids are valid', () => {
    useWorkspaceStore.setState({ slots: ['a', null, 'b', null] })
    useWorkspaceStore.getState().pruneSessions(new Set(['a', 'b']))
    expect(slots()).toEqual(['a', null, 'b', null])
  })
})
