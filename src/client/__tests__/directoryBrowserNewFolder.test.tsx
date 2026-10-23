// Covers the "New folder" flow of the new-session directory browser.
import { afterEach, beforeEach, describe, expect, test } from 'bun:test'
import TestRenderer, { act } from 'react-test-renderer'
import type { DirectoryListing } from '@shared/types'
import { useSettingsStore } from '../stores/settingsStore'

const globalAny = globalThis as typeof globalThis & {
  fetch?: typeof fetch
  window?: Window & typeof globalThis
}

const originalFetch = globalAny.fetch
const originalWindow = globalAny.window
let DirectoryBrowser: typeof import('../components/DirectoryBrowser').DirectoryBrowser

let keyHandlers = new Map<string, EventListener>()

interface FetchCall {
  url: string
  method: string
  body: unknown
}

function jsonResponse(payload: unknown, status = 200) {
  return new Response(JSON.stringify(payload), {
    status,
    headers: { 'Content-Type': 'application/json' },
  })
}

function listing(pathValue: string, names: string[] = []): DirectoryListing {
  return {
    path: pathValue,
    parent: '/',
    directories: names.map((name) => ({ name, path: `${pathValue}/${name}` })),
    truncated: false,
  }
}

// Answers GETs from `listings` by path and POSTs with `createResponse`.
function mockFetch(
  listings: Record<string, DirectoryListing>,
  createResponse: () => Response
) {
  const calls: FetchCall[] = []
  globalAny.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = typeof input === 'string' ? input : input.toString()
    const method = init?.method ?? 'GET'
    calls.push({ url, method, body: init?.body ? JSON.parse(String(init.body)) : undefined })
    if (method === 'POST') return createResponse()
    const requested = new URL(url, 'http://localhost').searchParams.get('path') ?? ''
    const entry = listings[requested]
    return entry
      ? jsonResponse(entry)
      : jsonResponse({ error: 'not_found', message: 'Path does not exist' }, 404)
  }) as typeof fetch
  return calls
}

async function flush() {
  await act(async () => {
    await new Promise((resolve) => setTimeout(resolve, 0))
    await new Promise((resolve) => setTimeout(resolve, 0))
  })
}

async function render(onSelect: (path: string) => void = () => {}) {
  let renderer!: TestRenderer.ReactTestRenderer
  await act(async () => {
    renderer = TestRenderer.create(
      <DirectoryBrowser initialPath="/work" onSelect={onSelect} onCancel={() => {}} />
    )
  })
  await flush()
  return renderer
}

function byTestId(renderer: TestRenderer.ReactTestRenderer, id: string) {
  return renderer.root.findByProps({ 'data-testid': id })
}

function queryByTestId(renderer: TestRenderer.ReactTestRenderer, id: string) {
  return renderer.root.findAll((node) => node.props['data-testid'] === id && typeof node.type === 'string')
}

async function openForm(renderer: TestRenderer.ReactTestRenderer, name: string) {
  await act(async () => {
    byTestId(renderer, 'directory-new-folder').props.onClick()
  })
  await act(async () => {
    byTestId(renderer, 'directory-new-folder-input').props.onChange({ target: { value: name } })
  })
}

async function submitForm(renderer: TestRenderer.ReactTestRenderer) {
  await act(async () => {
    byTestId(renderer, 'directory-new-folder-form').props.onSubmit({ preventDefault: () => {} })
  })
  await flush()
}

function pressKey(key: string) {
  const event = { key, preventDefault: () => {} } as KeyboardEvent
  act(() => {
    keyHandlers.get('keydown')?.(event)
  })
}

beforeEach(async () => {
  keyHandlers = new Map()
  globalAny.window = {
    addEventListener: (event: string, handler: EventListener) => {
      keyHandlers.set(event, handler)
    },
    removeEventListener: (event: string) => {
      keyHandlers.delete(event)
    },
  } as unknown as Window & typeof globalThis
  useSettingsStore.setState({ recentPaths: [], systemUserPaths: {}, selectedSystemUser: null })
  if (!DirectoryBrowser) {
    DirectoryBrowser = (await import('../components/DirectoryBrowser')).DirectoryBrowser
  }
})

afterEach(() => {
  globalAny.fetch = originalFetch
  globalAny.window = originalWindow
  useSettingsStore.setState({ recentPaths: [], systemUserPaths: {}, selectedSystemUser: null })
})

