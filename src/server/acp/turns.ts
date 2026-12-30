/**
 * ActiveTurn tracks one in-progress ACP reply: accumulates structured ChatParts
 * from `session/update` notifications, manages pending permission requests and
 * Claude's option questions, and replays events to SSE subscribers so page reloads pick up the stream cleanly.
 */
import crypto from 'node:crypto'
import type {
  ChatDiffBlock,
  ChatMessage,
  ChatPart,
  ChatPermissionOption,
  ChatQuestionAnswers,
  ChatStreamEvent,
  ChatToolLocation,
  QueuedChatMessage,
} from '../../shared/acp'
import { parseQuestionForm, questionFormContent } from './questions'

const PERMISSION_TIMEOUT_MS = 10 * 60 * 1000
const MAX_TOOL_INPUT_CHARS = 4_000
const MAX_TOOL_OUTPUT_CHARS = 6_000
const MAX_DIFF_SIDE_CHARS = 4_000

function truncateText(value: string, maxChars: number): string {
  if (value.length <= maxChars) return value
  const omitted = value.length - maxChars
  return `${value.slice(0, maxChars)}\n…(已省略 ${omitted} 字符)`
}

export function compactDiffBlock(diff: ChatDiffBlock): ChatDiffBlock {
  const oldText = diff.oldText ?? ''
  const newText = diff.newText ?? ''
  if (oldText.length <= MAX_DIFF_SIDE_CHARS && newText.length <= MAX_DIFF_SIDE_CHARS) {
    return diff
  }

  let nextOld = oldText
  let nextNew = newText
  if (oldText && newText) {
    const oldLines = oldText.split('\n')
    const newLines = newText.split('\n')
    let prefix = 0
    const minLen = Math.min(oldLines.length, newLines.length)
    while (prefix < minLen && oldLines[prefix] === newLines[prefix]) {
      prefix += 1
    }
    let suffix = 0
    while (
      suffix < minLen - prefix &&
      oldLines[oldLines.length - 1 - suffix] === newLines[newLines.length - 1 - suffix]
    ) {
      suffix += 1
    }
    if (prefix > 3 || suffix > 3) {
      const ctx = 3
      const oldStart = Math.max(0, prefix - ctx)
      const oldEnd = Math.min(oldLines.length, oldLines.length - Math.max(0, suffix - ctx))
      const newStart = Math.max(0, prefix - ctx)
      const newEnd = Math.min(newLines.length, newLines.length - Math.max(0, suffix - ctx))
      nextOld = oldLines.slice(oldStart, oldEnd).join('\n')
      nextNew = newLines.slice(newStart, newEnd).join('\n')
    }
  }

  return {
    path: diff.path,
    oldText: diff.oldText !== undefined ? truncateText(nextOld, MAX_DIFF_SIDE_CHARS) : undefined,
    newText: truncateText(nextNew, MAX_DIFF_SIDE_CHARS),
  }
}

export function compactChatParts(parts: ChatPart[]): ChatPart[] {
  let changed = false
  const out = parts.map((part) => {
    if (part.type !== 'tool') return part
    const nextInput =
      part.input && part.input.length > MAX_TOOL_INPUT_CHARS
        ? truncateText(part.input, MAX_TOOL_INPUT_CHARS)
        : part.input
    const nextOutput =
      part.output && part.output.length > MAX_TOOL_OUTPUT_CHARS
        ? truncateText(part.output, MAX_TOOL_OUTPUT_CHARS)
        : part.output
    let nextDiffs = part.diffs
    if (part.diffs && part.diffs.length > 0) {
      let diffChanged = false
      const mapped = part.diffs.map((d) => {
        const compacted = compactDiffBlock(d)
        if (compacted !== d) diffChanged = true
        return compacted
      })
      if (diffChanged) nextDiffs = mapped
    }
    if (nextInput !== part.input || nextOutput !== part.output || nextDiffs !== part.diffs) {
      changed = true
      return {
        ...part,
        input: nextInput,
        output: nextOutput,
        diffs: nextDiffs,
      }
    }
    return part
  })
  return changed ? out : parts
}

