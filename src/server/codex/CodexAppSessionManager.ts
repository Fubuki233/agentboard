/**
 * Owns AgentBoard's structured Codex sessions and converts App Server events
 * into the small, stable conversation contract consumed by the web client.
 */

import { randomUUID } from 'node:crypto'
import type {
  AgentApprovalRequest,
  AgentAttachment,
  AgentConversationDelta,
  AgentConversationItem,
  AgentConversationSnapshot,
  AgentModelOption,
  Session,
} from '../../shared/types'
import { isGeneratedSessionName } from '../nameGenerator'
import {
  CodexAppServerClient,
  type CodexServerNotification,
  type CodexServerRequest,
} from './CodexAppServerClient'

interface NativePendingRequest {
  rpcId: string | number
  method: string
  request: AgentApprovalRequest
}

interface RuntimeSession {
  session: Session
  client: CodexAppServerClient
  threadId: string
  model?: string
  models: AgentModelOption[]
  status: AgentConversationSnapshot['status']
  activeTurnId?: string
  items: Map<string, AgentConversationItem>
  itemOrder: string[]
  pendingRequests: Map<string, NativePendingRequest>
  error?: string
  ready: boolean
  revision: number
  acceptThreadNameUpdates: boolean
  /** Client-created user items waiting to be replaced by Codex's native echo. */
  localUserMessageIds: Set<string>
  queuedSubmissionIds: Map<string, string>
  queueStartInFlight: boolean
  queueRefreshInFlight?: Promise<void>
  titleRefreshTimer?: ReturnType<typeof setTimeout>
  titleRefreshGeneration: number
}

interface ThreadResponse {
  thread?: Record<string, unknown>
  model?: string
}

interface QueueAddResponse {
  queuedSubmission?: Record<string, unknown>
}

interface QueueListResponse {
  data?: unknown[]
}

const MAX_THREAD_NAME_LENGTH = 250
const TITLE_REFRESH_INTERVAL_MS = 250
const TITLE_REFRESH_ATTEMPTS = 20

interface IndexedThreadTitle {
  name?: string | null
  title?: string | null
}

export interface CodexAppSessionManagerOptions {
  onSnapshot: (snapshot: AgentConversationSnapshot) => void
  onDelta?: (delta: AgentConversationDelta) => void
  onSessionPatch: (sessionId: string, patch: Partial<Session>) => void
  createClient?: () => CodexAppServerClient
  resolveThreadTitle?: (threadId: string) => IndexedThreadTitle | null
}

export class CodexAppSessionManager {
  private runtimes = new Map<string, RuntimeSession>()
  private connecting = new Map<string, Promise<RuntimeSession>>()
  private nextRequestId = 1

  constructor(private options: CodexAppSessionManagerOptions) {}

  async attach(session: Session): Promise<AgentConversationSnapshot> {
    const runtime = await this.ensureRuntime(session)
    return this.snapshot(runtime)
  }

  async warm(session: Session): Promise<void> {
    await this.ensureRuntime(session)
  }

  async sync(
    session: Session,
    knownRevision?: number
  ): Promise<AgentConversationSnapshot | null> {
    const runtime = await this.ensureRuntime(session)
    return knownRevision === runtime.revision
      ? null
      : this.snapshot(runtime)
  }

  detach(_sessionId: string): void {
    // The App Server remains attached to its tmux window so turns keep running
    // while a browser tab changes sessions or disconnects.
  }

