import { describe, expect, test } from 'bun:test'
import { resolveAppBasePath } from '../lib/basePath'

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