describe('DirectoryBrowser new folder', () => {
  test('creates a folder in the current directory and opens it', async () => {
    const calls = mockFetch(
      { '/work': listing('/work', ['old']), '/work/fresh': listing('/work/fresh') },
      () => jsonResponse({ path: '/work/fresh' }, 201)
    )
    const selected: string[] = []
    const renderer = await render((value) => selected.push(value))

    await openForm(renderer, '  fresh  ')
    await submitForm(renderer)

    const post = calls.find((call) => call.method === 'POST')
    expect(post?.url).toBe('/api/directories')
    expect(post?.body).toEqual({ path: '/work', name: 'fresh' })
    expect(byTestId(renderer, 'directory-current-path').props.children).toBe('/work/fresh')
    expect(queryByTestId(renderer, 'directory-new-folder-form')).toHaveLength(0)

    pressKey('Enter')
    expect(selected).toEqual(['/work/fresh'])
    act(() => renderer.unmount())
  })

  test('sends the selected system user with the request', async () => {
    useSettingsStore.setState({ selectedSystemUser: 'sr' })
    const calls = mockFetch(
      { '/work': listing('/work'), '/work/x': listing('/work/x') },
      () => jsonResponse({ path: '/work/x' }, 201)
    )
    const renderer = await render()

    await openForm(renderer, 'x')
    await submitForm(renderer)

    expect(calls.find((call) => call.method === 'POST')?.body).toEqual({
      path: '/work',
      name: 'x',
      systemUser: 'sr',
    })
    act(() => renderer.unmount())
  })

  test('shows the server error and keeps the form open', async () => {
    mockFetch(
      { '/work': listing('/work', ['taken']) },
      () => jsonResponse({ error: 'conflict', message: 'A file or folder with that name already exists' }, 409)
    )
    const renderer = await render()

    await openForm(renderer, 'taken')
    await submitForm(renderer)

    expect(byTestId(renderer, 'directory-new-folder-error').props.children).toBe(
      'A file or folder with that name already exists'
    )
    expect(byTestId(renderer, 'directory-new-folder-input').props.value).toBe('taken')
    expect(byTestId(renderer, 'directory-current-path').props.children).toBe('/work')
    act(() => renderer.unmount())
  })

  test('falls back to a generic error when the response has no message', async () => {
    mockFetch({ '/work': listing('/work') }, () => new Response('oops', { status: 500 }))
    const renderer = await render()

    await openForm(renderer, 'x')
    await submitForm(renderer)

    expect(byTestId(renderer, 'directory-new-folder-error').props.children).toBe(
      'Failed to create folder'
    )
    act(() => renderer.unmount())
  })

  test('ignores a blank name', async () => {
    const calls = mockFetch({ '/work': listing('/work') }, () => jsonResponse({ path: '/work/x' }, 201))
    const renderer = await render()

    await openForm(renderer, '   ')
    await submitForm(renderer)

    expect(calls.some((call) => call.method === 'POST')).toBe(false)
    act(() => renderer.unmount())
  })

  test('keys go to the name input while naming; Escape closes only the form', async () => {
    let cancelled = 0
    let selected = 0
    mockFetch({ '/work': listing('/work', ['child']), '/': listing('/') }, () => jsonResponse({}))
    let renderer!: TestRenderer.ReactTestRenderer
    await act(async () => {
      renderer = TestRenderer.create(
        <DirectoryBrowser
          initialPath="/work"
          onSelect={() => { selected += 1 }}
          onCancel={() => { cancelled += 1 }}
        />
      )
    })
    await flush()

    await openForm(renderer, 'abc')
    pressKey('Backspace')
    pressKey('Enter')
    await flush()
    expect(byTestId(renderer, 'directory-current-path').props.children).toBe('/work')
    expect(selected).toBe(0)

    pressKey('Escape')
    expect(cancelled).toBe(0)
    expect(queryByTestId(renderer, 'directory-new-folder-form')).toHaveLength(0)

    pressKey('Escape')
    expect(cancelled).toBe(1)
    act(() => renderer.unmount())
  })

  test('cancel button closes the form and the button is disabled while open', async () => {
    mockFetch({ '/work': listing('/work') }, () => jsonResponse({}))
    const renderer = await render()

    await openForm(renderer, 'abc')
    expect(byTestId(renderer, 'directory-new-folder').props.disabled).toBe(true)
    const cancelButton = byTestId(renderer, 'directory-new-folder-form')
      .findAllByType('button')
      .find((button) => button.props.type === 'button')
    await act(async () => {
      cancelButton?.props.onClick()
    })

    expect(queryByTestId(renderer, 'directory-new-folder-form')).toHaveLength(0)
    expect(byTestId(renderer, 'directory-new-folder').props.disabled).toBe(false)
    act(() => renderer.unmount())
  })
})
