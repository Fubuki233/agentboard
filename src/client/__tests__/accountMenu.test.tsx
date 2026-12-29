import { afterAll, afterEach, beforeAll, describe, expect, mock, test } from 'bun:test'
import TestRenderer, { act, type ReactTestInstance } from 'react-test-renderer'
import type { AccountMenuProps } from '../components/AccountMenu'

await import('../i18n/index')
const { default: i18n } = await import('i18next')
const { default: AccountMenu } = await import('../components/AccountMenu')

const globalScope = globalThis as unknown as Record<string, unknown>
const originals = ['window', 'document', 'navigator'].map(
  (name) => [name, Object.getOwnPropertyDescriptor(globalThis, name)] as const
)
const writeText = mock(async (_text: string) => {})
const mounted: TestRenderer.ReactTestRenderer[] = []

function define(name: string, value: unknown) {
  Object.defineProperty(globalThis, name, { configurable: true, writable: true, value })
}

beforeAll(async () => {
  await i18n.changeLanguage('en')
  define('window', { location: { port: '4040' } })
  define('document', { addEventListener: () => {}, removeEventListener: () => {} })
  define('navigator', { clipboard: { writeText } })
})
afterEach(() => {
  for (const renderer of mounted.splice(0)) act(() => renderer.unmount())
})
afterAll(() => {
  for (const [name, descriptor] of originals) {
    if (descriptor) Object.defineProperty(globalThis, name, descriptor)
    else delete globalScope[name]
  }
})

function render(props: Partial<AccountMenuProps> = {}) {
  let renderer!: TestRenderer.ReactTestRenderer
  act(() => {
    renderer = TestRenderer.create(
      <AccountMenu connectionStatus="connected" userName="operator" tailscaleIp={null} {...props} />
    )
  })
  mounted.push(renderer)
  return renderer.root
}

const find = (root: ReactTestInstance, testId: string) =>
  root.findAll((node) => typeof node.type === 'string' && node.props['data-testid'] === testId)

const open = (root: ReactTestInstance) => act(() => find(root, 'account-menu-button')[0]!.props.onClick())

function textOf(node: ReactTestInstance): string {
  return node.children.map((child) => (typeof child === 'string' ? child : textOf(child))).join('')
}

describe('AccountMenu', () => {
  test('opens on click and shows the name, connection text and slot', () => {
    const root = render({ slotName: 'slot-2' })
    expect(find(root, 'account-menu')).toHaveLength(0)
    open(root)
    const text = textOf(find(root, 'account-menu')[0]!)
    expect(text).toContain('operator')
    expect(text).toContain('Connected')
    expect(text).toContain('slot-2')
  })

  test('the connection dot and text follow a lost connection', () => {
    const root = render({ connectionStatus: 'disconnected' })
    const button = find(root, 'account-menu-button')[0]!
    expect(button.props['aria-label']).toBe('operator, Disconnected')
    expect(button.findAll((node) => String(node.props.className).includes('bg-danger'))).toHaveLength(1)
  })

  test('the slot row calls onSwitchSlot', () => {
    const onSwitchSlot = mock(() => {})
    const root = render({ slotName: 'slot-2', onSwitchSlot })
    open(root)
    act(() => find(root, 'account-switch-slot')[0]!.props.onClick())
    expect(onSwitchSlot).toHaveBeenCalledTimes(1)
  })

  test('the Tailscale row copies the remote access address', () => {
    const root = render({ tailscaleIp: '100.64.1.2' })
    open(root)
    const row = find(root, 'account-copy-tailscale')[0]!
    expect(textOf(row)).toContain('100.64.1.2')
    act(() => row.props.onClick())
    expect(writeText).toHaveBeenCalledWith('http://100.64.1.2:4040')
  })

  test('sign out calls onSignOut', () => {
    const onSignOut = mock(() => {})
    const root = render({ onSignOut })
    open(root)
    act(() => find(root, 'account-sign-out')[0]!.props.onClick())
    expect(onSignOut).toHaveBeenCalledTimes(1)
  })

  test('rows without data are absent', () => {
    const root = render()
    open(root)
    expect(find(root, 'account-switch-slot')).toHaveLength(0)
    expect(find(root, 'account-copy-tailscale')).toHaveLength(0)
    expect(find(root, 'account-sign-out')).toHaveLength(0)
  })
})
