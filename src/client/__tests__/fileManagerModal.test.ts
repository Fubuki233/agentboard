import { describe, expect, test } from 'bun:test'
import { createElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { formatFileSize } from '../components/FileManagerModal'
import FileManagerEntries from '../components/FileManagerEntries'
import FilePreviewModal from '../components/FilePreviewModal'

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
      onPreview: () => {},
      onRename: () => {},
      onDelete: () => {},
    }))

    expect(html).toContain('data-testid="mobile-file-list"')
    expect(html).toContain('aria-label="Preview report.txt"')
    expect(html).toContain('download="report.txt"')
    expect(html).not.toContain('min-w-[620px]')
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
})
