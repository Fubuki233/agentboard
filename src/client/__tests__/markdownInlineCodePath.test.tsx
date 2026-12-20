// Inline code holding a file path opens the file; other inline code stays plain.
import { describe, expect, test } from 'bun:test'
import TestRenderer, { act } from 'react-test-renderer'
import MarkdownContent, { inlineCodeFileRef } from '../components/MarkdownContent'

describe('inlineCodeFileRef', () => {
  test('accepts a single path with a directory, keeping the line', () => {
    expect(inlineCodeFileRef('.agents/dev-qa-loop/hs-multilayer/plan.md')).toEqual({
      path: '.agents/dev-qa-loop/hs-multilayer/plan.md',
    })
    expect(inlineCodeFileRef('pcbagent/v3/design.py:910')).toEqual({ path: 'pcbagent/v3/design.py', line: 910 })
    expect(inlineCodeFileRef('/home/zyh/notes.md')).toEqual({ path: '/home/zyh/notes.md' })
  })

  test('rejects bare names, URLs, code and several paths', () => {
    expect(inlineCodeFileRef('cli.py')).toBeNull()
    expect(inlineCodeFileRef('http://gf.61.com/play.shtml')).toBeNull()
    expect(inlineCodeFileRef('<base href="http://x/y/">')).toBeNull()
    expect(inlineCodeFileRef('diff_pair')).toBeNull()
    expect(inlineCodeFileRef('and/or')).toBeNull()
    expect(inlineCodeFileRef('src/a.ts 和 src/b.ts')).toBeNull()
  })
})

describe('MarkdownContent inline code paths', () => {
  const render = (content: string, onFileOpen?: (path: string, line?: number) => void) => {
    let renderer!: TestRenderer.ReactTestRenderer
    act(() => {
      renderer = TestRenderer.create(<MarkdownContent content={content} onFileOpen={onFileOpen} />)
    })
    return renderer
  }

  test('clicking a path opens it with its line', () => {
    const opened: Array<{ path: string; line?: number }> = []
    const renderer = render('见 `pcbagent/v3/design.py:910` 和 `cli.py`', (path, line) => opened.push({ path, line }))
    const links = renderer.root.findAll((node) => node.type === 'code' && node.props.role === 'link')
    expect(links).toHaveLength(1)
    act(() => {
      links[0]!.props.onClick({ preventDefault: () => {}, stopPropagation: () => {} })
    })
    expect(opened).toEqual([{ path: 'pcbagent/v3/design.py', line: 910 }])
  })

  test('Enter opens the path from the keyboard', () => {
    const opened: string[] = []
    const renderer = render('`.agents/plan/x.md`', (path) => opened.push(path))
    const link = renderer.root.find((node) => node.type === 'code' && node.props.role === 'link')
    act(() => {
      link.props.onKeyDown({ key: 'Enter', preventDefault: () => {}, stopPropagation: () => {} })
    })
    expect(opened).toEqual(['.agents/plan/x.md'])
  })

  test('without a file opener paths render as plain code', () => {
    const renderer = render('`src/a.ts`')
    expect(renderer.root.findAll((node) => node.type === 'code' && node.props.role === 'link')).toHaveLength(0)
  })
})
