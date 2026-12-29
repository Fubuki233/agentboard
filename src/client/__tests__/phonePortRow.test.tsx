import { afterAll, afterEach, beforeAll, describe, expect, mock, test } from 'bun:test'
import TestRenderer, { act } from 'react-test-renderer'
import type { PortEntry } from '@shared/portForward'

await import('../i18n/index')
const { default: PhonePortRow } = await import('../components/phone/PhonePortRow')
const { usePortForwardStore } = await import('../stores/portForwardStore')

const originals = ['window', 'navigator', 'fetch'].map(
  (name) => [name, Object.getOwnPropertyDescriptor(globalThis, name)] as const
)
function define(name: string, value: unknown) {
  Object.defineProperty(globalThis, name, { configurable: true, writable: true, value })
}
const openWindow = mock((_url: string) => null)
const writeText = mock(async (_text: string) => {})
const request = mock(async (_input: unknown, _init?: RequestInit) => Response.json({ ports: [] }))
const mounted: TestRenderer.ReactTestRenderer[] = []

beforeAll(() => {
  define('window', { location: new URL('http://localhost:4040/'), open: openWindow, setTimeout: () => 0 })
  define('navigator', { clipboard: { writeText } })
  define('fetch', request)
})
afterEach(() => {
  for (const renderer of mounted.splice(0)) act(() => renderer.unmount())
})
afterAll(() => {
  usePortForwardStore.getState().reset()
  for (const [name, descriptor] of originals) {
    if (descriptor) Object.defineProperty(globalThis, name, descriptor)
    else delete (globalThis as unknown as Record<string, unknown>)[name]
  }
})

const entry = (forwarded: boolean): PortEntry => ({
  port: 5173,
  label: 'web',
  protocol: 'http',
  rewriteHost: true,
  forwarded,
  listening: true,
})

function render(forwarded: boolean) {
  let renderer!: TestRenderer.ReactTestRenderer
  act(() => {
    renderer = TestRenderer.create(<PhonePortRow entry={entry(forwarded)} />)
  })
  mounted.push(renderer)
  const actions = () =>
    renderer.root
      .findAll((node) => node.type === 'button' && /^port-(open|copy|edit|remove|pin)-/.test(node.props['data-testid'] ?? ''))
      .map((node) => String(node.props['data-testid']).split('-')[1])
  const tap = async (testId: string) => {
    await act(async () => {
      renderer.root.findByProps({ 'data-testid': testId, type: 'button' }).props.onClick()
    })
  }
  return { actions, tap }
}

describe('PhonePortRow', () => {
  test('a forwarded port expands on tap to open, copy, edit and remove', async () => {
    const { actions, tap } = render(true)
    expect(actions()).toEqual([])
    await tap('port-toggle-5173')
    expect(actions()).toEqual(['open', 'copy', 'edit', 'remove'])

    await tap('port-open-5173')
    await tap('port-copy-5173')
    expect(openWindow).toHaveBeenCalledTimes(1)
    expect(writeText).toHaveBeenCalledWith(openWindow.mock.calls[0]![0])
  })

  test('a detected port offers open, copy and forward', async () => {
    const { actions, tap } = render(false)
    await tap('port-toggle-5173')
    expect(actions()).toEqual(['open', 'copy', 'pin'])

    request.mockClear()
    await tap('port-pin-5173')
    expect(request).toHaveBeenCalledTimes(1)
    expect(JSON.parse(String(request.mock.calls[0]![1]?.body))).toMatchObject({ port: 5173, label: 'web' })
  })
})
