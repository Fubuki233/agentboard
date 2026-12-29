import { afterAll, beforeAll, describe, expect, test } from 'bun:test'
import TestRenderer, { act } from 'react-test-renderer'

await import('../i18n/index')
const { default: i18n } = await import('i18next')
const { PortsPanelContent } = await import('../components/PortsPanel')
const { usePortForwardStore } = await import('../stores/portForwardStore')

beforeAll(async () => {
  await i18n.changeLanguage('en')
  // Already loaded, so the panel does not fetch.
  usePortForwardStore.setState({ hasLoaded: true, loading: false, error: null })
})
afterAll(() => usePortForwardStore.getState().reset())

describe('PortsPanelContent', () => {
  test('has exactly one refresh button', () => {
    let renderer!: TestRenderer.ReactTestRenderer
    act(() => {
      renderer = TestRenderer.create(<PortsPanelContent canEmbedPreview={false} />)
    })
    const refresh = renderer.root.findAll(
      (node) => node.type === 'button' && node.props['aria-label'] === i18n.t('ports.refresh')
    )
    expect(refresh).toHaveLength(1)
    act(() => renderer.unmount())
  })
})
