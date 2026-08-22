import { describe, expect, test } from 'bun:test'
import { detectFilePaths, normalizeDetectedFilePath } from '../lib/filePathDetection'
import { describeFilePreview, isMarkdownFileName } from '@shared/filePreview'

describe('file path detection', () => {
  test('detects project file paths and removes source locations and sentence punctuation', () => {
    expect(detectFilePaths('Changed /project/src/App.tsx:42:7, then ./README.md.')).toEqual([
      {
        display: '/project/src/App.tsx:42:7',
        path: '/project/src/App.tsx',
        start: 8,
        end: 33,
      },
      {
        display: './README.md',
        path: './README.md',
        start: 40,
        end: 51,
      },
    ])
  })

  test('detects bare relative paths but ignores paths inside web URLs', () => {
    expect(detectFilePaths('See src/server/fileManager.ts, README.md and https://example.com/file.ts')).toEqual([
      {
        display: 'src/server/fileManager.ts',
        path: 'src/server/fileManager.ts',
        start: 4,
        end: 29,
      },
      {
        display: 'README.md',
        path: 'README.md',
        start: 31,
        end: 40,
      },
    ])
  })

  test('normalizes markdown punctuation around a file path', () => {
    expect(normalizeDetectedFilePath('/project/report.pdf:12)')).toBe('/project/report.pdf')
  })

  test('classifies previewable files without allowing active SVG or HTML content', () => {
    expect(describeFilePreview('photo.webp')).toEqual({ kind: 'image', contentType: 'image/webp' })
    expect(describeFilePreview('report.pdf').kind).toBe('pdf')
    expect(describeFilePreview('page.html')).toEqual({ kind: 'text', contentType: 'text/plain; charset=utf-8' })
    expect(describeFilePreview('image.svg').kind).toBe('unsupported')
  })

  test('recognizes Markdown document extensions for reader mode', () => {
    expect(isMarkdownFileName('README.md')).toBe(true)
    expect(isMarkdownFileName('/project/guide.markdown')).toBe(true)
    expect(isMarkdownFileName('component.mdx')).toBe(true)
    expect(isMarkdownFileName('notes.txt')).toBe(false)
    expect(describeFilePreview('guide.markdown').kind).toBe('text')
  })
})
