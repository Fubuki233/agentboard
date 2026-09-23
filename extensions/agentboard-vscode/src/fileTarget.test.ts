import { describe, expect, test } from 'bun:test'
import { parseFileTarget } from './fileTarget'

describe('parseFileTarget', () => {
  test('resolves relative paths against the selected Agentboard project', () => {
    expect(parseFileTarget('src/client/App.tsx:42:7', '/workspace/agentboard')).toEqual({
      path: '/workspace/agentboard/src/client/App.tsx',
      line: 42,
      column: 7,
    })
  })

  test('keeps absolute paths and parenthesized locations', () => {
    expect(parseFileTarget('/tmp/project/README.md(8,3)', '/workspace/agentboard')).toEqual({
      path: '/tmp/project/README.md',
      line: 8,
      column: 3,
    })
  })
})
