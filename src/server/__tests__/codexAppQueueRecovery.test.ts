import { describe, expect, test } from 'bun:test'
import { EventEmitter } from 'node:events'
import type { AgentConversationSnapshot, Session } from '../../shared/types'
import { CodexAppServerClient } from '../codex/CodexAppServerClient'
import { CodexAppSessionManager } from '../codex/CodexAppSessionManager'

class QueueRecoveryClient extends EventEmitter {
  requests: Array<{ method: string; params: Record<string, unknown> }> = []
  queued: Array<Record<string, unknown>> = []
  connectCalls = 0

  async connect() {
    this.connectCalls += 1
  }

  async request<T>(method: string, params: Record<string, unknown>): Promise<T> {
    this.requests.push({ method, params })
    if (method === 'model/list') return { data: [] } as T
    if (method === 'thread/resume') {
      return {
        thread: {
          id: 'thread-1',
          status: { type: 'idle' },
          turns: [],
        },
      } as T
    }
    if (method === 'thread/queue/list') return { data: this.queued } as T
    if (method === 'thread/queue/add') {
      const submission = {
        id: 'queued-1',
        clientUserMessageId: params.clientUserMessageId,
        input: params.input,
      }
      this.queued = [submission]
      return { queuedSubmission: submission } as T
    }
    if (method === 'thread/queue/start') {
      this.queued = []
      return {
        turn: {
          id: 'turn-queued',
          status: 'inProgress',
          items: [{
            id: 'server-user',
            type: 'userMessage',
            clientUserMessageId: 'client-queued',
            content: [{ type: 'text', text: 'Follow up' }],
          }],
        },
      } as T
    }
    return {} as T
  }

  respond() {}
  close() {}
}

const session: Session = {
  id: 'agentboard:@1',
  name: 'queue-recovery',
  tmuxWindow: 'agentboard:@1',
  projectPath: '/workspace/project',
  status: 'working',
  lastActivity: '2026-08-24T00:00:00.000Z',
  createdAt: '2026-08-24T00:00:00.000Z',
  source: 'managed',
  agentType: 'codex',
  transport: 'codex-app-server',
  appServerSocket: '/tmp/codex-app-server.sock',
  agentThreadId: 'thread-1',
}

describe('Codex App Server queue recovery', () => {
  test('starts queued input when idle status arrives without turn/completed', async () => {
    const client = new QueueRecoveryClient()
    const snapshots: AgentConversationSnapshot[] = []
    const manager = new CodexAppSessionManager({
      createClient: () => client as unknown as CodexAppServerClient,
      onSnapshot: (next) => snapshots.push(next),
      onSessionPatch: () => {},
    })

    await manager.warm(session)
    await manager.attach(session)
    expect(client.connectCalls).toBe(1)
    client.emit('notification', {
      method: 'turn/started',
      params: {
        threadId: 'thread-1',
        turn: { id: 'turn-active', status: 'inProgress', items: [] },
      },
    })
    await manager.startTurn(
      session,
      'Follow up',
      [],
      undefined,
      'client-queued'
    )

    client.emit('notification', {
      method: 'thread/status/changed',
      params: { threadId: 'thread-1', status: { type: 'idle' } },
    })
    await Bun.sleep(0)
    await Bun.sleep(0)

    expect(client.requests.some((request) =>
      request.method === 'thread/queue/start' &&
      request.params.queuedSubmissionId === 'queued-1'
    )).toBe(true)
    expect(snapshots.at(-1)?.items.some((item) => item.status === 'queued'))
      .toBe(false)
  })
})