  async startTurn(
    session: Session,
    text: string,
    attachments: AgentAttachment[] = [],
    model?: string,
    clientUserMessageId?: string
  ): Promise<void> {
    const runtime = await this.ensureRuntime(session)
    const input: Array<Record<string, unknown>> = []
    const trimmed = text.trim()
    if (trimmed) {
      input.push({ type: 'text', text: trimmed, text_elements: [] })
    }
    for (const attachment of attachments) {
      if (attachment.mediaType?.startsWith('image/')) {
        input.push({ type: 'localImage', path: attachment.path })
      } else {
        input.push({
          type: 'text',
          text: `[Attachment: ${attachment.path}]`,
          text_elements: [],
        })
      }
    }
    if (input.length === 0) return

    const messageId = clientUserMessageId?.trim() || randomUUID()
    const queued = Boolean(runtime.activeTurnId) || runtime.status === 'working'
    runtime.localUserMessageIds.add(messageId)
    this.upsertConversationItem(runtime, {
      id: messageId,
      kind: 'user',
      content: userInputContent(input),
      status: queued ? 'queued' : 'sending',
    })
    runtime.error = undefined
    this.emit(runtime)

    if (queued) {
      try {
        const response = await runtime.client.request<QueueAddResponse>(
          'thread/queue/add',
          {
            threadId: runtime.threadId,
            input,
            clientUserMessageId: messageId,
          }
        )
        const submission = asRecord(response.queuedSubmission)
        const queuedSubmissionId = asString(submission?.id)
        if (!queuedSubmissionId) {
          throw new Error('Codex App Server did not return a queued submission id')
        }
        runtime.queuedSubmissionIds.set(messageId, queuedSubmissionId)
        this.emit(runtime)
        if (!runtime.activeTurnId && runtime.status !== 'working') {
          void this.startNextQueued(runtime)
        }
      } catch (error) {
        this.failUserMessage(runtime, messageId, error)
        throw error
      }
      return
    }

    runtime.status = 'working'
    this.emit(runtime)
    try {
      const response = await runtime.client.request<{ turn?: Record<string, unknown> }>(
        'turn/start',
        {
          threadId: runtime.threadId,
          input,
          clientUserMessageId: messageId,
          ...(model?.trim() ? { model: model.trim() } : {}),
        }
      )
      const turn = asRecord(response?.turn)
      const turnId = asString(turn?.id)
      if (turnId) runtime.activeTurnId = turnId
      this.loadTurns(runtime, [turn])
      this.markUserMessageDelivered(runtime, messageId)
      if (model?.trim()) runtime.model = model.trim()
      this.scheduleThreadTitleRefresh(runtime)
      this.emit(runtime)
    } catch (error) {
      runtime.status = 'ready'
      this.failUserMessage(runtime, messageId, error)
      void this.startNextQueued(runtime)
      throw error
    }
  }

  async interrupt(session: Session): Promise<void> {
    const runtime = await this.ensureRuntime(session)
    if (!runtime.activeTurnId) return
    await runtime.client.request('turn/interrupt', {
      threadId: runtime.threadId,
      turnId: runtime.activeTurnId,
    })
  }

  async respond(
    session: Session,
    requestId: string,
    response: {
      decision?: 'accept' | 'acceptForSession' | 'decline' | 'cancel'
      answers?: Record<string, string[]>
    }
  ): Promise<void> {
    const runtime = await this.ensureRuntime(session)
    const pending = runtime.pendingRequests.get(requestId)
    if (!pending) throw new Error('Approval request is no longer pending')

    if (pending.method === 'item/tool/requestUserInput') {
      const answers: Record<string, { answers: string[] }> = {}
      for (const [questionId, values] of Object.entries(response.answers ?? {})) {
        answers[questionId] = { answers: values }
      }
      runtime.client.respond(pending.rpcId, { answers })
    } else {
      runtime.client.respond(pending.rpcId, {
        decision: response.decision ?? 'decline',
      })
    }
    runtime.pendingRequests.delete(requestId)
    this.emit(runtime)
  }

  closeSession(sessionId: string): void {
    const runtime = this.runtimes.get(sessionId)
    if (runtime?.titleRefreshTimer) clearTimeout(runtime.titleRefreshTimer)
    runtime?.client.close()
    this.runtimes.delete(sessionId)
    this.connecting.delete(sessionId)
  }

