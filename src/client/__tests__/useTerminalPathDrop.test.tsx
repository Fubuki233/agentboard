import { afterEach, describe, expect, mock, test } from 'bun:test'
import TestRenderer, { act } from 'react-test-renderer'
import { PATH_DRAG_TYPE, pathToTerminalInput } from '../lib/sessionDrag'
import { useTerminalPathDrop, type TerminalUploadTarget } from '../hooks/useTerminalPathDrop'

type Hook = ReturnType<typeof useTerminalPathDrop>
type DropHandler = 'onDragOver' | 'onDragLeave' | 'onDrop'

/** Calls one drop handler; the props are empty when no insert function is given. */
function fire(hook: Hook, name: DropHandler, event: unknown) {
  const handler = (hook.pathDropProps as Partial<Record<DropHandler, (e: never) => void>>)[name]
  if (!handler) throw new Error(`missing ${name} handler`)
  handler(event as never)
}

function renderHook(
  insert: ((input: string) => void) | null,
  focus?: () => void,
  uploadTarget?: TerminalUploadTarget | null
) {
  const result: { current: Hook | null } = { current: null }
  function Probe() {
    result.current = useTerminalPathDrop(insert, focus, uploadTarget)
    return null
  }
  act(() => {
    TestRenderer.create(<Probe />)
  })
  return result
}