interface PendingQuestion {
  part: Extract<ChatPart, { type: 'permission' }>
  resolve: (optionId: string | null) => void
  timer: ReturnType<typeof setTimeout>
  deadline: number
}

type QuestionPart = Extract<ChatPart, { type: 'question' }>

/** The answer to an ACP `elicitation/create` request. */
export type QuestionFormResult =
  | { action: 'accept'; content: Record<string, string | string[]> }
  | { action: 'decline' }
  | { action: 'cancel' }

interface PendingForm {
  part: QuestionPart
  /** The turn that shows the question now; steering hands it to the next one. */
  owner: ActiveTurn
  resolve: (result: QuestionFormResult) => void
}

export type StreamListener = (event: ChatStreamEvent) => void

/** Open requests to the user have their own event, so clients can alert at once. */
function partEvent(part: ChatPart): ChatStreamEvent {
  if (part.type === 'permission' && part.status === 'pending') {
    return { type: 'permission', part: { ...part } }
  }
  if (part.type === 'question' && part.status === 'pending') {
    return { type: 'question', part: { ...part } }
  }
  return { type: 'part', part: { ...part } }
}

export class ActiveTurn {
  readonly chatId: string
  readonly startedAt: number = Date.now()
  readonly parts: ChatPart[] = []
  readonly touchedPaths: string[] = []
  done = false
  cancelled = false
  /** When true, cancelling this turn (e.g. mid-turn insert on an agent without native steering) still drains the queued message immediately. */
  drainOnCancel = false
  handedOff = false
  autonomous = false
  onAskPermission: ((title: string) => void) | null = null

  private partSeq = 0
  private lastTextMessageId: string | null = null
  private readonly partStartTimes = new Map<string, number>()
  private readonly questions = new Map<string, PendingQuestion>()
  private readonly forms = new Map<string, PendingForm>()
  /** Tool calls of questions that were settled in an earlier turn: their late updates are not shown again. */
  private readonly settledAskIds = new Set<string>()
  private readonly listeners = new Set<StreamListener>()
  private latestModes: Extract<ChatStreamEvent, { type: 'modes' }> | null = null
  private latestConfig: Extract<ChatStreamEvent, { type: 'config' }> | null = null
  private latestCommands: Extract<ChatStreamEvent, { type: 'commands' }> | null = null
  private latestTitle: Extract<ChatStreamEvent, { type: 'title' }> | null = null
  private latestQueue: Extract<ChatStreamEvent, { type: 'queue_update' }> | null = null
  private latestTasks: Extract<ChatStreamEvent, { type: 'tasks' }> | null = null
  private readonly notices: Array<Extract<ChatStreamEvent, { type: 'notice' }>> = []
  private readonly errors: Array<Extract<ChatStreamEvent, { type: 'error' }>> = []
  private endEvent: Extract<ChatStreamEvent, { type: 'end' }> | null = null

  constructor(chatId: string) {
    this.chatId = chatId
  }

  get seconds(): number {
    return Number(((Date.now() - this.startedAt) / 1000).toFixed(2))
  }

  /** The turn waits for the user: a permission request or an option question is open. */
  get waitingPermission(): boolean {
    return this.questions.size > 0 || this.forms.size > 0
  }

  get waitingQuestion(): boolean {
    return this.forms.size > 0
  }

  get plainText(): string {
    return this.parts
      .filter((p): p is Extract<ChatPart, { type: 'text' }> => p.type === 'text')
      .map((p) => p.text)
      .join('\n\n')
      .trim()
  }

