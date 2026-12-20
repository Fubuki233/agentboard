import { describe, expect, test } from 'bun:test'
import TestRenderer, { act } from 'react-test-renderer'
import MarkdownContent, { extractFencedCodeSource } from '../components/MarkdownContent'

const flushUpdates = () => new Promise((resolve) => setTimeout(resolve, 60))

describe('extractFencedCodeSource', () => {
  test('extracts mermaid and carousel fenced code sources and ignores other languages', () => {
    const mermaidEl = <code className="language-mermaid">{'graph TD\nA-->B'}</code>
    const carouselEl = <code className="hljs language-carousel">{'Slide 1\n<!-- slide -->\nSlide 2'}</code>
    const tsEl = <code className="language-typescript">{'const x = 1'}</code>

    expect(extractFencedCodeSource(mermaidEl, 'mermaid')).toBe('graph TD\nA-->B')
    expect(extractFencedCodeSource(carouselEl, 'carousel')).toBe('Slide 1\n<!-- slide -->\nSlide 2')
    expect(extractFencedCodeSource(tsEl, 'mermaid')).toBeNull()
    expect(extractFencedCodeSource(tsEl, 'carousel')).toBeNull()
    expect(extractFencedCodeSource([mermaidEl, tsEl], 'mermaid')).toBeNull()
    expect(extractFencedCodeSource('plain text', 'mermaid')).toBeNull()
  })
})

describe('MarkdownContent mermaid rendering', () => {
  const sampleMarkdown = [
    '```mermaid',
    'flowchart LR',
    '  Start --> Done',
    '```',
    '',
    '```ts',
    'const answer = 42',
    '```',
  ].join('\n')

  test('renders markdown-mermaid and preserves pre>code for compact variant', async () => {
    let renderer!: TestRenderer.ReactTestRenderer
    await act(async () => {
      renderer = TestRenderer.create(
        <MarkdownContent content={sampleMarkdown} variant="compact" />
      )
      await flushUpdates()
    })

    const mermaidBlocks = renderer.root.findAllByProps({ 'data-testid': 'markdown-mermaid' })
    expect(mermaidBlocks).toHaveLength(1)

    const preElements = renderer.root.findAllByType('pre')
    const regularPre = preElements.filter(
      (pre) =>
        pre.findAllByType('code').some((code) => {
          const cls = String(code.props.className || '')
          return cls.includes('language-ts') || cls.includes('language-typescript')
        })
    )
    expect(regularPre).toHaveLength(1)

    act(() => {
      renderer.unmount()
    })
  })

  test('renders markdown-mermaid and preserves pre>code for document variant', async () => {
    let renderer!: TestRenderer.ReactTestRenderer
    await act(async () => {
      renderer = TestRenderer.create(
        <MarkdownContent content={sampleMarkdown} variant="document" />
      )
      await flushUpdates()
    })

    const mermaidBlocks = renderer.root.findAllByProps({ 'data-testid': 'markdown-mermaid' })
    expect(mermaidBlocks).toHaveLength(1)

    const preElements = renderer.root.findAllByType('pre')
    const regularPre = preElements.filter(
      (pre) =>
        pre.findAllByType('code').some((code) => {
          const cls = String(code.props.className || '')
          return cls.includes('language-ts') || cls.includes('language-typescript')
        })
    )
    expect(regularPre).toHaveLength(1)

    act(() => {
      renderer.unmount()
    })
  })

  test('does not unmount MarkdownMermaid when parent re-renders with new inline callbacks', async () => {
    let renderer!: TestRenderer.ReactTestRenderer
    await act(async () => {
      renderer = TestRenderer.create(
        <MarkdownContent
          content={sampleMarkdown}
          variant="compact"
          onFileOpen={() => {}}
        />
      )
      await flushUpdates()
    })

    // Toggle diagram into source view — if a parent re-render unmounted/remounted
    // MarkdownMermaid, this internal state would reset back to diagram view.
    const toggleBtn = renderer.root.findAll(
      (node) => node.type === 'button' && node.children.includes('源码')
    )[0]!
    act(() => {
      toggleBtn.props.onClick()
    })
    expect(
      renderer.root.findAll((node) => node.type === 'button' && node.children.includes('图表'))
    ).toHaveLength(1)

    // Re-render parent with fresh inline callback references (simulating scroll/store ticks)
    await act(async () => {
      renderer.update(
        <MarkdownContent
          content={sampleMarkdown}
          variant="compact"
          onFileOpen={() => {}}
          onImageOpen={() => {}}
          resolveImageUrl={(src) => src}
        />
      )
      await flushUpdates()
    })

    // Component instance stayed mounted: toggle button is still in source view ("图表")
    expect(
      renderer.root.findAll((node) => node.type === 'button' && node.children.includes('图表'))
    ).toHaveLength(1)

    act(() => {
      renderer.unmount()
    })
  })
})