  setSessionName(sessionId: string, name: string): void {
    const runtime = this.runtimes.get(sessionId)
    if (!runtime) return
    runtime.acceptThreadNameUpdates = false
    runtime.titleRefreshGeneration += 1
    if (runtime.titleRefreshTimer) clearTimeout(runtime.titleRefreshTimer)
    runtime.titleRefreshTimer = undefined
    runtime.session = {
      ...runtime.session,
      name,
      agentSessionName: name,
    }
  }

  private async ensureRuntime(session: Session): Promise<RuntimeSession> {
    const existing = this.runtimes.get(session.id)
    if (existing?.ready) {
      existing.session = session
      return existing
    }
    const pending = this.connecting.get(session.id)
    if (pending) return pending

    const promise = this.connectRuntime(session).finally(() => {
      this.connecting.delete(session.id)
    })
    this.connecting.set(session.id, promise)
    return promise
  }

  private async connectRuntime(session: Session): Promise<RuntimeSession> {
    if (session.transport !== 'codex-app-server' || !session.appServerSocket) {
      throw new Error('Session is not backed by Codex App Server')
    }

    const client = this.options.createClient?.() ?? new CodexAppServerClient()
    const runtime: RuntimeSession = {
      session,
      client,
      threadId: session.agentThreadId ?? '',
      model: session.model,
      models: [],
      status: 'connecting',
      items: new Map(),
      itemOrder: [],
      pendingRequests: new Map(),
      ready: false,
      revision: 0,
      acceptThreadNameUpdates:
        !session.name.trim() || isGeneratedSessionName(session.name),
      localUserMessageIds: new Set(),
      queuedSubmissionIds: new Map(),
      queueStartInFlight: false,
      titleRefreshGeneration: 0,
    }
    this.runtimes.set(session.id, runtime)
    client.on('notification', (event: CodexServerNotification) => {
      this.handleNotification(runtime, event)
    })
    client.on('request', (request: CodexServerRequest) => {
      this.handleRequest(runtime, request)
    })
    client.on('error', (error: Error) => {
      runtime.status = 'error'
      runtime.error = error.message
      this.emit(runtime)
    })
    client.on('close', () => {
      if (runtime.titleRefreshTimer) clearTimeout(runtime.titleRefreshTimer)
      runtime.titleRefreshTimer = undefined
      runtime.ready = false
      runtime.status = 'error'
      runtime.error = 'Codex App Server connection closed'
      this.emit(runtime)
    })

    try {
      await connectWithRetry(client, session.appServerSocket, session.projectPath)
      // Model discovery is useful for the picker but must not delay restoring
      // the thread history. Some Codex versions answer model/list much later
      // than thread/resume, especially just after spawning app-server.
      void client.request<{ data?: Array<Record<string, unknown>> }>(
        'model/list',
        { includeHidden: false }
      ).then((modelResponse) => {
        if (this.runtimes.get(session.id) !== runtime) return
        runtime.models = normalizeModelOptions(modelResponse.data)
        if (!runtime.model) {
          runtime.model = runtime.models.find((entry) => entry.isDefault)?.id
        }
        if (!runtime.ready) return
        this.options.onSessionPatch(session.id, { model: runtime.model })
        this.emit(runtime)
      }).catch(() => {
        // A failed model picker should not turn an otherwise usable thread
        // connection into an error. A later runtime can retry discovery.
      })

      let response: ThreadResponse
      if (runtime.threadId) {
        response = await client.request<ThreadResponse>('thread/resume', {
          threadId: runtime.threadId,
          cwd: session.projectPath,
        })
      } else {
        response = await client.request<ThreadResponse>('thread/start', {
          cwd: session.projectPath,
          ...(session.model ? { model: session.model } : {}),
          experimentalRawEvents: false,
        })
      }

      const thread = asRecord(response.thread)
      const threadId = asString(thread?.id)
      if (!threadId) throw new Error('Codex App Server did not return a thread id')
      runtime.threadId = threadId
      runtime.model = asString(response.model) || runtime.model
      this.loadTurns(runtime, thread?.turns)
      runtime.ready = true
      runtime.status = threadStatus(thread?.status)
      runtime.error = undefined
      const threadName = runtime.acceptThreadNameUpdates
        ? normalizeThreadName(thread?.name) || this.readIndexedThreadTitle(runtime)
        : ''
      if (threadName) this.applyThreadTitle(runtime, threadName)
      this.options.onSessionPatch(session.id, {
        agentThreadId: runtime.threadId,
        model: runtime.model,
        status: runtime.status === 'working' ? 'working' : 'waiting',
      })
      if (!threadName) this.scheduleThreadTitleRefresh(runtime)
      this.emit(runtime)
      void this.refreshQueue(runtime)
      return runtime
    } catch (error) {
      client.close()
      runtime.status = 'error'
      runtime.error = error instanceof Error ? error.message : String(error)
      this.emit(runtime)
      throw error
    }
  }