  /**
   * Replays a compact O(parts) snapshot to newly attached SSE subscribers instead
   * of replaying tens of thousands of historical token deltas and task ticks,
   * preventing multi-second main-thread freezes on reconnect during long turns.
   */
  subscribe(listener: StreamListener): () => void {
    listener({ type: 'turn_start', chatId: this.chatId, startedAt: this.startedAt })
    for (const part of compactChatParts(this.parts)) {
      listener(partEvent(part))
    }
    if (this.latestConfig) listener(this.latestConfig)
    if (this.latestModes) listener(this.latestModes)
    if (this.latestCommands) listener(this.latestCommands)
    if (this.latestTitle) listener(this.latestTitle)
    if (this.latestQueue) listener(this.latestQueue)
    if (this.latestTasks) listener(this.latestTasks)
    for (const notice of this.notices) listener(notice)
    for (const err of this.errors) listener(err)
    if (this.endEvent) {
      listener(this.endEvent)
    }
    if (this.done) {
      return () => undefined
    }
    this.listeners.add(listener)
    return () => {
      this.listeners.delete(listener)
    }
  }

  emit(event: ChatStreamEvent): void {
    switch (event.type) {
      case 'modes':
        this.latestModes = event
        break
      case 'config':
        this.latestConfig = event
        break
      case 'commands':
        this.latestCommands = event
        break
      case 'title':
        this.latestTitle = event
        break
      case 'queue_update':
        this.latestQueue = event
        break
      case 'tasks':
        this.latestTasks = event
        break
      case 'notice':
        this.notices.push(event)
        if (this.notices.length > 20) this.notices.shift()
        break
      case 'error':
        this.errors.push(event)
        if (this.errors.length > 20) this.errors.shift()
        break
      case 'end':
        this.endEvent = event
        break
      default:
        break
    }
    for (const listener of this.listeners) {
      try {
        listener(event)
      } catch {
        // Ignore subscriber error on disconnected stream.
      }
    }
  }

  touchPath(filePath: string): void {
    if (filePath && !this.touchedPaths.includes(filePath)) {
      this.touchedPaths.push(filePath)
    }
  }

  applyUpdate(update: Record<string, unknown>): void {
    const kind = typeof update.sessionUpdate === 'string' ? update.sessionUpdate : ''
    switch (kind) {
      case 'agent_message_chunk': {
        const text = extractContentText(update.content)
        if (!text) return
        this.closeActiveThought()
        const last = this.parts[this.parts.length - 1]
        // Text of another message, such as the tail of an interrupted one, is its own paragraph.
        const messageId = typeof update.messageId === 'string' ? update.messageId : null
        const isNewMessage = Boolean(
          messageId && this.lastTextMessageId && messageId !== this.lastTextMessageId
        )
        this.lastTextMessageId = messageId
        if (last && last.type === 'text' && !isNewMessage) {
          last.text += text
          this.emit({ type: 'text_delta', partId: last.id, delta: text })
        } else {
          const part: Extract<ChatPart, { type: 'text' }> = {
            type: 'text',
            id: this.nextPartId('text'),
            text,
          }
          this.parts.push(part)
          this.emit({ type: 'part', part: { ...part } })
        }
        return
      }
      case 'agent_thought_chunk': {
        const text = extractContentText(update.content)
        if (!text) return
        const last = this.parts[this.parts.length - 1]
        if (last && last.type === 'thought') {
          last.text += text
          this.emit({ type: 'thought_delta', partId: last.id, delta: text })
        } else {
          const id = this.nextPartId('thought')
          const part: Extract<ChatPart, { type: 'thought' }> = {
            type: 'thought',
            id,
            text,
          }
          this.partStartTimes.set(id, Date.now())
          this.parts.push(part)
          this.emit({ type: 'part', part: { ...part } })
        }
        return
      }
      case 'plan': {
        this.closeActiveThought()
        const rawEntries = Array.isArray(update.entries) ? update.entries : []
        const entries = rawEntries
          .filter((e): e is Record<string, unknown> => Boolean(e && typeof e === 'object'))
          .map((e) => ({
            content: String(e.content ?? ''),
            status: String(e.status ?? 'pending'),
            priority: e.priority ? String(e.priority) : undefined,
          }))
        const existing = this.parts.find((p): p is Extract<ChatPart, { type: 'plan' }> => p.type === 'plan')
        if (existing) {
          existing.entries = entries
          this.emit({ type: 'part', part: { ...existing } })
        } else {
          const part: Extract<ChatPart, { type: 'plan' }> = {
            type: 'plan',
            id: this.nextPartId('plan'),
            entries,
          }
          this.parts.push(part)
          this.emit({ type: 'part', part })
        }
        return
      }
      case 'tool_call':
      case 'tool_call_update': {
        this.closeActiveThought()
        this.applyToolCallUpdate(update)
        return
      }
      default:
        return
    }
  }

