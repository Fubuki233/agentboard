// Bold text that ends in full-width punctuation must still close when Chinese text follows directly.
import { describe, expect, test } from 'bun:test'
import TestRenderer, { act } from 'react-test-renderer'
import MarkdownContent from '../components/MarkdownContent'
import MarkdownDocumentContent from '../components/MarkdownDocumentContent'

function collectText(node: TestRenderer.ReactTestInstance): string {
  return node.children
    .map((child) => (typeof child === 'string' ? child : collectText(child)))
    .join('')
}

const content = [
  '1. **标准缩短：**只留你定的三种情况和“极端情况不算”。',
  '2. 先看**“退回前单独复核”**再说。',
].join('\n')

describe('Markdown emphasis next to Chinese punctuation', () => {
  for (const [name, Component] of [
    ['chat', MarkdownContent],
    ['document', MarkdownDocumentContent],
  ] as const) {
    test(`renders bold in ${name} markdown`, () => {
      let renderer!: TestRenderer.ReactTestRenderer
      act(() => {
        renderer = TestRenderer.create(<Component content={content} />)
      })
      const bold = renderer.root.findAll((node) => node.type === 'strong').map(collectText)
      expect(bold).toEqual(['标准缩短：', '“退回前单独复核”'])
      expect(collectText(renderer.root)).not.toContain('**')
    })
  }
})