  private loadTurns(runtime: RuntimeSession, rawTurns: unknown): void {
    if (!Array.isArray(rawTurns)) return
    for (const rawTurn of rawTurns) {
      const turn = asRecord(rawTurn)
      if (!turn || !Array.isArray(turn.items)) continue
      for (const rawItem of turn.items) this.upsertRawItem(runtime, rawItem)
      if (turn.status === 'inProgress') {
        runtime.activeTurnId = asString(turn.id) || undefined
      }
    }
  }

  private handleNotification(
    runtime: RuntimeSession,
    event: CodexServerNotification
  ): void {
    const params = event.params
    const eventThreadId = asString(params.threadId)
    if (eventThreadId && runtime.threadId && eventThreadId !== runtime.threadId) return

    let shouldStartQueued = false
    let deltaEvent: AgentConversationDelta | null = null
    switch (event.method) {
      case 'turn/started': {
        const turn = asRecord(params.turn)
        runtime.activeTurnId = asString(turn?.id) || runtime.activeTurnId
        runtime.status = 'working'
        this.loadTurns(runtime, [turn])
        break
      }
      case 'turn/completed': {
        const turn = asRecord(params.turn)
        this.loadTurns(runtime, [turn])
        runtime.activeTurnId = undefined
        runtime.status = 'ready'
        shouldStartQueued = true
        this.scheduleThreadTitleRefresh(runtime)
        break
      }
      case 'thread/status/changed': {
        runtime.status = threadStatus(params.status)
        if (runtime.status !== 'working') {
          runtime.activeTurnId = undefined
          shouldStartQueued = true
          void this.refreshQueue(runtime)
        }
        break
      }
      case 'thread/queue/changed':
        void this.refreshQueue(runtime)
        return
      case 'thread/name/updated': {
        const threadName = normalizeThreadName(params.threadName)
        if (runtime.acceptThreadNameUpdates && threadName) {
          this.applyThreadTitle(runtime, threadName)
        }
        break
      }
      case 'item/started':
      case 'item/completed':
        this.upsertRawItem(runtime, params.item)
        break
      case 'item/agentMessage/delta':
        deltaEvent = this.appendDelta(runtime, params, 'assistant')
        break
      case 'item/plan/delta':
        deltaEvent = this.appendDelta(runtime, params, 'plan')
        break
      case 'item/reasoning/summaryTextDelta':
      case 'item/reasoning/textDelta':
        deltaEvent = this.appendDelta(runtime, params, 'reasoning')
        break
      case 'item/commandExecution/outputDelta':
        deltaEvent = this.appendDelta(runtime, params, 'command')
        break
      case 'item/fileChange/outputDelta':
        deltaEvent = this.appendDelta(runtime, params, 'file-change')
        break
      case 'error':
        runtime.error = readMessage(params) || 'Codex App Server reported an error'
        break
      default:
        return
    }
    if (deltaEvent) {
      // Forward every native increment immediately. Full snapshots remain for
      // lifecycle/resync events, so streaming never waits for a batch timer.
      runtime.revision += 1
      deltaEvent.revision = runtime.revision
      this.options.onDelta?.(deltaEvent)
    } else {
      this.options.onSessionPatch(runtime.session.id, {
        status: runtime.status === 'working' ? 'working' : 'waiting',
        lastActivity: new Date().toISOString(),
      })
      this.emit(runtime)
    }
    if (shouldStartQueued) void this.startNextQueued(runtime)
  }