  async askPermission(params: Record<string, unknown>): Promise<string | null> {
    this.closeActiveThought()
    const toolCall =
      params.toolCall && typeof params.toolCall === 'object'
        ? (params.toolCall as Record<string, unknown>)
        : {}
    const toolCallId =
      typeof toolCall.toolCallId === 'string' && toolCall.toolCallId ? toolCall.toolCallId : null
    const existingTool = toolCallId
      ? this.parts.find(
          (p): p is Extract<ChatPart, { type: 'tool' }> => p.type === 'tool' && p.id === toolCallId
        )
      : undefined
    const title = String(toolCall.title || params.title || existingTool?.title || 'Permission requested')
    const description =
      typeof toolCall.rawInput === 'string'
        ? toolCall.rawInput
        : toolCall.rawInput
          ? safeStringify(toolCall.rawInput)
          : existingTool?.input

    const rawOptions = Array.isArray(params.options) ? params.options : []
    const options: ChatPermissionOption[] = rawOptions
      .filter((o): o is Record<string, unknown> => Boolean(o && typeof o === 'object'))
      .map((o) => ({
        optionId: String(o.optionId ?? o.id ?? ''),
        name: String(o.name || o.optionId || 'Allow'),
        kind: o.kind ? String(o.kind) : undefined,
      }))
      .filter((o) => o.optionId.length > 0)

    const requestId = crypto.randomUUID()
    const part: Extract<ChatPart, { type: 'permission' }> = {
      type: 'permission',
      id: this.nextPartId('perm'),
      requestId,
      title,
      description,
      options,
      status: 'pending',
    }
    this.parts.push(part)
    this.emit({ type: 'permission', part: { ...part } })
    this.onAskPermission?.(title)

    return await new Promise<string | null>((resolve) => {
      const deadline = Date.now() + PERMISSION_TIMEOUT_MS
      const timer = setTimeout(() => {
        const pending = this.questions.get(requestId)
        if (!pending) return
        this.questions.delete(requestId)
        pending.part.status = 'expired'
        this.emit({ type: 'part', part: { ...pending.part } })
        resolve(null)
      }, PERMISSION_TIMEOUT_MS)

      this.questions.set(requestId, { part, resolve, timer, deadline })
    })
  }

  answerPermission(requestId: string, optionId: string | null): boolean {
    const pending = this.questions.get(requestId)
    if (!pending) return false
    this.questions.delete(requestId)
    clearTimeout(pending.timer)
    pending.part.status = 'answered'
    pending.part.chosenOptionId = optionId ?? undefined
    pending.part.chosenLabel =
      optionId
        ? (pending.part.options.find((o) => o.optionId === optionId)?.name ?? optionId)
        : 'Cancelled'
    this.emit({ type: 'part', part: { ...pending.part } })
    pending.resolve(optionId)
    return true
  }

  /**
   * Shows Claude's option questions and waits for the user, without a time limit.
   * Returns null for a form the chat cannot draw. `signal` aborts when the agent
   * withdraws the question.
   */
  async askQuestion(
    params: Record<string, unknown>,
    signal?: AbortSignal
  ): Promise<QuestionFormResult | null> {
    const questions = parseQuestionForm(params)
    if (!questions) return null
    if (signal?.aborted) return { action: 'cancel' }
    this.closeActiveThought()
    const requestId = crypto.randomUUID()
    const part: QuestionPart = {
      type: 'question',
      id: this.nextPartId('question'),
      requestId,
      ...(typeof params.toolCallId === 'string' ? { toolCallId: params.toolCallId } : {}),
      questions,
      status: 'pending',
    }
    this.parts.push(part)

    return await new Promise<QuestionFormResult>((resolve) => {
      const form: PendingForm = { part, owner: this, resolve }
      this.forms.set(requestId, form)
      signal?.addEventListener(
        'abort',
        () => form.owner.closeQuestion(requestId, 'expired', { action: 'cancel' }),
        { once: true }
      )
      this.emit(partEvent(part))
      this.onAskPermission?.(questions[0]!.text)
    })
  }

