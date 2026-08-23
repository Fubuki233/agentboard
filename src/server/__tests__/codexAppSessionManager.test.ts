import { describe, expect, test } from 'bun:test'
import { EventEmitter } from 'node:events'
import type {
  AgentConversationDelta,
  AgentConversationSnapshot,
  Session,
} from '../../shared/types'
import { CodexAppServerClient } from '../codex/CodexAppServerClient'
import { CodexAppSessionManager } from '../codex/CodexAppSessionManager'

class FakeCodexClient extends EventEmitter {
  requests: Array<{ method: string; params: Record<string, unknown> }> = []
  responses: Array<{ id: string | number; result: unknown }> = []
  queueAddGate?: Promise<void>
  modelListGate?: Promise<void>
  threadName: string | null = '  Initial\n app-server title  '

  async connect() {}

  async request<T>(method: string, params: Record<string, unknown>): Promise<T> {
    this.requests.push({ method, params })
    if (method === 'model/list') {
      await this.modelListGate
      return {
        data: [{
          id: 'gpt-test',
          displayName: 'GPT Test',
          description: 'Test model',
          isDefault: true,
        }],
      } as T
    }
    if (method === 'thread/start') {
      return {
        thread: {
          id: 'thread-1',
          name: this.threadName,
          status: { type: 'idle' },
          turns: [],
        },
        model: 'gpt-test',
      } as T
    }
    if (method === 'turn/start') {
      return { turn: { id: 'turn-1', status: 'inProgress', items: [] } } as T
    }
    if (method === 'thread/queue/add') {
      await this.queueAddGate
      return {
        queuedSubmission: {
          id: 'queued-1',
          clientUserMessageId: params.clientUserMessageId,
          input: params.input,
        },
      } as T
    }
    if (method === 'thread/queue/start') {
      return {
        turn: {
          id: 'turn-queued',
          status: 'inProgress',
          items: [{
            id: 'server-user-queued',
            type: 'userMessage',
            content: [{ type: 'text', text: 'Follow up' }],
          }],
        },
      } as T
    }
    return {} as T
  }

  respond(id: string | number, result: unknown) {
    this.responses.push({ id, result })
  }

  close() {}
}

const session: Session = {
  id: 'agentboard:@1',
  name: 'bold-arch',
  tmuxWindow: 'agentboard:@1',
  projectPath: '/workspace/project',
  status: 'unknown',
  lastActivity: '2026-08-23T00:00:00.000Z',
  createdAt: '2026-08-23T00:00:00.000Z',
  source: 'managed',
  agentType: 'codex',
  transport: 'codex-app-server',
  appServerSocket: '/tmp/codex-app-server.sock',
}

