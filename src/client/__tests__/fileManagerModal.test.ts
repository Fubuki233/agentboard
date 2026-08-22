import { describe, expect, test } from 'bun:test'
import { createElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { formatFileSize } from '../components/FileManagerModal'
import FileManagerEntries from '../components/FileManagerEntries'

describe('file manager formatting', () => {
  test('formats byte sizes for the file table', () => {
    expect(formatFileSize(0)).toBe('0 B')
    expect(formatFileSize(1024)).toBe('1.0 KB')
    expect(formatFileSize(12 * 1024)).toBe('12 KB')
    expect(formatFileSize(3 * 1024 * 1024)).toBe('3.0 MB')
  })

  test('renders a mobile list without a forced table width and keeps downloads available', () => {
    const html = renderToStaticMarkup(createElement(FileManagerEntries, {
      entries: [{
          name: 'report.txt',
          path: '/project/report.txt',
          kind: 'file',
          size: 12,
          modifiedAt: '2026-08-22T00:00:00.000Z',
          hidden: false,
      }],
      sessionId: 'session-1',
      systemUser: 'tester',
      onOpenDirectory: () => {},
      onRename: () => {},
      onDelete: () => {},
    }))

    expect(html).toContain('data-testid="mobile-file-list"')
    expect(html).toContain('download="report.txt"')
    expect(html).not.toContain('min-w-[620px]')
  })
})
