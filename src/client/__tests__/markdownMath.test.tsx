import { describe, expect, test } from 'bun:test'
import TestRenderer, { act } from 'react-test-renderer'
import MarkdownContent, {
  extractInlineCodeLatex,
  normalizeLatexDelimiters,
} from '../components/MarkdownContent'
import MarkdownDocumentContent from '../components/MarkdownDocumentContent'

function collectText(node: TestRenderer.ReactTestInstance): string {
  return node.children
    .map((child) => (typeof child === 'string' ? child : collectText(child)))
    .join('')
}

function findByClass(root: TestRenderer.ReactTestInstance, cls: string) {
  return root.findAll((node) => {
    const className = node.props?.className
    return typeof className === 'string' && className.split(/\s+/).includes(cls)
  })
}

describe('Markdown LaTeX rendering', () => {
  test('renders inline $...$ formulas via KaTeX without raw dollar delimiters', () => {
    const content = [
      '- **MOSFET / 三极管**：3.3V GPIO 驱动却看了 10V 下标的 $R_{DS(on)}$、$V_{GS(th)}$、$R_{\\theta JA}$、$h_{FE}$',
      '- **电阻**：实际功耗 $V^2/R$，保持电流 $I_{hold}(T_A)$',
    ].join('\n')

    let renderer!: TestRenderer.ReactTestRenderer
    act(() => {
      renderer = TestRenderer.create(<MarkdownContent content={content} />)
    })

    const katexNodes = findByClass(renderer.root, 'katex')
    expect(katexNodes.length).toBe(6)
    const renderedText = collectText(renderer.root)
    expect(renderedText).not.toContain('$R_{DS(on)}$')
    expect(renderedText).not.toContain('$V^2/R$')
    expect(renderedText).not.toContain('$I_{hold}(T_A)$')
  })

  test('renders display $$...$$ and LaTeX \\(...\\) / \\[...\\] delimiters while leaving code untouched', () => {
    const raw = [
      'Inline \\(R_{DS(on)}\\) and \\(I_{hold}(T_A)\\), literal `\\(not_math\\)` and `$raw$`.',
      '',
      '\\[ P = \\frac{V^2}{R} \\]',
      '',
      '```tex',
      '\\(code_block\\)',
      '```',
    ].join('\n')

    const normalized = normalizeLatexDelimiters(raw)
    expect(normalized).toContain('$R_{DS(on)}$')
    expect(normalized).toContain('$I_{hold}(T_A)$')
    expect(normalized).toContain('`\\(not_math\\)`')
    expect(normalized).toContain('`$raw$`')
    expect(normalized).toContain('\\(code_block\\)')

    let renderer!: TestRenderer.ReactTestRenderer
    act(() => {
      renderer = TestRenderer.create(<MarkdownContent content={raw} />)
    })

    expect(findByClass(renderer.root, 'katex').length).toBe(3)
    expect(findByClass(renderer.root, 'katex-display').length).toBe(1)
    expect(collectText(renderer.root)).toContain('\\(not_math\\)')
    expect(collectText(renderer.root)).toContain('$raw$')
    expect(collectText(renderer.root)).toContain('\\(code_block\\)')
  })

  test('renders KaTeX inside MarkdownDocumentContent after rehype-sanitize', () => {
    const content = '正向压降 $V_F$ 与反向漏电 $I_R$\n\n$$\nI_D = \\frac{V_{DS}}{R_{DS(on)}}\n$$'

    let renderer!: TestRenderer.ReactTestRenderer
    act(() => {
      renderer = TestRenderer.create(<MarkdownDocumentContent content={content} />)
    })

    expect(findByClass(renderer.root, 'katex').length).toBe(3)
    expect(findByClass(renderer.root, 'katex-display').length).toBe(1)
  })

  test('renders backtick-wrapped inline LaTeX formulas while keeping shell vars and plain code untouched', () => {
    expect(extractInlineCodeLatex('$R_{DS(on)}@V_{GS}=10\\text{V}$')).toBe(
      'R_{DS(on)}@V_{GS}=10\\text{V}'
    )
    expect(extractInlineCodeLatex('$C_L$')).toBe('C_L')
    expect(extractInlineCodeLatex('$V^2/R$')).toBe('V^2/R')
    expect(extractInlineCodeLatex('$HOME')).toBeNull()
    expect(extractInlineCodeLatex('$raw$')).toBeNull()
    expect(extractInlineCodeLatex('4.5V')).toBeNull()

    const content = [
      '- **MOSFET**：`$R_{DS(on)}@V_{GS}=10\\text{V}$` / `4.5V`、`$V_{GS(th)}$`、`$R_{\\theta JA}$`',
      '- **TVS**：`$V_{RWM}$`、`$V_{CL}@1\\text{A}$`、`$C_j$`，普通变量 `$HOME` 与 `$raw$`',
    ].join('\n')

    let renderer!: TestRenderer.ReactTestRenderer
    act(() => {
      renderer = TestRenderer.create(<MarkdownContent content={content} />)
    })

    const inlineMathSpans = findByClass(renderer.root, 'markdown-inline-math')
    expect(inlineMathSpans.length).toBe(6)
    for (const span of inlineMathSpans) {
      expect(String(span.props.dangerouslySetInnerHTML?.__html ?? '')).toContain('class="katex"')
    }
    const text = collectText(renderer.root)
    expect(text).toContain('4.5V')
    expect(text).toContain('$HOME')
    expect(text).toContain('$raw$')
  })

  test('handles malformed or incomplete streaming LaTeX without throwing', () => {
    const content = '流式输出中 $R_{DS(on)$ 和 $\\unknownMacro{x}$'

    let renderer!: TestRenderer.ReactTestRenderer
    expect(() => {
      act(() => {
        renderer = TestRenderer.create(<MarkdownContent content={content} />)
      })
    }).not.toThrow()
    expect(collectText(renderer.root)).toContain('流式输出中')
  })
})
