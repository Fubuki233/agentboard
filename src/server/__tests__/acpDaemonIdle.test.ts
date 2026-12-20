import { describe, expect, test } from 'bun:test'
import { ACP_DAEMON_IDLE_TIMEOUT_SECONDS } from '../acp/daemon'

// routes.ts /chats/:id/stream sends an SSE heartbeat every 15s.
const SSE_HEARTBEAT_SECONDS = 15

describe('ACP daemon idle timeout', () => {
  test('does not cut SSE streams between heartbeats', () => {
    const t = ACP_DAEMON_IDLE_TIMEOUT_SECONDS
    expect(typeof t).toBe('number')
    expect(t === 0 || t > SSE_HEARTBEAT_SECONDS).toBe(true)
  })
})