describe('CodexAppSessionManager', () => {
  test('restores the thread without waiting for slow model discovery', async () => {
    let releaseModelList!: () => void
    const fake = new FakeCodexClient()
    fake.modelListGate = new Promise<void>((resolve) => {
      releaseModelList = resolve
    })
    const snapshots: AgentConversationSnapshot[] = []
    const manager = new CodexAppSessionManager({
      createClient: () => fake as unknown as CodexAppServerClient,
      onSnapshot: (snapshot) => snapshots.push(snapshot),
      onDelta: () => {},
      onSessionPatch: () => {},
    })

    const initial = await manager.attach(session)

    expect(initial.threadId).toBe('thread-1')
    expect(initial.status).toBe('ready')
    expect(initial.models).toEqual([])
    releaseModelList()
    await Promise.resolve()
    await Promise.resolve()
    expect(snapshots.at(-1)?.models[0]?.id).toBe('gpt-test')
  })

  test('starts a structured thread, streams items, and proxies approvals', async () => {
    const fake = new FakeCodexClient()
    const snapshots: Array<ReturnType<CodexAppSessionManager['attach']> extends Promise<infer T> ? T : never> = []
    const deltas: AgentConversationDelta[] = []
    const patches: Array<Partial<Session>> = []
    const manager = new CodexAppSessionManager({
      createClient: () => fake as unknown as CodexAppServerClient,
      onSnapshot: (snapshot) => snapshots.push(snapshot),
      onDelta: (delta) => deltas.push(delta),
      onSessionPatch: (_sessionId, patch) => patches.push(patch),
    })

    const initial = await manager.attach(session)
    expect(initial.threadId).toBe('thread-1')
    expect(initial.model).toBe('gpt-test')
    expect(initial.models[0]?.name).toBe('GPT Test')
    expect(patches.some((patch) => patch.agentThreadId === 'thread-1')).toBe(true)
    expect(patches.some((patch) =>
      patch.agentSessionName === 'Initial app-server title'
    )).toBe(true)

    fake.emit('notification', {
      method: 'thread/name/updated',
      params: {
        threadId: 'thread-1',
        threadName: '  Generated\n session   title  ',
      },
    })
    expect(patches.at(-2)).toMatchObject({
      agentSessionName: 'Generated session title',
    })

    await manager.startTurn(
      session,
      'Inspect this image',
      [{ path: '/workspace/project/image.png', mediaType: 'image/png' }]
    )
    const turnRequest = fake.requests.find((request) => request.method === 'turn/start')
    expect(turnRequest?.params.input).toEqual([
      { type: 'text', text: 'Inspect this image', text_elements: [] },
      { type: 'localImage', path: '/workspace/project/image.png' },
    ])

    const patchesBeforeDeltas = patches.length
    const snapshotsBeforeDeltas = snapshots.length
    fake.emit('notification', {
      method: 'item/agentMessage/delta',
      params: {
        threadId: 'thread-1',
        turnId: 'turn-1',
        itemId: 'assistant-1',
        delta: 'Do',
      },
    })
    fake.emit('notification', {
      method: 'item/agentMessage/delta',
      params: {
        threadId: 'thread-1',
        turnId: 'turn-1',
        itemId: 'assistant-1',
        delta: 'ne',
      },
    })
    fake.emit('notification', {
      method: 'item/reasoning/textDelta',
      params: {
        threadId: 'thread-1',
        turnId: 'turn-1',
        itemId: 'reasoning-1',
        delta: 'Checking',
      },
    })
    expect(deltas).toMatchObject([
      {
        sessionId: session.id,
        itemId: 'assistant-1',
        kind: 'assistant',
        delta: 'Do',
      },
      {
        sessionId: session.id,
        itemId: 'assistant-1',
        kind: 'assistant',
        delta: 'ne',
      },
      {
        sessionId: session.id,
        itemId: 'reasoning-1',
        kind: 'reasoning',
        delta: 'Checking',
      },
    ])
    expect(snapshots).toHaveLength(snapshotsBeforeDeltas)
    expect(patches).toHaveLength(patchesBeforeDeltas)

    fake.emit('request', {
      id: 44,
      method: 'item/commandExecution/requestApproval',
      params: { threadId: 'thread-1', command: 'bun run test' },
    })
    const requestId = snapshots.at(-1)?.pendingRequests[0]?.requestId
    expect(requestId).toBeTruthy()
    await manager.respond(session, requestId!, { decision: 'accept' })
    expect(fake.responses).toEqual([{ id: 44, result: { decision: 'accept' } }])
  })

  test('reads an automatic app-server title from the Codex thread index', async () => {
    const fake = new FakeCodexClient()
    fake.threadName = null
    let indexedTitle: string | null = null
    const patches: Array<Partial<Session>> = []
    const manager = new CodexAppSessionManager({
      createClient: () => fake as unknown as CodexAppServerClient,
      onSnapshot: () => {},
      onSessionPatch: (_sessionId, patch) => patches.push(patch),
      resolveThreadTitle: () => ({ name: null, title: indexedTitle }),
    })

    await manager.attach(session)
    expect(patches.some((patch) => patch.agentSessionName)).toBe(false)

    await manager.startTurn(session, 'Generate the title')
    indexedTitle = '  Generated\n SQLite   title  '
    fake.emit('notification', {
      method: 'turn/completed',
      params: {
        threadId: 'thread-1',
        turn: { id: 'turn-1', status: 'completed', items: [] },
      },
    })

    expect(patches.some((patch) =>
      patch.agentSessionName === 'Generated SQLite title'
    )).toBe(true)
  })

  test('returns a repair snapshot only when the client revision is behind', async () => {
    const fake = new FakeCodexClient()
    const manager = new CodexAppSessionManager({
      createClient: () => fake as unknown as CodexAppServerClient,
      onSnapshot: () => {},
      onSessionPatch: () => {},
    })

    const initial = await manager.attach(session)
    expect(initial.revision).toBeGreaterThan(0)
    expect(await manager.sync(session, initial.revision)).toBeNull()

    fake.emit('notification', {
      method: 'item/agentMessage/delta',
      params: {
        threadId: 'thread-1',
        itemId: 'assistant-repair',
        delta: 'missed on phone',
      },
    })

    const repaired = await manager.sync(session, initial.revision)
    expect(repaired?.revision).toBeGreaterThan(initial.revision ?? 0)
    expect(repaired?.items.at(-1)).toMatchObject({
      id: 'assistant-repair',
      content: 'missed on phone',
    })
  })

  test('preserves an explicit AgentBoard session name', async () => {
    const fake = new FakeCodexClient()
    const patches: Array<Partial<Session>> = []
    const manager = new CodexAppSessionManager({
      createClient: () => fake as unknown as CodexAppServerClient,
      onSnapshot: () => {},
      onSessionPatch: (_sessionId, patch) => patches.push(patch),
    })

    await manager.attach({ ...session, name: 'release-api' })
    fake.emit('notification', {
      method: 'thread/name/updated',
      params: { threadId: 'thread-1', threadName: 'Generated title' },
    })

    expect(patches.some((patch) => patch.agentSessionName)).toBe(false)
  })

  test('publishes queued messages before App Server accepts them and starts the queue next', async () => {
    const fake = new FakeCodexClient()
    const snapshots: Array<ReturnType<CodexAppSessionManager['attach']> extends Promise<infer T> ? T : never> = []
    let releaseQueueAdd = () => {}
    fake.queueAddGate = new Promise<void>((resolve) => {
      releaseQueueAdd = resolve
    })
    const manager = new CodexAppSessionManager({
      createClient: () => fake as unknown as CodexAppServerClient,
      onSnapshot: (snapshot) => snapshots.push(snapshot),
      onSessionPatch: () => {},
    })

    await manager.attach(session)
    fake.emit('notification', {
      method: 'turn/started',
      params: {
        threadId: 'thread-1',
        turn: { id: 'turn-active', status: 'inProgress', items: [] },
      },
    })

    const queued = manager.startTurn(
      session,
      'Follow up',
      [],
      undefined,
      'client-queued'
    )
    await Bun.sleep(0)
    expect(snapshots.at(-1)?.items.at(-1)).toMatchObject({
      id: 'client-queued',
      kind: 'user',
      content: 'Follow up',
      status: 'queued',
    })
    expect(fake.requests.at(-1)).toMatchObject({
      method: 'thread/queue/add',
      params: { clientUserMessageId: 'client-queued' },
    })

    releaseQueueAdd()
    await queued
    fake.emit('notification', {
      method: 'turn/completed',
      params: {
        threadId: 'thread-1',
        turn: { id: 'turn-active', status: 'completed', items: [] },
      },
    })
    await Bun.sleep(0)

    expect(fake.requests.some((request) =>
      request.method === 'thread/queue/start' &&
      request.params.queuedSubmissionId === 'queued-1'
    )).toBe(true)
    const queuedUserItems = snapshots.at(-1)?.items.filter((item) =>
      item.kind === 'user' && item.content === 'Follow up'
    ) ?? []
    expect(queuedUserItems).toEqual([{
      id: 'server-user-queued',
      kind: 'user',
      content: 'Follow up',
    }])
    expect(snapshots.at(-1)?.items.some((item) => item.status === 'queued'))
      .toBe(false)
  })

  test('replaces an acknowledged local user item when its native echo arrives later', async () => {
    const fake = new FakeCodexClient()
    const snapshots: AgentConversationSnapshot[] = []
    const manager = new CodexAppSessionManager({
      createClient: () => fake as unknown as CodexAppServerClient,
      onSnapshot: (snapshot) => snapshots.push(snapshot),
      onSessionPatch: () => {},
    })

    await manager.attach(session)
    await manager.startTurn(
      session,
      'Display this message once',
      [],
      undefined,
      'client-user-once'
    )
    expect(snapshots.at(-1)?.items.filter((item) => item.kind === 'user'))
      .toEqual([{
        id: 'client-user-once',
        kind: 'user',
        content: 'Display this message once',
      }])

    fake.emit('notification', {
      method: 'item/started',
      params: {
        threadId: 'thread-1',
        turnId: 'turn-1',
        item: {
          id: 'server-user-once',
          type: 'userMessage',
          content: [{ type: 'text', text: 'Display this message once' }],
        },
      },
    })

    expect(snapshots.at(-1)?.items.filter((item) => item.kind === 'user'))
      .toEqual([{
        id: 'server-user-once',
        kind: 'user',
        content: 'Display this message once',
      }])
  })
})
