import { afterEach, beforeAll, beforeEach, describe, expect, mock, test } from 'bun:test'
import TestRenderer, { act } from 'react-test-renderer'

mock.module('../components/MonacoFilePreview', () => ({
  default: ({ value, filePath, line }: { value: string; filePath: string; line?: number }) => (
    <pre data-testid="mock-monaco" data-path={filePath} data-line={line}>{value}</pre>
  ),
}))

await import('../i18n/index')
const { default: i18n } = await import('i18next')
const { default: FilePreviewContent, htmlRenderUrl } = await import('../components/FilePreviewContent')

const originalFetch = globalThis.fetch

beforeAll(async () => {
  await i18n.changeLanguage('en')
})

beforeEach(() => {
  globalThis.fetch = (async (input: RequestInfo | URL) => {
    const url = String(input)
    if (url.includes('/api/files/resolve')) {
      const parsed = new URL(url, 'http://localhost')
      const filePath = parsed.searchParams.get('path') || '/work/slides/index.html'
      const name = filePath.split('/').at(-1) || 'index.html'
      return new Response(JSON.stringify({ path: filePath, name, type: 'file' }), {
        status: 200,
        headers: { 'Content-Type': 'application/json' },
      })
    }
    return new Response('<!doctype html><h1>Slide</h1>', {
      status: 200,
      headers: { 'Content-Type': 'text/plain; charset=utf-8' },
    })
  }) as unknown as typeof fetch
})

afterEach(() => {
  globalThis.fetch = originalFetch
})

describe('htmlRenderUrl', () => {
  test('encodes sessionId, systemUser (including empty), and Unicode/space path segments', () => {
    expect(htmlRenderUrl('agentboard:1', 'zyh', '/home/zyh/演示 deck/index.html')).toBe(
      '/api/files/render/session=agentboard%3A1/user=zyh/home/zyh/%E6%BC%94%E7%A4%BA%20deck/index.html'
    )
    expect(htmlRenderUrl('s1', '', '/work/index.htm')).toBe(
      '/api/files/render/session=s1/user=/work/index.htm'
    )
  })
})

describe('FilePreviewContent HTML rendering', () => {
  test('renders HTML files in an interactive iframe by default and toggles to source view', async () => {
    let renderer!: TestRenderer.ReactTestRenderer
    await act(async () => {
      renderer = TestRenderer.create(
        <FilePreviewContent
          sessionId="s1"
          systemUser="zyh"
          path="/work/slides/index.html"
        />
      )
      await Promise.resolve()
    })

    const iframe = renderer.root.findByProps({ 'data-testid': 'html-preview-frame' })
    expect(iframe.props.src).toBe('/api/files/render/session=s1/user=zyh/work/slides/index.html')
    expect(iframe.props.sandbox).toContain('allow-scripts')
    expect(iframe.props.sandbox).toContain('allow-same-origin')
    expect(iframe.props.sandbox).toContain('allow-popups')
    expect(iframe.props.allow).toContain('autoplay')
    expect(iframe.props.allow).toContain('fullscreen')
    expect(iframe.props.allowFullScreen).toBe(true)

    const openInNewTab = renderer.root.findByProps({ 'data-testid': 'html-open-new-tab' })
    expect(openInNewTab.props.href).toBe('/api/files/render/session=s1/user=zyh/work/slides/index.html')
    expect(openInNewTab.props.target).toBe('_blank')

    const sourceButton = renderer.root.findAll(
      (node) => node.type === 'button' && node.children.includes('Source')
    )[0]!
    await act(async () => {
      sourceButton.props.onClick()
      await Promise.resolve()
    })

    expect(renderer.root.findAllByProps({ 'data-testid': 'html-preview-frame' })).toHaveLength(0)

    act(() => {
      renderer.unmount()
    })
  })

  test('defaults to source view when a line number is provided for an HTML file', async () => {
    let renderer!: TestRenderer.ReactTestRenderer
    await act(async () => {
      renderer = TestRenderer.create(
        <FilePreviewContent
          sessionId="s1"
          systemUser="zyh"
          path="/work/slides/index.html"
          line={12}
        />
      )
      await Promise.resolve()
    })

    expect(renderer.root.findAllByProps({ 'data-testid': 'html-preview-frame' })).toHaveLength(0)

    act(() => {
      renderer.unmount()
    })
  })
})