  private readIndexedThreadTitle(runtime: RuntimeSession): string {
    if (!runtime.threadId || !runtime.acceptThreadNameUpdates) return ''
    const indexed = this.options.resolveThreadTitle?.(runtime.threadId)
    return normalizeThreadName(indexed?.name) || normalizeThreadName(indexed?.title)
  }

  private applyThreadTitle(runtime: RuntimeSession, title: string): void {
    if (!title || runtime.session.agentSessionName === title) return
    runtime.session = { ...runtime.session, agentSessionName: title }
    this.options.onSessionPatch(runtime.session.id, { agentSessionName: title })
  }

  private scheduleThreadTitleRefresh(runtime: RuntimeSession): void {
    if (!runtime.acceptThreadNameUpdates || !this.options.resolveThreadTitle) return
    runtime.titleRefreshGeneration += 1
    const generation = runtime.titleRefreshGeneration
    if (runtime.titleRefreshTimer) clearTimeout(runtime.titleRefreshTimer)

    const refresh = (attempt: number) => {
      if (
        generation !== runtime.titleRefreshGeneration ||
        this.runtimes.get(runtime.session.id) !== runtime ||
        !runtime.acceptThreadNameUpdates
      ) {
        return
      }
      runtime.titleRefreshTimer = undefined
      const title = this.readIndexedThreadTitle(runtime)
      if (title) {
        this.applyThreadTitle(runtime, title)
        return
      }
      if (attempt >= TITLE_REFRESH_ATTEMPTS) return
      runtime.titleRefreshTimer = setTimeout(
        () => refresh(attempt + 1),
        TITLE_REFRESH_INTERVAL_MS
      )
    }

    refresh(0)
  }

  private handleRequest(runtime: RuntimeSession, native: CodexServerRequest): void {
    const requestId = `${runtime.session.id}:${this.nextRequestId++}`
    const params = native.params
    let request: AgentApprovalRequest | null = null

    if (native.method === 'item/commandExecution/requestApproval') {
      request = {
        requestId,
        kind: 'command',
        title: 'Command approval',
        detail: asString(params.command) || asString(params.reason) || undefined,
      }
    } else if (native.method === 'item/fileChange/requestApproval') {
      request = {
        requestId,
        kind: 'file-change',
        title: 'File change approval',
        detail: asString(params.reason) || asString(params.grantRoot) || undefined,
      }
    } else if (native.method === 'item/tool/requestUserInput') {
      const questions = Array.isArray(params.questions)
        ? params.questions.flatMap((rawQuestion) => {
            const question = asRecord(rawQuestion)
            const id = asString(question?.id)
            if (!id || !question) return []
            return [{
              id,
              header: asString(question.header) || 'Question',
              question: asString(question.question) || '',
              options: Array.isArray(question.options)
                ? question.options.flatMap((rawOption) => {
                    const option = asRecord(rawOption)
                    const label = asString(option?.label)
                    return label ? [{
                      label,
                      description: asString(option?.description) || undefined,
                    }] : []
                  })
                : undefined,
              allowOther: question.isOther === true,
              secret: question.isSecret === true,
            }]
          })
        : []
      request = {
        requestId,
        kind: 'user-input',
        title: 'Codex needs input',
        questions,
      }
    }

    if (!request) {
      if (native.method.includes('Approval')) {
        runtime.client.respond(native.id, { decision: 'decline' })
      } else {
        runtime.client.respond(native.id, {})
      }
      return
    }
    runtime.pendingRequests.set(requestId, {
      rpcId: native.id,
      method: native.method,
      request,
    })
    runtime.status = 'ready'
    this.options.onSessionPatch(runtime.session.id, { status: 'permission' })
    this.emit(runtime)
  }