  /** Answers an open question; `null` skips it. */
  answerQuestion(
    requestId: string,
    answers: ChatQuestionAnswers | null
  ): 'ok' | 'not_found' | 'invalid' {
    const form = this.forms.get(requestId)
    if (!form) return 'not_found'
    const content = answers ? questionFormContent(form.part.questions, answers) : {}
    if (!content) return 'invalid'
    if (!answers || Object.keys(content).length === 0) {
      this.closeQuestion(requestId, 'skipped', { action: 'decline' })
      return 'ok'
    }
    form.part.answers = answers
    this.closeQuestion(requestId, 'answered', { action: 'accept', content })
    return 'ok'
  }

  /** Skips every open question, as when the user writes a message instead of choosing. */
  skipQuestions(): void {
    for (const requestId of this.forms.keys()) this.answerQuestion(requestId, null)
  }

  private closeQuestion(
    requestId: string,
    status: 'answered' | 'skipped' | 'expired',
    result: QuestionFormResult
  ): void {
    const form = this.forms.get(requestId)
    if (!form) return
    this.forms.delete(requestId)
    form.part.status = status
    this.emit(partEvent(form.part))
    form.resolve(result)
  }

  cancelAllQuestions(): void {
    for (const requestId of this.forms.keys()) {
      this.closeQuestion(requestId, 'expired', { action: 'cancel' })
    }
    for (const [requestId, pending] of this.questions) {
      this.questions.delete(requestId)
      clearTimeout(pending.timer)
      pending.part.status = 'expired'
      this.emit({ type: 'part', part: { ...pending.part } })
      pending.resolve(null)
    }
  }

  addError(message: string): void {
    const part: Extract<ChatPart, { type: 'error' }> = {
      type: 'error',
      id: this.nextPartId('err'),
      message,
    }
    this.parts.push(part)
    this.emit({ type: 'error', message })
    this.emit({ type: 'part', part })
  }

  /**
   * Moves still-running tool calls and open permission prompts and questions to `nextTurn`
   * when a mid-turn steering message splits the stream, returning the settled
   * prefix parts ready to persist before the steered user message.
   */
  handOffTo(nextTurn: ActiveTurn): {
    settledParts: ChatPart[]
    plainText: string
    seconds: number
  } {
    this.closeActiveThought()
    const settledParts: ChatPart[] = []
    const carriedParts: ChatPart[] = []
    for (const part of this.parts) {
      if (part.type === 'question' && part.status !== 'pending' && part.toolCallId) {
        this.settledAskIds.add(part.toolCallId)
      }
    }
    for (const id of this.settledAskIds) nextTurn.settledAskIds.add(id)
    for (const part of this.parts) {
      const isLiveTool =
        part.type === 'tool' &&
        (part.status === 'pending' || part.status === 'in_progress') &&
        !this.settledAskIds.has(part.id)
      const isOpenRequest =
        (part.type === 'permission' || part.type === 'question') && part.status === 'pending'
      if (isLiveTool || isOpenRequest) {
        carriedParts.push(part)
      } else {
        settledParts.push(part)
      }
    }

    if (this.touchedPaths.length > 0) {
      if (settledParts.length > 0) {
        settledParts.push({
          type: 'outputs',
          id: this.nextPartId('outputs'),
          paths: [...this.touchedPaths],
        })
      } else {
        for (const p of this.touchedPaths) {
          nextTurn.touchPath(p)
        }
      }
      this.touchedPaths.length = 0
    }

    nextTurn.syncPartSeq(this.partSeq)
    for (const part of carriedParts) {
      nextTurn.adoptCarriedPart(part, this.partStartTimes.get(part.id))
    }
    for (const [requestId, pending] of this.questions) {
      clearTimeout(pending.timer)
      nextTurn.adoptQuestion(requestId, pending.part, pending.resolve, pending.deadline)
    }
    for (const [requestId, form] of this.forms) {
      form.owner = nextTurn
      nextTurn.forms.set(requestId, form)
    }

    const plainText = settledParts
      .filter((p): p is Extract<ChatPart, { type: 'text' }> => p.type === 'text')
      .map((p) => p.text)
      .join('\n\n')
      .trim()
    const seconds = this.seconds

    this.parts.length = 0
    this.partStartTimes.clear()
    this.questions.clear()
    this.forms.clear()

    return { settledParts, plainText, seconds }
  }

