import { describe, expect, mock, test } from 'bun:test'
import TestRenderer, { act } from 'react-test-renderer'
import { PATH_DRAG_TYPE, pathToTerminalInput } from '../lib/sessionDrag'
import { useTerminalPathDrop } from '../hooks/useTerminalPathDrop'

type Hook = ReturnType<typeof useTerminalPathDrop>
type DropHandler = 'onDragOver' | 'onDragLeave' | 'onDrop'

/** Calls one drop handler; the props are empty when no insert function is given. */
function fire(hook: Hook, name: DropHandler, event: unknown) {
  const handler = (hook.pathDropProps as Partial<Record<DropHandler, (e: never) => void>>)[name]
  if (!handler) throw new Error(`missing ${name} handler`)
  handler(event as never)
}

function renderHook(insert: ((input: string) => void) | null, focus?: () => void) {
  const result: { current: Hook | null } = { current: null }
  function Probe() {
    result.current = useTerminalPathDrop(insert, focus)
    return null
  }
  act(() => {
    TestRenderer.create(<Probe />)
  })
  return result
}

function dragEvent(types: string[], data: Record<string, string> = {}) {
  return {
    preventDefault: mock(() => {}),
    currentTarget: { contains: () => false },
    relatedTarget: null,
    dataTransfer: {
      types,
      dropEffect: 'none',
      getData: (type: string) => data[type] ?? '',
    },
  }
}

describe('useTerminalPathDrop without an insert function', () => {
  test('returns empty drop props', () => {
    const result = renderHook(null)
    expect(result.current?.pathDropProps).toEqual({})
    expect(result.current?.isPathOver).toBe(false)
  })
})

describe('useTerminalPathDrop with an insert function', () => {
  test('dragover with the path type prevents default and marks the drop target', () => {
    const insert = mock((_input: string) => {})
    const result = renderHook(insert)
    const event = dragEvent([PATH_DRAG_TYPE])
    act(() => {
      fire(result.current!, 'onDragOver', event)
    })
    expect(event.preventDefault).toHaveBeenCalledTimes(1)
    expect(result.current!.isPathOver).toBe(true)
  })

  test('dragover with another type does nothing', () => {
    const insert = mock((_input: string) => {})
    const result = renderHook(insert)
    const event = dragEvent(['text/plain'])
    act(() => {
      fire(result.current!, 'onDragOver', event)
    })
    expect(event.preventDefault).not.toHaveBeenCalled()
    expect(result.current!.isPathOver).toBe(false)
  })

  test('drop inserts the quoted path once and clears the hover state', () => {
    const insert = mock((_input: string) => {})
    const result = renderHook(insert)
    act(() => {
      fire(result.current!, 'onDragOver', dragEvent([PATH_DRAG_TYPE]))
    })
    expect(result.current!.isPathOver).toBe(true)

    const path = '/a/has space.txt'
    const drop = dragEvent([PATH_DRAG_TYPE], { [PATH_DRAG_TYPE]: path })
    act(() => {
      fire(result.current!, 'onDrop', drop)
    })
    expect(insert).toHaveBeenCalledTimes(1)
    expect(insert.mock.calls[0]?.[0]).toBe(pathToTerminalInput(path))
    expect(insert.mock.calls[0]?.[0]).toBe("'/a/has space.txt' ")
    expect(result.current!.isPathOver).toBe(false)
  })

  test('drop moves focus to the terminal after inserting', () => {
    const calls: string[] = []
    const result = renderHook(
      () => calls.push('insert'),
      () => calls.push('focus')
    )
    act(() => {
      fire(result.current!, 'onDrop', dragEvent([PATH_DRAG_TYPE], { [PATH_DRAG_TYPE]: '/a/b.ts' }))
    })
    expect(calls).toEqual(['insert', 'focus'])
  })

  test('a drop that inserts nothing leaves focus alone', () => {
    const focus = mock(() => {})
    const result = renderHook(mock((_input: string) => {}), focus)
    act(() => {
      fire(result.current!, 'onDrop', dragEvent(['text/plain'], { 'text/plain': '/a/b.ts' }))
    })
    expect(focus).not.toHaveBeenCalled()
  })

  test('drop without the path type does not insert', () => {
    const insert = mock((_input: string) => {})
    const result = renderHook(insert)
    const drop = dragEvent(['text/plain'], { 'text/plain': '/a/b.ts' })
    act(() => {
      fire(result.current!, 'onDrop', drop)
    })
    expect(insert).not.toHaveBeenCalled()
  })
})