function dragEvent(
  types: string[],
  data: Record<string, string> = {},
  extra: {
    effectAllowed?: DataTransfer['effectAllowed']
    files?: File[]
    items?: Array<{ kind: string; webkitGetAsEntry?: () => unknown }>
  } = {}
) {
  return {
    preventDefault: mock(() => {}),
    stopPropagation: mock(() => {}),
    currentTarget: { contains: () => false },
    relatedTarget: null,
    dataTransfer: {
      types,
      dropEffect: 'none',
      effectAllowed: extra.effectAllowed ?? 'all',
      files: extra.files ?? [],
      items: extra.items ?? [],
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

describe('useTerminalPathDrop with desktop file/folder uploads', () => {
  const realFetch = globalThis.fetch
  const realXhr = (globalThis as { XMLHttpRequest?: unknown }).XMLHttpRequest

  afterEach(() => {
    globalThis.fetch = realFetch
    ;(globalThis as { XMLHttpRequest?: unknown }).XMLHttpRequest = realXhr
  })

  function stubUploadEndpoints() {
    const calls: string[] = []
    globalThis.fetch = (async (_input: RequestInfo | URL, init?: RequestInit) => {
      const body = JSON.parse(String(init?.body ?? '{}')) as { path: string; name: string; onConflict?: string }
      calls.push(`mkdir:${body.path}/${body.name}:${body.onConflict ?? 'fail'}`)
      return new Response(
        JSON.stringify({ ok: true, name: body.name, path: `${body.path}/${body.name}` }),
        { status: 201 }
      )
    }) as typeof fetch

    class FakeXhr {
      status = 201
      responseText = ''
      upload = { onprogress: null }
      onload: (() => void) | null = null
      onerror: (() => void) | null = null
      private url = ''
      open(_m: string, url: string) {
        this.url = url
      }
      setRequestHeader() {}
      send(file: File) {
        const parsed = new URL(this.url, 'http://localhost')
        const parent = parsed.searchParams.get('path') ?? ''
        const name = parsed.searchParams.get('name') ?? file.name
        const onConflict = parsed.searchParams.get('onConflict') ?? 'fail'
        calls.push(`upload:${parent}/${name}:${onConflict}`)
        this.responseText = JSON.stringify({ ok: true, name })
        queueMicrotask(() => this.onload?.())
      }
    }
    ;(globalThis as { XMLHttpRequest: unknown }).XMLHttpRequest = FakeXhr
    return calls
  }

  const uploadTarget: TerminalUploadTarget = {
    ctx: { sessionId: 's1', systemUser: 'zyh' },
    projectPath: '/proj',
  }

  test('dragover with desktop Files sets dropKind=files and honors move-only sources', () => {
    const result = renderHook(mock(() => {}), undefined, uploadTarget)
    const event = dragEvent(['Files'], {}, { effectAllowed: 'move' })
    act(() => {
      fire(result.current!, 'onDragOver', event)
    })
    expect(event.preventDefault).toHaveBeenCalledTimes(1)
    expect(event.stopPropagation).toHaveBeenCalledTimes(1)
    expect(event.dataTransfer.dropEffect).toBe('move')
    expect(result.current!.isPathOver).toBe(true)
    expect(result.current!.dropKind).toBe('files')
  })

  test('dragover with desktop Files does nothing when uploadTarget is omitted', () => {
    const result = renderHook(mock(() => {}))
    const event = dragEvent(['Files'])
    act(() => {
      fire(result.current!, 'onDragOver', event)
    })
    expect(event.preventDefault).not.toHaveBeenCalled()
    expect(result.current!.isPathOver).toBe(false)
  })

  test('dropping desktop files uploads to <projectPath>/user_uploads and inserts their quoted paths', async () => {
    const calls = stubUploadEndpoints()
    const inserted: string[] = []
    const focus = mock(() => {})
    const result = renderHook((text) => inserted.push(text), focus, uploadTarget)

    const drop = dragEvent(['Files'], {}, {
      files: [new File(['a'], 'screen.png'), new File(['b'], '会议 纪要.md')],
    })
    act(() => {
      fire(result.current!, 'onDrop', drop)
    })
    expect(drop.preventDefault).toHaveBeenCalledTimes(1)
    expect(drop.stopPropagation).toHaveBeenCalledTimes(1)

    await new Promise((resolve) => setTimeout(resolve, 20))
    expect(calls).toEqual([
      'mkdir:/proj/user_uploads:existOk',
      'upload:/proj/user_uploads/screen.png:rename',
      'upload:/proj/user_uploads/会议 纪要.md:rename',
    ])
    expect(inserted).toEqual([
      `${pathToTerminalInput('/proj/user_uploads/screen.png')}${pathToTerminalInput('/proj/user_uploads/会议 纪要.md')}`,
    ])
    expect(focus).toHaveBeenCalledTimes(1)
  })

  test('dropping a desktop folder uploads its contents to user_uploads and inserts the folder path once', async () => {
    const calls = stubUploadEndpoints()
    const inserted: string[] = []
    const focus = mock(() => {})
    const result = renderHook((text) => inserted.push(text), focus, uploadTarget)

    const folderEntry = {
      isFile: false,
      isDirectory: true,
      name: 'specs',
      createReader: () => {
        let done = false
        return {
          readEntries: (cb: (entries: unknown[]) => void) => {
            if (done) {
              cb([])
              return
            }
            done = true
            cb([
              { isFile: true, isDirectory: false, name: 'a.md', file: (ok: (f: File) => void) => ok(new File(['a'], 'a.md')) },
              { isFile: true, isDirectory: false, name: 'b.md', file: (ok: (f: File) => void) => ok(new File(['b'], 'b.md')) },
            ])
          },
        }
      },
    }

    const drop = dragEvent(['Files'], {}, {
      items: [{ kind: 'file', webkitGetAsEntry: () => folderEntry }],
    })
    act(() => {
      fire(result.current!, 'onDrop', drop)
    })

    await new Promise((resolve) => setTimeout(resolve, 20))
    expect(calls).toEqual([
      'mkdir:/proj/user_uploads:existOk',
      'mkdir:/proj/user_uploads/specs:rename',
      'upload:/proj/user_uploads/specs/a.md:fail',
      'upload:/proj/user_uploads/specs/b.md:fail',
    ])
    expect(inserted).toEqual(['/proj/user_uploads/specs '])
    expect(focus).toHaveBeenCalledTimes(1)
  })
})
