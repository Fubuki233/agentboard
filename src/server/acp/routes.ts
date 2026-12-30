/**
 * Hono HTTP + SSE routes for ACP agents and chat sessions.
 * Mounted under `/api` in src/server/index.ts.
 */
import { Hono, type Context } from 'hono'
import type { ChatAttachment } from '../../shared/acp'
import { AcpAgentError } from './process'
import { progressRoot, readProgressJobs } from './progressJobs'
import { readQuestionAnswers } from './questions'
import type { AcpChatService } from './service'

const DEFAULT_DETAIL_MESSAGE_LIMIT = 30
const GZIP_MIN_BYTES = 2048

function jsonMaybeGzip(c: Context, payload: unknown, status: 200 | 201 | 202 = 200): Response {
  const json = JSON.stringify(payload)
  const acceptEncoding = c.req.header('accept-encoding') ?? ''
  if (json.length >= GZIP_MIN_BYTES && /\bgzip\b/i.test(acceptEncoding)) {
    const gz = Bun.gzipSync(new TextEncoder().encode(json))
    return new Response(gz, {
      status,
      headers: {
        'Content-Type': 'application/json; charset=utf-8',
        'Content-Encoding': 'gzip',
        Vary: 'Accept-Encoding',
      },
    })
  }
  return new Response(json, {
    status,
    headers: {
      'Content-Type': 'application/json; charset=utf-8',
      Vary: 'Accept-Encoding',
    },
  })
}

export interface AcpRoutesDeps {
  chatService: AcpChatService
  resolveSystemUser: (requested?: string) => string | null
  defaultCwd: (systemUser: string) => string
}

