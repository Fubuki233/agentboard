/**
 * markdownTheme.ts - GitHub's Markdown styles (github-markdown-css, MIT) for the
 * file reader. The package switches light and dark by the OS setting; here each
 * variant is scoped to the app's own theme attribute instead, so the reader
 * follows the theme toggle.
 */
import light from 'github-markdown-css/github-markdown-light.css?inline'
import dark from 'github-markdown-css/github-markdown-dark.css?inline'

/**
 * Prefixes every top-level `.markdown-body` selector with the theme attribute.
 * Comments go first: each sheet opens with one right before its colour variables.
 */
export function scopeMarkdownCss(css: string, theme: 'light' | 'dark'): string {
  return css
    .replace(/\/\*[\s\S]*?\*\//g, '')
    .replace(/(^\s*|[{},]\s*)\.markdown-body/g, `$1[data-theme="${theme}"] .markdown-body`)
}

// The reader sits on the app's own surface, so GitHub's page background is
// dropped. Tailwind's base styles strip list markers, which GitHub's sheet
// assumes from the browser, so they are restored. Scoped like the sheet itself
// so these win over it.
const OVERRIDES = [
  '[data-theme] .markdown-body{background-color:transparent}',
  '[data-theme] .markdown-body ul{list-style:disc}',
  '[data-theme] .markdown-body ol{list-style:decimal}',
  '[data-theme] .markdown-body ul ul,[data-theme] .markdown-body ol ul{list-style:circle}',
  '[data-theme] .markdown-body ul ul ul{list-style:square}',
].join('\n')

let installed = false

export function installMarkdownTheme(): void {
  if (
    installed ||
    typeof document === 'undefined' ||
    typeof document.createElement !== 'function' ||
    !document.head
  ) {
    return
  }
  installed = true
  const style = document.createElement('style')
  style.dataset.markdownTheme = 'github'
  style.textContent = `${scopeMarkdownCss(String(light), 'light')}\n${scopeMarkdownCss(String(dark), 'dark')}\n${OVERRIDES}`
  document.head.appendChild(style)
}
