import { describe, expect, test } from 'bun:test'
import { resolveAppBasePath, resolveAppPath } from '../lib/basePath'

describe('resolveAppBasePath', () => {
  test('keeps a root deployment at the origin root', () => {
    expect(resolveAppBasePath('./', 'https://agentboard.example/')).toBe('')
  })

  test('discovers a reverse-proxy prefix from a relative build', () => {
    expect(
      resolveAppBasePath('./', 'https://gateway.example/agentboard/')
    ).toBe('/agentboard')
  })

  test('uses an explicitly configured build prefix', () => {
    expect(
      resolveAppBasePath('/agentboard/', 'https://gateway.example/anything/')
    ).toBe('/agentboard')
  })
})

describe('resolveAppPath', () => {
  test('adds a reverse-proxy prefix exactly once', () => {
    expect(resolveAppPath('/agentboard', '/api/files/resolve'))
      .toBe('/agentboard/api/files/resolve')
    expect(resolveAppPath('/agentboard', '/agentboard/api/files/resolve'))
      .toBe('/agentboard/api/files/resolve')
  })

  test('leaves external and relative URLs unchanged', () => {
    expect(resolveAppPath('/agentboard', 'https://example.com/file')).toBe('https://example.com/file')
    expect(resolveAppPath('/agentboard', './file')).toBe('./file')
    expect(resolveAppPath('/agentboard', '//cdn.example.com/file')).toBe('//cdn.example.com/file')
  })
})
