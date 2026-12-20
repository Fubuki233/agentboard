import { describe, expect, test } from 'bun:test'
import { createElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { formatFileSize } from '../components/FileManagerModal'
import FilePreviewModal, { resolveMarkdownAssetPath } from '../components/FilePreviewModal'
import MarkdownDocumentContent from '../components/MarkdownDocumentContent'
import {
  highlightMarkdownCode,
  highlightSourceCode,
} from '../lib/markdownHighlight'

describe('file manager formatting', () => {
  test('formats byte sizes for the file table', () => {
    expect(formatFileSize(0)).toBe('0 B')
    expect(formatFileSize(1024)).toBe('1.0 KB')
    expect(formatFileSize(12 * 1024)).toBe('12 KB')
    expect(formatFileSize(3 * 1024 * 1024)).toBe('3.0 MB')
  })

  test('keeps download available when a detected file type cannot be previewed', () => {
    const html = renderToStaticMarkup(createElement(FilePreviewModal, {
      sessionId: 'session-1',
      systemUser: 'tester',
      path: '/project/archive.zip',
      onClose: () => {},
    }))

    expect(html).toContain('data-testid="file-preview-modal"')
    expect(html).toContain('Preview is not available for this file type')
    expect(html).toContain('download="archive.zip"')
    expect(html).toContain('/api/files/download?')
  })

  test('shows the requested path in an editable field only when navigation is wired', () => {
    const readOnly = renderToStaticMarkup(createElement(FilePreviewModal, {
      sessionId: 'session-1',
      systemUser: 'tester',
      path: '/project/src/App.tsx',
      line: 12,
      column: 3,
      onClose: () => {},
    }))
    expect(readOnly).toContain('data-testid="resolved-file-path"')
    expect(readOnly).toContain('value="/project/src/App.tsx:12:3"')
    expect(readOnly).toMatch(/<input[^>]*readonly=""[^>]*data-testid="resolved-file-path"/)

    const editable = renderToStaticMarkup(createElement(FilePreviewModal, {
      sessionId: 'session-1',
      systemUser: 'tester',
      path: '/project/src/App.tsx',
      onClose: () => {},
      onOpenPath: () => {},
    }))
    expect(editable).not.toMatch(/<input[^>]*readonly=""[^>]*data-testid="resolved-file-path"/)
  })

  test('renders Markdown documents as a readable GFM document', () => {
    const html = renderToStaticMarkup(createElement(MarkdownDocumentContent, {
      content: '# Guide\n\nSome **bold** text.\n\n| Name | Value |\n| --- | --- |\n| A | 1 |\n\n<img src="assets/demo.png" alt="Demo" onerror="alert(1)" />\n\n```js\nconst answer = 42\n```',
      onImageOpen: () => {},
    }))

    expect(html).toContain('<h1')
    expect(html).toContain('<strong')
    expect(html).toContain('<table')
    expect(html).toContain('aria-label="Demo"')
    expect(html).not.toContain('**bold**')
    expect(html).not.toContain('onerror')
  })

  test('highlights fenced code without trusting source markup', () => {
    const highlighted = highlightMarkdownCode('const answer = 42', 'language-js')
    expect(highlighted?.language).toBe('javascript')
    expect(highlighted?.html).toContain('hljs-keyword')
    expect(highlighted?.html).toContain('hljs-number')

    const html = highlightMarkdownCode('<script>alert(1)</script>', 'language-html')?.html ?? ''
    expect(html).not.toContain('<script>')
    expect(html).toContain('&lt;')

    const autoDetected = highlightMarkdownCode(
      'function answer() {\n  return 42\n}',
      undefined,
      true
    )
    expect(autoDetected?.html).toContain('hljs-keyword')

    const diff = highlightSourceCode(
      '@@ -1 +1 @@\n-old value\n+new value',
      'diff'
    )
    expect(diff?.html).toContain('hljs-deletion')
    expect(diff?.html).toContain('hljs-addition')
  })

  test('resolves local Markdown images without allowing external image requests', () => {
    expect(resolveMarkdownAssetPath('/project/docs/guide.md', '../images/demo.png'))
      .toBe('/project/images/demo.png')
    expect(resolveMarkdownAssetPath('/project/README.md', 'assets/hero%20image.png'))
      .toBe('/project/assets/hero image.png')
    expect(resolveMarkdownAssetPath('/project/README.md', 'file:///home/zyh/pic.jpg'))
      .toBe('/home/zyh/pic.jpg')
    expect(resolveMarkdownAssetPath('/project/README.md', 'https://example.com/badge.svg'))
      .toBeNull()
    expect(resolveMarkdownAssetPath('/project/README.md', 'data:image/png;base64,abc'))
      .toBeNull()
  })

  test('renders Antigravity carousel blocks, file:// images, remote images, and GitHub alerts', () => {
    const md = [
      '````carousel',
      '![方案 A](/home/zyh/a.jpg)',
      '<!-- slide -->',
      '![方案 B](file:///home/zyh/b.jpg)',
      '````',
      '',
      '![Remote](https://example.com/pic.png)',
      '',
      '> [!WARNING]',
      '> Watch out for this.',
    ].join('\n')

    const html = renderToStaticMarkup(createElement(MarkdownDocumentContent, {
      content: md,
      resolveImageUrl: (src) => {
        const asset = resolveMarkdownAssetPath('/home/zyh/doc.md', src)
        return asset ? `/api/files/preview?path=${encodeURIComponent(asset)}` : null
      },
      onImageOpen: () => {},
    }))

    expect(html).toContain('data-testid="markdown-carousel"')
    expect(html).toContain('/api/files/preview?path=%2Fhome%2Fzyh%2Fa.jpg')
    expect(html).toContain('<figcaption')
    expect(html).toContain('1 / 2')
    expect(html).toContain('https://example.com/pic.png')
    expect(html).toContain('data-alert="warning"')
    expect(html).toContain('Watch out for this.')
  })
})
