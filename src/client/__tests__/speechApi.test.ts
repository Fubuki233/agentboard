import { afterEach, describe, expect, test } from 'bun:test'
import { fetchSpeechStatus } from '../lib/speechApi'

const originalFetch = globalThis.fetch
afterEach(() => {
  globalThis.fetch = originalFetch
})
const setFetch = (impl: () => Promise<Response>) => {
  globalThis.fetch = impl as unknown as typeof fetch
}

describe('fetchSpeechStatus', () => {
  test('true only when enabled, false on any error', async () => {
    setFetch(async () => Response.json({ enabled: true }))
    expect(await fetchSpeechStatus()).toBe(true)
    setFetch(async () => Response.json({ enabled: false }))
    expect(await fetchSpeechStatus()).toBe(false)
    setFetch(async () => { throw new Error('offline') })
    expect(await fetchSpeechStatus()).toBe(false)
  })
})
