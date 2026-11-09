import { describe, expect, test } from 'bun:test'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'

/**
 * Regression guard. Raising a pane with z-index or position above Dockview's overlay
 * hid its terminal for the length of the animation. Pane animation rules must only
 * animate box-shadow and similar paint properties.
 */
const CSS_PATH = join(import.meta.dir, '../styles/index.css')
const PANE_CLASSES = ['ab-pane-flash', 'ab-pane-done-pulse', 'ab-pane-done-once']

function stripComments(css: string): string {
  return css.replace(/\/\*[\s\S]*?\*\//g, '')
}

/** Innermost `selector { body }` blocks; @media wrappers are skipped, their rules are still found. */
function ruleBlocks(css: string): Array<{ selector: string; body: string }> {
  const blocks: Array<{ selector: string; body: string }> = []
  const pattern = /([^{}]+)\{([^{}]*)\}/g
  for (const match of css.matchAll(pattern)) {
    const selector = match[1]!.trim().replace(/^@[^;{]*\{/, '').trim()
    blocks.push({ selector, body: match[2]! })
  }
  return blocks
}

function selectsClass(selector: string, name: string): boolean {
  return new RegExp(`\\.${name}(?![\\w-])`).test(selector)
}

describe('pane animation CSS', () => {
  const css = stripComments(readFileSync(CSS_PATH, 'utf8'))
  const blocks = ruleBlocks(css)

  test.each(PANE_CLASSES)('%s has rules in index.css', (name) => {
    expect(blocks.some((block) => selectsClass(block.selector, name))).toBe(true)
  })

  test.each(PANE_CLASSES)('%s rules do not set z-index or position', (name) => {
    const offending = blocks
      .filter((block) => selectsClass(block.selector, name))
      .filter((block) => /(^|[;\s])z-index\s*:/.test(block.body) || /(^|[;\s])position\s*:/.test(block.body))
      .map((block) => block.selector)
    expect(offending).toEqual([])
  })
})