export function createAcpRoutes(deps: AcpRoutesDeps): Hono {
  const app = new Hono()

  const getUser = (requested?: string | null): string | null =>
    deps.resolveSystemUser(requested?.trim() || undefined)

  const getBodyOrQueryUser = (bodyUser: unknown, c: Context): string | null =>
    getUser(
      typeof bodyUser === 'string' && bodyUser.trim()
        ? bodyUser
        : c.req.query('systemUser')
    )

  app.get('/acp/agents', (c) => {
    const systemUser = getUser(c.req.query('systemUser'))
    if (!systemUser) return c.json({ error: 'System user is not allowed.' }, 403)
    return c.json({ agents: deps.chatService.listAgents(systemUser) })
  })

  app.get('/acp/status', (c) => {
    const systemUser = getUser(c.req.query('systemUser'))
    if (!systemUser) return c.json({ error: 'System user is not allowed.' }, 403)
    return c.json(deps.chatService.getRuntimeStatus())
  })

  app.get('/chats', (c) => {
    const systemUser = getUser(c.req.query('systemUser'))
    if (!systemUser) return c.json({ error: 'System user is not allowed.' }, 403)
    const slot = c.req.query('slot')
    const includeArchived = c.req.query('archived') === '1' || c.req.query('archived') === 'true'
    const chats = deps.chatService.listChats({
      systemUser,
      slot: slot === undefined ? undefined : slot,
      includeArchived,
    })
    return c.json({ chats })
  })

  app.post('/chats', async (c) => {
    let body: {
      systemUser?: unknown
      slot?: unknown
      agentId?: unknown
      cwd?: unknown
      title?: unknown
      acpSessionId?: unknown
    }
    try {
      body = await c.req.json()
    } catch {
      return c.json({ error: 'Invalid JSON body.' }, 400)
    }

    const systemUser = getBodyOrQueryUser(body.systemUser, c)
    if (!systemUser) return c.json({ error: 'System user is not allowed.' }, 403)

    const agentId = typeof body.agentId === 'string' && body.agentId.trim() ? body.agentId.trim() : 'agy'
    const cwd =
      typeof body.cwd === 'string' && body.cwd.trim()
        ? body.cwd.trim()
        : deps.defaultCwd(systemUser)
    const slot = typeof body.slot === 'string' && body.slot.trim() ? body.slot.trim() : null
    const title = typeof body.title === 'string' ? body.title : undefined
    const acpSessionId =
      typeof body.acpSessionId === 'string' && body.acpSessionId.trim()
        ? body.acpSessionId.trim()
        : undefined

    try {
      const chat = deps.chatService.createChat({
        systemUser,
        slot,
        agentId,
        cwd,
        title,
        acpSessionId,
      })
      return c.json({ chat }, 201)
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err)
      return c.json({ error: msg }, err instanceof AcpAgentError ? 400 : 500)
    }
  })

  app.get('/chats/:id', (c) => {
    const systemUser = getUser(c.req.query('systemUser'))
    if (!systemUser) return c.json({ error: 'System user is not allowed.' }, 403)
    const rawLimit = c.req.query('limit')
    const limit =
      rawLimit === 'all' || rawLimit === '0'
        ? 0
        : rawLimit && /^\d+$/.test(rawLimit)
          ? Number(rawLimit)
          : DEFAULT_DETAIL_MESSAGE_LIMIT
    const detail = deps.chatService.getChatDetail(c.req.param('id'), systemUser, { limit })
    if (!detail) return c.json({ error: 'Chat not found.' }, 404)
    return jsonMaybeGzip(c, { chat: detail })
  })

  app.get('/chats/:id/messages', (c) => {
    const systemUser = getUser(c.req.query('systemUser'))
    if (!systemUser) return c.json({ error: 'System user is not allowed.' }, 403)
    const beforeId = c.req.query('before')?.trim() || undefined
    const afterId = c.req.query('after')?.trim() || undefined
    const rawLimit = c.req.query('limit')
    const limit =
      rawLimit && /^\d+$/.test(rawLimit) ? Number(rawLimit) : DEFAULT_DETAIL_MESSAGE_LIMIT
    const page = deps.chatService.listChatMessagesPage(c.req.param('id'), systemUser, {
      beforeId,
      afterId,
      limit,
    })
    if (!page) return c.json({ error: 'Chat not found.' }, 404)
    return jsonMaybeGzip(c, page)
  })

  app.get('/chats/:id/stream-load', (c) => {
    const systemUser = getUser(c.req.query('systemUser'))
    if (!systemUser) return c.json({ error: 'System user is not allowed.' }, 403)
    const order = c.req.query('order') === 'forward' ? 'forward' : 'reverse'
    const anchorId = c.req.query('anchor')?.trim() || undefined
    const afterId = c.req.query('after')?.trim() || undefined
    const rawLimit = c.req.query('limit')
    const rawFirstChunk = c.req.query('firstChunk')
    const rawChunkSize = c.req.query('chunkSize')
    const limit =
      rawLimit && /^\d+$/.test(rawLimit) ? Number(rawLimit) : DEFAULT_DETAIL_MESSAGE_LIMIT
    const firstChunkSize =
      rawFirstChunk && /^\d+$/.test(rawFirstChunk) ? Number(rawFirstChunk) : 3
    const chunkSize =
      rawChunkSize && /^\d+$/.test(rawChunkSize) ? Number(rawChunkSize) : 6

    const generator = deps.chatService.streamChatLoadFrames(c.req.param('id'), systemUser, {
      order,
      anchorId,
      afterId,
      limit,
      firstChunkSize,
      chunkSize,
    })
    if (!generator) return c.json({ error: 'Chat not found.' }, 404)

    const encoder = new TextEncoder()
    let cancelled = false
    const stream = new ReadableStream<Uint8Array>({
      async start(controller) {
        try {
          let emitted = 0
          for (const frame of generator) {
            if (cancelled) break
            controller.enqueue(encoder.encode(`${JSON.stringify(frame)}\n`))
            emitted += 1
            // Flush meta + first chunk back-to-back immediately, then yield between
            // subsequent chunks so the runtime flushes the first visible messages right away.
            if (emitted >= 2) {
              await new Promise<void>((resolve) => setTimeout(resolve, 0))
            }
          }
          if (!cancelled) controller.close()
        } catch (err) {
          if (!cancelled) controller.error(err)
        }
      },
      cancel() {
        cancelled = true
        try {
          generator.return(undefined)
        } catch {
          // ignore
        }
      },
    })

    return new Response(stream, {
      status: 200,
      headers: {
        'Content-Type': 'application/x-ndjson; charset=utf-8',
        'Cache-Control': 'no-cache, no-transform',
        'X-Accel-Buffering': 'no',
      },
    })
  })

  app.get('/chats/:id/projection', (c) => {
    const systemUser = getUser(c.req.query('systemUser'))
    if (!systemUser) return c.json({ error: 'System user is not allowed.' }, 403)
    const projection = deps.chatService.getChatProjection(c.req.param('id'), systemUser)
    if (!projection) return c.json({ error: 'Chat not found.' }, 404)
    return jsonMaybeGzip(c, { projection })
  })

  app.get('/chats/:id/turns/:messageId/diffs', (c) => {
    const systemUser = getUser(c.req.query('systemUser'))
    if (!systemUser) return c.json({ error: 'System user is not allowed.' }, 403)
    const diff = deps.chatService.getTurnDiffs(
      c.req.param('id'),
      c.req.param('messageId'),
      systemUser
    )
    if (!diff) return c.json({ error: 'Turn not found.' }, 404)
    return jsonMaybeGzip(c, { diff })
  })

  app.get('/chats/:id/snapshot', (c) => {
    const systemUser = getUser(c.req.query('systemUser'))
    if (!systemUser) return c.json({ error: 'System user is not allowed.' }, 403)
    const snapshot = deps.chatService.getChatSnapshot(c.req.param('id'), systemUser)
    if (!snapshot) return c.json({ error: 'Chat not found.' }, 404)
    return jsonMaybeGzip(c, { snapshot })
  })

  app.patch('/chats/:id', async (c) => {
    let body: {
      systemUser?: unknown
      title?: unknown
      pinned?: unknown
      archived?: unknown
      modeId?: unknown
      configOption?: { id?: unknown; value?: unknown }
    }
    try {
      body = await c.req.json()
    } catch {
      return c.json({ error: 'Invalid JSON body.' }, 400)
    }

    const systemUser = getBodyOrQueryUser(body.systemUser, c)
    if (!systemUser) return c.json({ error: 'System user is not allowed.' }, 403)

    const configOption =
      body.configOption &&
      typeof body.configOption.id === 'string' &&
      (typeof body.configOption.value === 'string' || typeof body.configOption.value === 'boolean')
        ? { id: body.configOption.id, value: body.configOption.value }
        : undefined

    try {
      const updated = await deps.chatService.updateChat(c.req.param('id'), systemUser, {
        title: typeof body.title === 'string' ? body.title : undefined,
        pinned: typeof body.pinned === 'boolean' ? body.pinned : undefined,
        archived: typeof body.archived === 'boolean' ? body.archived : undefined,
        modeId: typeof body.modeId === 'string' ? body.modeId : undefined,
        configOption,
      })
      if (!updated) return c.json({ error: 'Chat not found.' }, 404)
      return c.json({ chat: updated })
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err)
      return c.json({ error: msg }, err instanceof AcpAgentError ? 400 : 500)
    }
  })

  app.delete('/chats/:id', (c) => {
    const systemUser = getUser(c.req.query('systemUser'))
    if (!systemUser) return c.json({ error: 'System user is not allowed.' }, 403)
    const deleted = deps.chatService.deleteChat(c.req.param('id'), systemUser)
    if (!deleted) return c.json({ error: 'Chat not found.' }, 404)
    return c.json({ ok: true })
  })

  app.post('/chats/:id/fork', async (c) => {
    const systemUser = getUser(c.req.query('systemUser'))
    if (!systemUser) return c.json({ error: 'System user is not allowed.' }, 403)
    const chat = await deps.chatService.forkChat(c.req.param('id'), systemUser)
    if (!chat) return c.json({ error: 'Chat not found.' }, 404)
    return c.json({ chat }, 201)
  })

  app.post('/chats/:id/reset', async (c) => {
    const systemUser = getUser(c.req.query('systemUser'))
    if (!systemUser) return c.json({ error: 'System user is not allowed.' }, 403)
    const result = await deps.chatService.resetContext(c.req.param('id'), systemUser)
    if (!result) return c.json({ error: 'Chat not found.' }, 404)
    return c.json(result)
  })

  app.get('/chats/:id/resumable', async (c) => {
    const systemUser = getUser(c.req.query('systemUser'))
    if (!systemUser) return c.json({ error: 'System user is not allowed.' }, 403)
    const allCwds = c.req.query('all') === '1' || c.req.query('all') === 'true'
    const sessions = await deps.chatService.listResumableSessions(
      c.req.param('id'),
      systemUser,
      { allCwds }
    )
    if (!sessions) return c.json({ error: 'Chat not found.' }, 404)
    return c.json({ sessions })
  })

  app.post('/chats/:id/resume', async (c) => {
    let body: {
      systemUser?: unknown
      sessionId?: unknown
      targetChatId?: unknown
      title?: unknown
      cwd?: unknown
    }
    try {
      body = await c.req.json()
    } catch {
      return c.json({ error: 'Invalid JSON body.' }, 400)
    }

    const systemUser = getBodyOrQueryUser(body.systemUser, c)
    if (!systemUser) return c.json({ error: 'System user is not allowed.' }, 403)

    try {
      const result = await deps.chatService.resumeSession(c.req.param('id'), systemUser, {
        sessionId: typeof body.sessionId === 'string' ? body.sessionId : undefined,
        targetChatId: typeof body.targetChatId === 'string' ? body.targetChatId : undefined,
        title: typeof body.title === 'string' ? body.title : undefined,
        cwd: typeof body.cwd === 'string' ? body.cwd : undefined,
      })
      if (!result) return c.json({ error: 'Chat not found.' }, 404)
      return c.json(result)
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err)
      return c.json({ error: msg }, err instanceof AcpAgentError ? 400 : 500)
    }
  })

  app.post('/chats/:id/messages', async (c) => {
    let body: {
      systemUser?: unknown
      text?: unknown
      attachments?: unknown
      mode?: unknown
      clientMessageId?: unknown
    }
    try {
      body = await c.req.json()
    } catch {
      return c.json({ error: 'Invalid JSON body.' }, 400)
    }

    const systemUser = getBodyOrQueryUser(body.systemUser, c)
    if (!systemUser) return c.json({ error: 'System user is not allowed.' }, 403)

    const text = typeof body.text === 'string' ? body.text : ''
    const attachments: ChatAttachment[] = Array.isArray(body.attachments)
      ? body.attachments
          .filter((a): a is Record<string, unknown> => Boolean(a && typeof a === 'object'))
          .map((a) => ({
            id: String(a.id ?? a.path ?? ''),
            name: String(a.name ?? ''),
            path: String(a.path ?? ''),
            mime: typeof a.mime === 'string' ? a.mime : undefined,
            size: typeof a.size === 'number' ? a.size : undefined,
          }))
          .filter((a) => a.path.length > 0)
      : []

    const mode =
      body.mode === 'steer' || body.mode === 'interrupt' || body.mode === 'queue'
        ? body.mode
        : undefined

    try {
      const result = await deps.chatService.sendMessage(c.req.param('id'), systemUser, {
        text,
        attachments,
        mode,
        clientMessageId:
          typeof body.clientMessageId === 'string' && body.clientMessageId.length <= 100
            ? body.clientMessageId
            : undefined,
      })
      return c.json(result, 202)
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err)
      return c.json({ error: msg }, err instanceof AcpAgentError ? 409 : 500)
    }
  })

  app.delete('/chats/:id/queue/:queuedId', (c) => {
    const systemUser = getUser(c.req.query('systemUser'))
    if (!systemUser) return c.json({ error: 'System user is not allowed.' }, 403)
    const result = deps.chatService.removeQueuedMessage(
      c.req.param('id'),
      systemUser,
      c.req.param('queuedId')
    )
    if (!result) return c.json({ error: 'Chat not found.' }, 404)
    return c.json(result)
  })

  app.post('/chats/:id/queue/:queuedId/interrupt', async (c) => {
    const systemUser = getUser(c.req.query('systemUser'))
    if (!systemUser) return c.json({ error: 'System user is not allowed.' }, 403)
    const result = await deps.chatService.promoteQueuedMessage(
      c.req.param('id'),
      systemUser,
      c.req.param('queuedId')
    )
    if (!result) return c.json({ error: 'Chat not found.' }, 404)
    return c.json(result, 202)
  })

  app.get('/chats/:id/stream', (c) => {
    const systemUser = getUser(c.req.query('systemUser'))
    if (!systemUser) return c.json({ error: 'System user is not allowed.' }, 403)

    const chatId = c.req.param('id')
    const encoder = new TextEncoder()

    const stream = new ReadableStream<Uint8Array>({
      start(controller) {
        let closed = false
        const safeClose = () => {
          if (closed) return
          closed = true
          try {
            controller.close()
          } catch {
            // Ignore double-close.
          }
        }

        const sendEvent = (payload: unknown) => {
          if (closed) return
          try {
            controller.enqueue(encoder.encode(`data: ${JSON.stringify(payload)}\n\n`))
          } catch {
            safeClose()
          }
        }

        const unsub = deps.chatService.subscribeStream(chatId, systemUser, (event) => {
          sendEvent(event)
          if (event.type === 'end') {
            safeClose()
          }
        })

        if (!unsub) {
          sendEvent({ type: 'end', reconcile: true })
          safeClose()
          return
        }

        const heartbeat = setInterval(() => {
          if (closed) return
          try {
            controller.enqueue(encoder.encode(': ping\n\n'))
          } catch {
            safeClose()
          }
        }, 15_000)

        c.req.raw.signal.addEventListener(
          'abort',
          () => {
            clearInterval(heartbeat)
            unsub()
            safeClose()
          },
          { once: true }
        )
      },
    })

    return new Response(stream, {
      headers: {
        'Content-Type': 'text/event-stream; charset=utf-8',
        'Cache-Control': 'no-cache, no-transform',
        Connection: 'keep-alive',
        'X-Accel-Buffering': 'no',
      },
    })
  })

  app.post('/chats/:id/permission', async (c) => {
    let body: { systemUser?: unknown; requestId?: unknown; optionId?: unknown }
    try {
      body = await c.req.json()
    } catch {
      return c.json({ error: 'Invalid JSON body.' }, 400)
    }

    const systemUser = getBodyOrQueryUser(body.systemUser, c)
    if (!systemUser) return c.json({ error: 'System user is not allowed.' }, 403)
    const requestId = typeof body.requestId === 'string' ? body.requestId : ''
    const optionId = typeof body.optionId === 'string' ? body.optionId : null
    if (!requestId) return c.json({ error: 'requestId is required.' }, 400)

    const ok = deps.chatService.answerPermission(c.req.param('id'), systemUser, requestId, optionId)
    if (!ok) return c.json({ error: 'No matching permission request.' }, 404)
    return c.json({ ok: true })
  })

  app.post('/chats/:id/question', async (c) => {
    let body: { systemUser?: unknown; requestId?: unknown; answers?: unknown }
    try {
      body = await c.req.json()
    } catch {
      return c.json({ error: 'Invalid JSON body.' }, 400)
    }

    const systemUser = getBodyOrQueryUser(body.systemUser, c)
    if (!systemUser) return c.json({ error: 'System user is not allowed.' }, 403)
    const requestId = typeof body.requestId === 'string' ? body.requestId : ''
    if (!requestId) return c.json({ error: 'requestId is required.' }, 400)
    const answers = body.answers === null ? null : readQuestionAnswers(body.answers)
    if (body.answers !== null && !answers) return c.json({ error: 'answers is invalid.' }, 400)

    const outcome = deps.chatService.answerQuestion(c.req.param('id'), systemUser, requestId, answers)
    if (outcome === 'not_found') return c.json({ error: '这个提问已经结束' }, 404)
    if (outcome === 'invalid') return c.json({ error: '答案与选项不符' }, 400)
    return c.json({ ok: true })
  })

  app.post('/chats/:id/stop', (c) => {
    const systemUser = getUser(c.req.query('systemUser'))
    if (!systemUser) return c.json({ error: 'System user is not allowed.' }, 403)
    const ok = deps.chatService.stopTurn(c.req.param('id'), systemUser)
    return c.json({ ok })
  })

  app.get('/chats/:id/tasks', (c) => {
    const systemUser = getUser(c.req.query('systemUser'))
    if (!systemUser) return c.json({ error: 'System user is not allowed.' }, 403)
    const tasks = deps.chatService.listBackgroundTasks(c.req.param('id'), systemUser)
    if (!tasks) return c.json({ error: 'Chat not found.' }, 404)
    return c.json({ tasks })
  })

  app.get('/chats/:id/tasks/:taskId/output', async (c) => {
    const systemUser = getUser(c.req.query('systemUser'))
    if (!systemUser) return c.json({ error: 'System user is not allowed.' }, 403)
    const result = await deps.chatService.getBackgroundTaskOutput(
      c.req.param('id'),
      systemUser,
      c.req.param('taskId')
    )
    if (!result) return c.json({ error: 'Task not found.' }, 404)
    return c.json(result)
  })

  app.post('/chats/:id/tasks/:taskId/stop', async (c) => {
    const systemUser = getUser(c.req.query('systemUser'))
    if (!systemUser) return c.json({ error: 'System user is not allowed.' }, 403)
    const result = await deps.chatService.stopBackgroundTask(
      c.req.param('id'),
      systemUser,
      c.req.param('taskId')
    )
    if (!result) return c.json({ error: 'Chat not found.' }, 404)
    return c.json(result)
  })

  // Progress that scripts of this chat report through the barkeep plugin.
  app.get('/chats/:id/progress', async (c) => {
    const systemUser = getUser(c.req.query('systemUser'))
    if (!systemUser) return c.json({ error: 'System user is not allowed.' }, 403)
    const chat = deps.chatService.getOwnedChat(c.req.param('id'), systemUser)
    if (!chat) return c.json({ error: 'Chat not found.' }, 404)
    const snapshot = await readProgressJobs({
      root: progressRoot(),
      sessionId: chat.acpSessionId,
      all: c.req.query('scope') === 'all',
    })
    return jsonMaybeGzip(c, snapshot)
  })

  registerCliRoutes(app, deps, getUser, getBodyOrQueryUser)

  return app
}