  finishHandoff(
    savedMessage?: ChatMessage,
    extra?: { nextUserMessage?: ChatMessage; queuedMessages?: QueuedChatMessage[] }
  ): void {
    this.handedOff = true
    this.done = true
    this.emit({
      type: 'end',
      message: savedMessage,
      cancelled: false,
      ...(extra?.nextUserMessage ? { nextUserMessage: extra.nextUserMessage } : {}),
      ...(extra?.queuedMessages ? { queuedMessages: extra.queuedMessages } : {}),
    })
    this.listeners.clear()
  }

  private syncPartSeq(minSeq: number): void {
    if (minSeq > this.partSeq) {
      this.partSeq = minSeq
    }
  }

  private adoptCarriedPart(part: ChatPart, startedAt?: number): void {
    this.parts.push(part)
    if (startedAt !== undefined) {
      this.partStartTimes.set(part.id, startedAt)
    }
    this.emit(partEvent(part))
  }

  private adoptQuestion(
    requestId: string,
    part: Extract<ChatPart, { type: 'permission' }>,
    resolve: (optionId: string | null) => void,
    deadline: number
  ): void {
    const remainingMs = Math.max(0, deadline - Date.now())
    const timer = setTimeout(() => {
      const pending = this.questions.get(requestId)
      if (!pending) return
      this.questions.delete(requestId)
      pending.part.status = 'expired'
      this.emit({ type: 'part', part: { ...pending.part } })
      resolve(null)
    }, remainingMs)
    this.questions.set(requestId, { part, resolve, timer, deadline })
  }

  finalize(
    savedMessage?: ChatMessage,
    extra?: { nextUserMessage?: ChatMessage; queuedMessages?: QueuedChatMessage[] }
  ): void {
    this.closeActiveThought()
    this.cancelAllQuestions()
    if (this.touchedPaths.length > 0) {
      const part: Extract<ChatPart, { type: 'outputs' }> = {
        type: 'outputs',
        id: this.nextPartId('outputs'),
        paths: [...this.touchedPaths],
      }
      this.parts.push(part)
      this.emit({ type: 'part', part })
    }
    this.done = true
    this.emit({
      type: 'end',
      message: savedMessage,
      cancelled: this.cancelled,
      ...(extra?.nextUserMessage ? { nextUserMessage: extra.nextUserMessage } : {}),
      ...(extra?.queuedMessages ? { queuedMessages: extra.queuedMessages } : {}),
    })
    this.listeners.clear()
  }

  private nextPartId(prefix: string): string {
    this.partSeq += 1
    return `${prefix}-${this.partSeq}`
  }

  private closeActiveThought(): void {
    const last = this.parts[this.parts.length - 1]
    if (last && last.type === 'thought' && last.seconds === undefined) {
      const started = this.partStartTimes.get(last.id)
      if (started !== undefined) {
        last.seconds = Number(((Date.now() - started) / 1000).toFixed(1))
        this.emit({ type: 'part', part: { ...last } })
      }
    }
  }

