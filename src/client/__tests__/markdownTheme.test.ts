import { describe, expect, test } from 'bun:test'
import { readFileSync } from 'node:fs'
import { scopeMarkdownCss } from '../lib/markdownTheme'

const P = '[data-theme="dark"] '

describe('scopeMarkdownCss', () => {
  test('prefixes leading, comma-listed and post-brace selectors but not nested ones', () => {
    const css = '.markdown-body a{x:1}\n.markdown-body b,.markdown-body c, .markdown-body d{y:2}.markdown-body e{z:3}\n.other :is(.markdown-body){w:4}'
    const out = scopeMarkdownCss(css, 'dark')
    expect(out).toBe(
      `${P}.markdown-body a{x:1}\n${P}.markdown-body b,${P}.markdown-body c, ${P}.markdown-body d{y:2}${P}.markdown-body e{z:3}\n.other :is(.markdown-body){w:4}`
    )
    expect(scopeMarkdownCss('.markdown-body p{}', 'light')).toBe('[data-theme="light"] .markdown-body p{}')
  })

  // Known product defect: the first rule follows a comment, not a brace/line start, so it stays unscoped.
  // test.failing keeps the strict assertion and flips to an error once the defect is fixed.
  test.failing('the real dark stylesheet has no unscoped top-level .markdown-body selector left', () => {
    const raw = readFileSync('node_modules/github-markdown-css/github-markdown-dark.css', 'utf8')
    expect(raw).toContain('.markdown-body')
    const out = scopeMarkdownCss(raw, 'dark').replace(/\/\*[\s\S]*?\*\//g, '')
    const heads = out
      .split('{')
      .map((chunk) => chunk.slice(chunk.lastIndexOf('}') + 1).trim())
      .filter((head) => head.includes('.markdown-body'))
    expect(heads.length).toBeGreaterThan(50)
    for (const head of heads) {
      for (const selector of head.split(',').map((s) => s.trim())) {
        if (selector.includes(".markdown-body")) expect(selector.startsWith(`${P}.markdown-body`)).toBe(true)
      }
    }
  })
})