  private upsertRawItem(runtime: RuntimeSession, raw: unknown): void {
    const item = normalizeItem(raw)
    if (!item) return
    if (item.kind === 'user') {
      if (runtime.localUserMessageIds.delete(item.id)) {
        runtime.queuedSubmissionIds.delete(item.id)
        this.upsertConversationItem(runtime, item)
        return
      }
      const rawItem = asRecord(raw)
      const echoedClientId = asString(rawItem?.clientUserMessageId)
      const localId = echoedClientId && runtime.localUserMessageIds.has(echoedClientId)
        ? echoedClientId
        : runtime.itemOrder.find((id) => {
            const local = runtime.items.get(id)
            return runtime.localUserMessageIds.has(id) &&
              local?.kind === 'user' &&
              local.content === item.content
          })
      if (localId) {
        const index = runtime.itemOrder.indexOf(localId)
        runtime.itemOrder[index] = item.id
        runtime.items.delete(localId)
        runtime.localUserMessageIds.delete(localId)
        runtime.queuedSubmissionIds.delete(localId)
        runtime.items.set(item.id, item)
        return
      }
    }
    this.upsertConversationItem(runtime, item)
  }

  private upsertConversationItem(
    runtime: RuntimeSession,
    item: AgentConversationItem
  ): void {
    if (!runtime.items.has(item.id)) runtime.itemOrder.push(item.id)
    runtime.items.set(item.id, item)
  }

  private markUserMessageDelivered(runtime: RuntimeSession, messageId: string): void {
    const item = runtime.items.get(messageId)
    if (item?.kind !== 'user') return
    runtime.items.set(messageId, { ...item, status: undefined })
  }

  private failUserMessage(
    runtime: RuntimeSession,
    messageId: string,
    _error: unknown
  ): void {
    const item = runtime.items.get(messageId)
    if (item?.kind === 'user') {
      runtime.items.set(messageId, { ...item, status: 'failed' })
    }
    runtime.localUserMessageIds.delete(messageId)
    runtime.queuedSubmissionIds.delete(messageId)
    this.emit(runtime)
  }

  private refreshQueue(runtime: RuntimeSession): Promise<void> {
    if (runtime.queueRefreshInFlight) return runtime.queueRefreshInFlight

    const refresh = (async () => {
      try {
        const response = await runtime.client.request<QueueListResponse>(
          'thread/queue/list',
          { threadId: runtime.threadId }
        )
        if (this.runtimes.get(runtime.session.id) !== runtime) return

        const queuedIds = new Set<string>()
        for (const rawSubmission of response.data ?? []) {
          const submission = asRecord(rawSubmission)
          const queuedSubmissionId = asString(submission?.id)
          const clientUserMessageId = asString(submission?.clientUserMessageId)
          const input = Array.isArray(submission?.input)
            ? submission.input.flatMap((value) => {
                const entry = asRecord(value)
                return entry ? [entry] : []
              })
            : []
          if (!queuedSubmissionId || !clientUserMessageId) continue

          queuedIds.add(queuedSubmissionId)
          runtime.queuedSubmissionIds.set(
            clientUserMessageId,
            queuedSubmissionId
          )
          runtime.localUserMessageIds.add(clientUserMessageId)
          this.upsertConversationItem(runtime, {
            id: clientUserMessageId,
            kind: 'user',
            content: userInputContent(input),
            status: 'queued',
          })
        }

        for (const [messageId, queuedSubmissionId] of
          Array.from(runtime.queuedSubmissionIds.entries())) {
          if (queuedIds.has(queuedSubmissionId)) continue
          runtime.queuedSubmissionIds.delete(messageId)
          this.markUserMessageDelivered(runtime, messageId)
        }
        this.emit(runtime)
        if (!runtime.activeTurnId && runtime.status !== 'working') {
          void this.startNextQueued(runtime)
        }
      } catch {
        // Queue reconciliation is a repair path. A later queue/status event or
        // periodic client sync can retry without breaking the live thread.
      }
    })()
    runtime.queueRefreshInFlight = refresh
    void refresh.finally(() => {
      if (runtime.queueRefreshInFlight === refresh) {
        runtime.queueRefreshInFlight = undefined
      }
    })
    return refresh
  }