/** Routes of the chat's local CLI commands answered by the agent (see cliCommands.ts). */
function registerCliRoutes(
  app: Hono,
  deps: AcpRoutesDeps,
  getUser: (requested?: string | null) => string | null,
  getBodyOrQueryUser: (bodyUser: unknown, c: Context) => string | null
): void {
  const cli = () => deps.chatService.cli
  const fail = (c: Context, err: unknown) =>
    c.json(
      { error: err instanceof Error ? err.message : String(err) },
      err instanceof AcpAgentError ? 409 : 500
    )

  app.get('/chats/:id/cli/status', async (c) => {
    const systemUser = getUser(c.req.query('systemUser'))
    if (!systemUser) return c.json({ error: 'System user is not allowed.' }, 403)
    try {
      const status = await cli().status(c.req.param('id'), systemUser)
      if (!status) return c.json({ error: 'Chat not found.' }, 404)
      return c.json(status)
    } catch (err) {
      return fail(c, err)
    }
  })

  app.get('/chats/:id/cli/usage', (c) => {
    const systemUser = getUser(c.req.query('systemUser'))
    if (!systemUser) return c.json({ error: 'System user is not allowed.' }, 403)
    const result = cli().usage(c.req.param('id'), systemUser)
    if (!result) return c.json({ error: 'Chat not found.' }, 404)
    return c.json(result)
  })

  app.get('/chats/:id/cli/login-methods', async (c) => {
    const systemUser = getUser(c.req.query('systemUser'))
    if (!systemUser) return c.json({ error: 'System user is not allowed.' }, 403)
    try {
      const result = await cli().loginMethods(c.req.param('id'), systemUser)
      if (!result) return c.json({ error: 'Chat not found.' }, 404)
      return c.json(result)
    } catch (err) {
      return fail(c, err)
    }
  })

  app.post('/chats/:id/cli/logout', async (c) => {
    const systemUser = getUser(c.req.query('systemUser'))
    if (!systemUser) return c.json({ error: 'System user is not allowed.' }, 403)
    try {
      const result = await cli().logout(c.req.param('id'), systemUser)
      if (!result) return c.json({ error: 'Chat not found.' }, 404)
      return c.json(result)
    } catch (err) {
      return fail(c, err)
    }
  })

  app.get('/chats/:id/cli/rewind-points', async (c) => {
    const systemUser = getUser(c.req.query('systemUser'))
    if (!systemUser) return c.json({ error: 'System user is not allowed.' }, 403)
    try {
      const result = await cli().listRewindPoints(c.req.param('id'), systemUser)
      if (!result) return c.json({ error: 'Chat not found.' }, 404)
      return c.json(result)
    } catch (err) {
      return fail(c, err)
    }
  })

  app.post('/chats/:id/cli/rewind', async (c) => {
    let body: { systemUser?: unknown; cursorId?: unknown }
    try {
      body = await c.req.json()
    } catch {
      return c.json({ error: 'Invalid JSON body.' }, 400)
    }
    const systemUser = getBodyOrQueryUser(body.systemUser, c)
    if (!systemUser) return c.json({ error: 'System user is not allowed.' }, 403)
    const cursorId = typeof body.cursorId === 'string' ? body.cursorId.trim() : ''
    if (!cursorId) return c.json({ error: 'cursorId is required.' }, 400)
    try {
      const result = await cli().rewind(c.req.param('id'), systemUser, cursorId)
      if (!result) return c.json({ error: 'Chat not found.' }, 404)
      return c.json(result)
    } catch (err) {
      return fail(c, err)
    }
  })
}
