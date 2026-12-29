import { beforeAll, describe, expect, mock, test } from 'bun:test'
import TestRenderer, { act } from 'react-test-renderer'

await import('../i18n/index')
const { default: i18n } = await import('i18next')
const { FileTabActions } = await import('../components/FilePreviewActions')
const { default: FileActionsSlot, useFileActionsSlot } = await import('../components/FileActionsSlot')

beforeAll(async () => {
  await i18n.changeLanguage('en')
})

const event = () => {
  const listeners = new Set<() => void>()
  return {
    subscribe: (listener: () => void) => {
      listeners.add(listener)
      return { dispose: () => void listeners.delete(listener) }
    },
    fire: () => listeners.forEach((listener) => listener()),
  }
}

describe('a file tab in the tab bar', () => {
  test('uses the slot of its own group, and none while another tab is on show', () => {
    const visibility = event()
    const moved = event()
    const api = {
      group: { id: 'left' },
      isVisible: true,
      onDidVisibilityChange: visibility.subscribe,
      onDidGroupChange: moved.subscribe,
    }
    let slot: unknown
    const Panel = () => {
      slot = useFileActionsSlot(api as unknown as Parameters<typeof useFileActionsSlot>[0])
      return null
    }
    let renderer!: TestRenderer.ReactTestRenderer
    act(() => {
      renderer = TestRenderer.create(
        <>
          <FileActionsSlot group={{ id: 'left' }} />
          <FileActionsSlot group={{ id: 'right' }} />
          <Panel />
        </>,
        { createNodeMock: () => ({ slotNumber: ++created }) }
      )
    })
    expect(slot).toEqual({ slotNumber: 1 })

    act(() => {
      api.group = { id: 'right' }
      moved.fire()
    })
    expect(slot).toEqual({ slotNumber: 2 })

    act(() => {
      api.isVisible = false
      visibility.fire()
    })
    expect(slot).toBeNull()
    act(() => renderer.unmount())
  })

  test('offers the other view, and reloading only where there is a page to reload', () => {
    const onChange = mock((_isSource: boolean) => {})
    const render = (view: Parameters<typeof FileTabActions>[0]['view']) => {
      let renderer!: TestRenderer.ReactTestRenderer
      act(() => {
        renderer = TestRenderer.create(
          <FileTabActions name="a.html" downloadUrl="/download" onDownload={() => {}} view={view} />
        )
      })
      return renderer.root
    }
    const page = render({ kind: 'html', isSource: false, onChange, pageUrl: '/page', onReload: () => {} })
    expect(page.findAllByProps({ 'data-testid': 'file-reload' }, { deep: false })).toHaveLength(1)
    const toSource = page.findByProps({ 'data-testid': 'file-view-switch' })
    expect(toSource.props['aria-label']).toBe('Source')
    act(() => toSource.props.onClick())
    expect(onChange).toHaveBeenLastCalledWith(true)

    const source = render({ kind: 'markdown', isSource: true, onChange })
    expect(source.findAllByProps({ 'data-testid': 'file-reload' }, { deep: false })).toHaveLength(0)
    act(() => source.findByProps({ 'data-testid': 'file-view-switch' }).props.onClick())
    expect(onChange).toHaveBeenLastCalledWith(false)

    const plain = render(null)
    expect(plain.findAllByProps({ 'data-testid': 'file-view-switch' }, { deep: false })).toHaveLength(0)
    expect(plain.findByType('a').props.href).toBe('/download')
  })
})

let created = 0