  private async startNextQueued(runtime: RuntimeSession): Promise<void> {
    if (runtime.queueStartInFlight || runtime.activeTurnId) return
    const next = Array.from(runtime.queuedSubmissionIds.entries()).find(
      ([messageId]) => runtime.items.get(messageId)?.status === 'queued'
    )
    if (!next) return

    const [messageId, queuedSubmissionId] = next
    runtime.queueStartInFlight = true
    runtime.status = 'working'
    this.emit(runtime)
    try {
      const response = await runtime.client.request<{ turn?: Record<string, unknown> }>(
        'thread/queue/start',
        { threadId: runtime.threadId, queuedSubmissionId }
      )
      runtime.queuedSubmissionIds.delete(messageId)
      const turn = asRecord(response.turn)
      const turnId = asString(turn?.id)
      if (!turnId) {
        throw new Error('Codex App Server did not start the queued submission')
      }
      this.loadTurns(runtime, [turn])
      this.markUserMessageDelivered(runtime, messageId)
      runtime.activeTurnId = turnId
      runtime.status = 'working'
    } catch (error) {
      runtime.status = 'ready'
      this.failUserMessage(runtime, messageId, error)
    } finally {
      runtime.queueStartInFlight = false
      this.emit(runtime)
      if (!runtime.activeTurnId && runtime.status !== 'working') {
        void this.startNextQueued(runtime)
      }
    }
  }

  private appendDelta(
    runtime: RuntimeSession,
    params: Record<string, unknown>,
    kind: AgentConversationItem['kind']
  ): AgentConversationDelta | null {
    const id = asString(params.itemId)
    const delta = asString(params.delta)
    if (!id || !delta) return null
    const current = runtime.items.get(id)
    if (!current) runtime.itemOrder.push(id)
    runtime.items.set(id, {
      id,
      kind: current?.kind ?? kind,
      title: current?.title,
      status: current?.status ?? 'inProgress',
      content: `${current?.content ?? ''}${delta}`,
    })
    return {
      sessionId: runtime.session.id,
      itemId: id,
      kind: current?.kind ?? kind,
      delta,
    }
  }

  private snapshot(runtime: RuntimeSession): AgentConversationSnapshot {
    return {
      sessionId: runtime.session.id,
      threadId: runtime.threadId,
      revision: runtime.revision,
      model: runtime.model,
      models: runtime.models,
      status: runtime.status,
      activeTurnId: runtime.activeTurnId,
      items: runtime.itemOrder.flatMap((id) => {
        const item = runtime.items.get(id)
        return item ? [item] : []
      }),
      pendingRequests: Array.from(runtime.pendingRequests.values()).map(
        ({ request }) => request
      ),
      error: runtime.error,
    }
  }

  private emit(runtime: RuntimeSession): void {
    runtime.revision += 1
    this.options.onSnapshot(this.snapshot(runtime))
  }
}

async function connectWithRetry(
  client: CodexAppServerClient,
  endpoint: string,
  cwd: string
): Promise<void> {
  if (endpoint === 'stdio://') {
    await client.connect(endpoint, { cwd })
    return
  }
  let lastError: unknown
  for (let attempt = 0; attempt < 30; attempt += 1) {
    try {
      await client.connect(endpoint, { cwd })
      return
    } catch (error) {
      lastError = error
      await Bun.sleep(100)
    }
  }
  throw lastError instanceof Error
    ? lastError
    : new Error('Timed out connecting to Codex App Server')
}