  private applyToolCallUpdate(update: Record<string, unknown>): void {
    const callId = String(update.toolCallId || this.nextPartId('tool'))
    if (this.settledAskIds.has(callId)) return
    let part = this.parts.find(
      (p): p is Extract<ChatPart, { type: 'tool' }> => p.type === 'tool' && p.id === callId
    )
    if (!part) {
      part = {
        type: 'tool',
        id: callId,
        title: String(update.title || update.kind || 'Tool call'),
        kind: update.kind ? String(update.kind) : undefined,
        status: normalizeToolStatus(update.status),
      }
      this.partStartTimes.set(callId, Date.now())
      this.parts.push(part)
    } else {
      if (update.title) part.title = String(update.title)
      if (update.kind) part.kind = String(update.kind)
      if (update.status) part.status = normalizeToolStatus(update.status)
    }

    if (update.rawInput !== undefined) {
      const raw = typeof update.rawInput === 'string' ? update.rawInput : safeStringify(update.rawInput)
      part.input = truncateText(raw, MAX_TOOL_INPUT_CHARS)
    }
    if (update.rawOutput !== undefined) {
      const raw = typeof update.rawOutput === 'string' ? update.rawOutput : safeStringify(update.rawOutput)
      part.output = truncateText(raw, MAX_TOOL_OUTPUT_CHARS)
    }

    if (Array.isArray(update.locations)) {
      const locs: ChatToolLocation[] = []
      for (const loc of update.locations) {
        if (!loc || typeof loc !== 'object') continue
        const rec = loc as Record<string, unknown>
        if (typeof rec.path === 'string' && rec.path) {
          locs.push({
            path: rec.path,
            line: typeof rec.line === 'number' ? rec.line : undefined,
          })
        }
      }
      if (locs.length > 0) part.locations = locs
    }

    if (Array.isArray(update.content)) {
      const diffs: ChatDiffBlock[] = [...(part.diffs ?? [])]
      const textChunks: string[] = []
      for (const item of update.content) {
        if (!item || typeof item !== 'object') continue
        const rec = item as Record<string, unknown>
        if (rec.type === 'diff' && typeof rec.path === 'string') {
          this.touchPath(rec.path)
          const compacted = compactDiffBlock({
            path: rec.path,
            oldText: typeof rec.oldText === 'string' ? rec.oldText : undefined,
            newText: typeof rec.newText === 'string' ? rec.newText : '',
          })
          const existingIdx = diffs.findIndex((d) => d.path === rec.path)
          if (existingIdx >= 0) diffs[existingIdx] = compacted
          else diffs.push(compacted)
        } else if (rec.type === 'content' && rec.content) {
          const text = extractContentText(rec.content)
          if (text) textChunks.push(text)
        } else {
          const text = extractContentText(rec)
          if (text) textChunks.push(text)
        }
      }
      if (diffs.length > 0) part.diffs = diffs
      if (textChunks.length > 0 && !part.output) {
        part.output = truncateText(textChunks.join('\n'), MAX_TOOL_OUTPUT_CHARS)
      }
    }

    if (part.status === 'completed' || part.status === 'failed') {
      const started = this.partStartTimes.get(callId)
      if (started !== undefined && part.seconds === undefined) {
        part.seconds = Number(((Date.now() - started) / 1000).toFixed(2))
      }
    }

    this.emit({ type: 'part', part: { ...part } })
  }
}

function normalizeToolStatus(raw: unknown): 'pending' | 'in_progress' | 'completed' | 'failed' {
  switch (raw) {
    case 'completed':
      return 'completed'
    case 'failed':
    case 'error':
      return 'failed'
    case 'in_progress':
    case 'running':
      return 'in_progress'
    default:
      return 'pending'
  }
}

function extractContentText(content: unknown): string {
  if (typeof content === 'string') return content
  if (!content || typeof content !== 'object') return ''
  const rec = content as Record<string, unknown>
  if (typeof rec.text === 'string') return rec.text
  if (rec.content && typeof rec.content === 'object') {
    return extractContentText(rec.content)
  }
  return ''
}

function safeStringify(value: unknown): string {
  try {
    return JSON.stringify(value, null, 2)
  } catch {
    return String(value)
  }
}