function normalizeModelOptions(rawModels: unknown): AgentModelOption[] {
  if (!Array.isArray(rawModels)) return []
  return rawModels.flatMap((rawModel) => {
    const model = asRecord(rawModel)
    const id = asString(model?.id) || asString(model?.model)
    if (!model || !id) return []
    return [{
      id,
      name: asString(model.displayName) || id,
      description: asString(model.description) || undefined,
      isDefault: model.isDefault === true,
    }]
  })
}

function normalizeItem(raw: unknown): AgentConversationItem | null {
  const item = asRecord(raw)
  const id = asString(item?.id)
  const type = asString(item?.type)
  if (!item || !id || !type) return null

  if (type === 'userMessage') {
    const content = Array.isArray(item.content)
      ? item.content.map((value) => {
          const input = asRecord(value)
          if (input?.type === 'text') return asString(input.text)
          if (input?.type === 'localImage') return `[Image: ${asString(input.path)}]`
          return ''
        }).filter(Boolean).join('\n')
      : ''
    return { id, kind: 'user', content }
  }
  if (type === 'agentMessage') {
    return { id, kind: 'assistant', content: asString(item.text) }
  }
  if (type === 'reasoning') {
    const summary = Array.isArray(item.summary)
      ? item.summary.filter((value): value is string => typeof value === 'string')
      : []
    return { id, kind: 'reasoning', content: summary.join('\n') }
  }
  if (type === 'plan') {
    return { id, kind: 'plan', content: asString(item.text) }
  }
  if (type === 'commandExecution') {
    return {
      id,
      kind: 'command',
      title: asString(item.command) || 'Command',
      content: asString(item.aggregatedOutput),
      status: asString(item.status) || undefined,
    }
  }
  if (type === 'fileChange') {
    const content = Array.isArray(item.changes)
      ? item.changes.map((rawChange) => {
          const change = asRecord(rawChange)
          const path = asString(change?.path)
          const kind = asString(change?.kind)
          const diff = asString(change?.diff)
          return [`${kind || 'update'} ${path}`.trim(), diff].filter(Boolean).join('\n')
        }).join('\n\n')
      : ''
    return {
      id,
      kind: 'file-change',
      title: 'File changes',
      content,
      status: asString(item.status) || undefined,
    }
  }
  if (type === 'mcpToolCall' || type === 'dynamicToolCall' || type === 'collabAgentToolCall') {
    return {
      id,
      kind: 'tool',
      title: asString(item.tool) || type,
      content: stringifyCompact(item.result ?? item.arguments ?? ''),
      status: asString(item.status) || undefined,
    }
  }
  return null
}

function userInputContent(input: Array<Record<string, unknown>>): string {
  return input.map((value) => {
    if (value.type === 'text') return asString(value.text)
    if (value.type === 'localImage') return `[Image: ${asString(value.path)}]`
    if (value.type === 'localAudio') return `[Audio: ${asString(value.path)}]`
    return value.path ? `[Attachment: ${asString(value.path)}]` : ''
  }).filter(Boolean).join('\n')
}

function threadStatus(raw: unknown): AgentConversationSnapshot['status'] {
  const status = asRecord(raw)
  return status?.type === 'active' ? 'working' : 'ready'
}

function readMessage(value: Record<string, unknown>): string {
  const error = asRecord(value.error)
  return asString(value.message) || asString(error?.message)
}

function stringifyCompact(value: unknown): string {
  if (typeof value === 'string') return value
  try {
    return JSON.stringify(value, null, 2)
  } catch {
    return String(value)
  }
}

function asRecord(value: unknown): Record<string, unknown> | null {
  return value && typeof value === 'object' && !Array.isArray(value)
    ? value as Record<string, unknown>
    : null
}

function asString(value: unknown): string {
  return typeof value === 'string' ? value : ''
}

function normalizeThreadName(value: unknown): string {
  return asString(value)
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, MAX_THREAD_NAME_LENGTH)
}
