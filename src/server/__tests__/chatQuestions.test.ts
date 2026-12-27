// Claude's option questions in ACP chats: a mock agent asks over JSON-RPC, the chat answers over HTTP.
import { afterEach, describe, expect, test } from 'bun:test'
import { Database as SQLiteDatabase } from 'bun:sqlite'
import { existsSync, readFileSync } from 'node:fs'
import fs from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import type { ChatPart, ChatStreamEvent } from '../../shared/acp'
import { createAcpRoutes } from '../acp/routes'
import { AcpChatService } from '../acp/service'
import { ActiveTurn } from '../acp/turns'

// argv: scenario file, log file, withdraw flag file. Every message it receives is logged.
const MOCK_AGENT = `
import fs from 'node:fs'
import readline from 'node:readline'
const [scenarioFile, logFile, withdrawFlag] = process.argv.slice(2)
const scenario = JSON.parse(fs.readFileSync(scenarioFile, 'utf8'))
const send = (m) => process.stdout.write(JSON.stringify({ jsonrpc: '2.0', ...m }) + '\\n')
const update = (u) => send({ method: 'session/update', params: { sessionId: 's1', update: u } })
const say = (text) => update({ sessionUpdate: 'agent_message_chunk', content: { type: 'text', text } })
const ask = () => scenario.forms.forEach((params, i) =>
  send({ id: 'e' + i, method: 'elicitation/create', params: { sessionId: 's1', mode: 'form', ...params } }))
let promptId = null
let replies = 0
const finish = (stopReason) => {
  if (promptId === null) return
  send({ id: promptId, result: { stopReason } })
  promptId = null
}
readline.createInterface({ input: process.stdin }).on('line', (line) => {
  const msg = JSON.parse(line)
  fs.appendFileSync(logFile, line + '\\n')
  if (msg.method === 'initialize') {
    send({ id: msg.id, result: { protocolVersion: 1, agentCapabilities: {}, _meta: { steering: { supported: true } } } })
  } else if (msg.method === 'session/new') {
    send({ id: msg.id, result: { sessionId: 's1' } })
  } else if (msg.method === 'session/prompt') {
    if (scenario.autonomous) {
      send({ id: msg.id, result: { stopReason: 'end_turn' } })
      setTimeout(() => {
        update({ sessionUpdate: 'tool_call', toolCallId: 't1', title: 'Check the build', status: 'completed' })
        say('background work')
        ask()
      }, 100)
      return
    }
    promptId = msg.id
    if (!scenario.forms.length) return finish('end_turn')
    ask()
    if (scenario.withdraw) {
      const timer = setInterval(() => {
        if (!fs.existsSync(withdrawFlag)) return
        clearInterval(timer)
        send({ method: '$/cancel_request', params: { requestId: 'e0' } })
      }, 10)
    }
  } else if (msg.method === '_session/steering') {
    send({ id: msg.id, result: { outcome: 'injected' } })
    setTimeout(() => { say('steered reply'); finish('end_turn') }, 50)
  } else if (msg.method === 'session/cancel') {
    setTimeout(() => finish('cancelled'), 50)
  } else if (!msg.method && String(msg.id).startsWith('e')) {
    replies += 1
    if (replies === scenario.forms.length && !scenario.hold) setTimeout(() => finish('end_turn'), 30)
  }
})
`

type Form = Record<string, unknown>
type Json = Record<string, any>
type QuestionPart = Extract<ChatPart, { type: 'question' }>

const choices = (...values: string[]) => values.map((v) => ({ const: v, title: v }))
const single = (description?: string) => ({ type: 'string', description, oneOf: choices('A', 'B') })
const multi = (description?: string) => ({
  type: 'array',
  description,
  items: { anyOf: choices('A', 'B', 'C') },
})
const own = { type: 'string', title: 'Other', description: 'Type your own answer (optional).' }
const form = (properties: Record<string, unknown>, message = 'Please answer the following questions.'): Form => ({
  message,
  requestedSchema: { type: 'object', properties },
})
const oneQuestion = form(
  {
    question_0: {
      type: 'string',
      title: 'Pick',
      oneOf: [{ const: 'A', title: 'A', description: 'first' }, { const: 'B', title: 'B' }],
    },
    question_0_custom: own,
  },
  'Which one?'
)

async function waitFor<T>(read: () => T | undefined | null | false, label: string, ms = 5000): Promise<T> {
  const deadline = Date.now() + ms
  while (Date.now() < deadline) {
    const value = read()
    if (value) return value
    await new Promise((r) => setTimeout(r, 10))
  }
  throw new Error(`Timed out waiting for ${label}`)
}

const cleanups: Array<() => Promise<void>> = []
afterEach(async () => {
  for (const cleanup of cleanups.splice(0)) await cleanup()
})

const user = os.userInfo().username

async function harness(
  scenario: { forms: Form[]; hold?: boolean; withdraw?: boolean; autonomous?: boolean },
  agentId = 'claude'
) {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'ab-acp-question-'))
  const [script, scenarioFile, logFile, flag] = ['agent.mjs', 'scenario.json', 'log.jsonl', 'withdraw'].map(
    (name) => path.join(dir, name)
  ) as [string, string, string, string]
  await fs.writeFile(script, MOCK_AGENT)
  await fs.writeFile(scenarioFile, JSON.stringify(scenario))
  const db = new SQLiteDatabase(':memory:')
  const service = new AcpChatService(db, {
    specs: [
      { id: agentId, name: 'Mock', command: [process.execPath, script, scenarioFile, logFile, flag], idleMinutes: 0 },
    ],
  })
  cleanups.push(async () => {
    await service.shutdown()
    db.close()
    await fs.rm(dir, { recursive: true, force: true })
  })
  const app = createAcpRoutes({
    chatService: service,
    resolveSystemUser: (r) => (r === user || r === 'other-user' ? r : null),
    defaultCwd: () => dir,
  })
  const chatId = service.createChat({ systemUser: user, agentId, cwd: dir, title: 'Question' }).id
  const events: ChatStreamEvent[] = []

  const log = (): Json[] =>
    existsSync(logFile)
      ? readFileSync(logFile, 'utf8').split('\n').filter(Boolean).map((l) => JSON.parse(l) as Json)
      : []
  const subscribe = (into = events) => service.subscribeStream(chatId, user, (e) => into.push(e))
  const send = (text: string) => service.sendMessage(chatId, user, { text })
  const asked = (index = 0) =>
    waitFor(
      () => events.filter((e) => e.type === 'question')[index] as { part: QuestionPart } | undefined,
      'question'
    ).then((e) => e.part)
  const start = async () => {
    await send('start')
    subscribe()
  }
  const post = async (body: unknown, id = chatId) => {
    const res = await app.request(`http://localhost/chats/${id}/question`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(body),
    })
    return res.status
  }
  const answer = (requestId: string, answers: unknown) => post({ systemUser: user, requestId, answers })
  const reply = (index = 0) =>
    waitFor(() => log().find((m) => !m.method && m.id === `e${index}`), `reply to e${index}`)
  const liveStatus = () => service.listChats({ systemUser: user }).find((c) => c.id === chatId)?.liveStatus
  const done = () => waitFor(() => !service.hasActiveTurn(chatId), 'end of the reply')
  const messages = () => service.getChatDetail(chatId, user)?.messages ?? []
  const savedQuestions = () =>
    messages().flatMap((m) => (m.parts ?? []).filter((p): p is QuestionPart => p.type === 'question'))
  return {
    service, app, chatId, events, flag, log, subscribe, send, start, asked, post, answer, reply,
    liveStatus, done, messages, savedQuestions,
  }
}

describe('ACP chat questions', () => {
  test('only claude declares that it can show forms', async () => {
    const declared: unknown[] = []
    for (const agentId of ['claude', 'codex']) {
      const h = await harness({ forms: [] }, agentId)
      await h.send('hi')
      const init = await waitFor(() => h.log().find((m) => m.method === 'initialize'), 'initialize')
      declared.push(init.params.clientCapabilities.elicitation?.form)
      await h.done()
    }
    expect(declared[0]).toBeDefined()
    expect(declared[1]).toBeUndefined()
  })

  test('a single question reaches the chat and the pick goes back to the agent', async () => {
    const h = await harness({ forms: [{ ...oneQuestion, toolCallId: 'tool-1' }] })
    await h.start()
    const part = await h.asked()
    expect(part).toMatchObject({ status: 'pending', toolCallId: 'tool-1' })
    expect(part.questions).toEqual([
      {
        key: 'question_0',
        text: 'Which one?',
        multiple: false,
        options: [{ value: 'A', label: 'A', description: 'first' }, { value: 'B', label: 'B' }],
        customKey: 'question_0_custom',
      },
    ])
    expect(h.liveStatus()).toBe('waiting')

    expect(await h.answer(part.requestId, { question_0: { selected: ['B'] } })).toBe(200)
    expect((await h.reply()).result).toEqual({ action: 'accept', content: { question_0: 'B' } })
    await h.done()
    expect(h.savedQuestions()).toMatchObject([
      { status: 'answered', answers: { question_0: { selected: ['B'] } } },
    ])
  })

  test('several questions are replayed to a late subscriber and answered without blanks', async () => {
    const h = await harness({
      forms: [
        form({
          question_0: single('First?'),
          question_0_custom: own,
          question_1: multi('Second?'),
          question_1_custom: own,
          question_2: single('Third?'),
          question_2_custom: own,
        }),
      ],
    })
    await h.send('start')
    await waitFor(() => h.liveStatus() === 'waiting', 'open question')
    h.subscribe()
    const part = await h.asked()
    expect(part.questions.map((q) => [q.key, q.text, q.multiple, q.customKey])).toEqual([
      ['question_0', 'First?', false, 'question_0_custom'],
      ['question_1', 'Second?', true, 'question_1_custom'],
      ['question_2', 'Third?', false, 'question_2_custom'],
    ])

    const status = await h.answer(part.requestId, {
      question_0: { selected: ['A'] },
      question_1: { selected: ['B', 'C'], custom: 'text' },
      question_2: { selected: [], custom: '  ' },
    })
    expect(status).toBe(200)
    expect((await h.reply()).result).toStrictEqual({
      action: 'accept',
      content: { question_0: 'A', question_1: ['B', 'C'], question_1_custom: 'text' },
    })
    await h.done()
  })

  test('skipping, or answering nothing, declines the question', async () => {
    const h = await harness({ forms: [oneQuestion, oneQuestion] })
    await h.start()
    const first = await h.asked(0)
    const second = await h.asked(1)
    expect(await h.answer(first.requestId, null)).toBe(200)
    expect(await h.answer(second.requestId, {})).toBe(200)
    expect((await h.reply(0)).result).toEqual({ action: 'decline' })
    expect((await h.reply(1)).result).toEqual({ action: 'decline' })
    await h.done()
    expect(h.savedQuestions().map((p) => p.status)).toEqual(['skipped', 'skipped'])
  })

  test('stopping the reply cancels the open question', async () => {
    const h = await harness({ forms: [oneQuestion], hold: true })
    await h.start()
    await h.asked()
    const res = await h.app.request(`http://localhost/chats/${h.chatId}/stop?systemUser=${user}`, {
      method: 'POST',
    })
    expect(res.status).toBe(200)
    expect((await h.reply()).result).toEqual({ action: 'cancel' })
    await h.done()
    expect(h.savedQuestions().map((p) => p.status)).toEqual(['expired'])
  })

  test('a withdrawn question expires and the reply goes on', async () => {
    const h = await harness({ forms: [oneQuestion], withdraw: true })
    await h.start()
    const part = await h.asked()
    await fs.writeFile(h.flag, '1')
    await waitFor(
      () => h.events.some((e) => e.type === 'part' && e.part.type === 'question' && e.part.status === 'expired'),
      'expired part'
    )
    expect(await h.answer(part.requestId, { question_0: { selected: ['A'] } })).toBe(404)
    await h.done()
    expect(h.savedQuestions().map((p) => p.status)).toEqual(['expired'])
    expect(h.messages().at(-1)?.meta?.stopReason).toBe('end_turn')
  })

  test('forms that cannot be drawn are refused with -32602', async () => {
    const field = { question_0: single() }
    const refused: Array<[string, Form]> = [
      ['a field that is not a choice', form({ name: { type: 'string', description: 'Name?' } }, 'Name?')],
      ['a required field', { message: 'q', requestedSchema: { type: 'object', properties: field, required: ['question_0'] } }],
      ['maxItems', form({ question_0: { ...multi(), maxItems: 2 } }, 'q')],
      ['minItems', form({ question_0: { ...multi(), minItems: 1 } }, 'q')],
      ['several fields without description', form({ question_0: single(), question_1: single() })],
      ['no fields', form({}, 'Confirm?')],
      ['not form mode', { ...oneQuestion, mode: 'url' }],
      ['unknown session', { ...oneQuestion, sessionId: 'nobody' }],
    ]
    const h = await harness({ forms: refused.map(([, f]) => f), hold: true })
    await h.start()
    for (const [index, [name]] of refused.entries()) {
      expect([name, (await h.reply(index)).error?.code]).toEqual([name, -32602])
    }
    expect(h.events.filter((e) => e.type === 'question')).toEqual([])
    expect(h.liveStatus()).not.toBe('waiting')
  })

  test('the route rejects bad answers and other users, and takes one answer', async () => {
    const h = await harness({ forms: [oneQuestion], hold: true })
    await h.start()
    const { requestId } = await h.asked()
    const good = { question_0: { selected: ['A'] } }
    const attempts: Array<[string, number, unknown]> = [
      ['no requestId', 400, { systemUser: user, answers: good }],
      ['no answers', 400, { systemUser: user, requestId }],
      ['answers not an object', 400, { systemUser: user, requestId, answers: 'A' }],
      ['unknown key', 400, { systemUser: user, requestId, answers: { nope: { selected: ['A'] } } }],
      ['unknown option', 400, { systemUser: user, requestId, answers: { question_0: { selected: ['Z'] } } }],
      ['two picks', 400, { systemUser: user, requestId, answers: { question_0: { selected: ['A', 'B'] } } }],
      ['unknown question', 404, { systemUser: user, requestId: 'nope', answers: good }],
      ["another user's chat", 404, { systemUser: 'other-user', requestId, answers: good }],
      ['user not allowed', 403, { systemUser: 'mallory', requestId, answers: good }],
    ]
    for (const [name, status, body] of attempts) {
      expect([name, await h.post(body)]).toEqual([name, status])
    }
    expect(h.liveStatus()).toBe('waiting')
    expect(await h.answer(requestId, good)).toBe(200)
    expect((await h.reply()).result).toEqual({ action: 'accept', content: { question_0: 'A' } })
    expect(await h.answer(requestId, good)).toBe(404)
  })

  test('a question in an autonomous turn stays open past the idle settle', async () => {
    const h = await harness({ forms: [oneQuestion], autonomous: true })
    await h.send('start')
    await waitFor(() => h.liveStatus() === 'waiting', 'open question')
    h.subscribe()
    const part = await h.asked()
    // A turn with text and no open tool settles after 8 s of silence.
    await new Promise((r) => setTimeout(r, 9000))
    expect(h.service.hasActiveTurn(h.chatId)).toBe(true)
    expect(h.liveStatus()).toBe('waiting')
    expect(await h.answer(part.requestId, { question_0: { selected: ['A'] } })).toBe(200)
    expect((await h.reply()).result).toEqual({ action: 'accept', content: { question_0: 'A' } })
  }, 20_000)

  test('a message sent while a question is open skips it and is steered in', async () => {
    const h = await harness({ forms: [oneQuestion], hold: true })
    await h.start()
    await h.asked()
    await h.send('never mind')
    expect((await h.reply()).result).toEqual({ action: 'decline' })
    await h.done()
    const received = h.log()
    const declined = received.findIndex((m) => !m.method && m.id === 'e0')
    const steered = received.findIndex((m) => m.method === '_session/steering')
    expect(steered).toBeGreaterThan(declined)
    expect(JSON.stringify(received[steered]!.params.prompt)).toContain('never mind')

    const messages = h.messages()
    const skippedAt = messages.findIndex((m) => m.parts?.some((p) => p.type === 'question' && p.status === 'skipped'))
    const sentAt = messages.findIndex((m) => m.role === 'user' && m.content === 'never mind')
    expect(skippedAt).toBeGreaterThanOrEqual(0)
    expect(sentAt).toBeGreaterThan(skippedAt)
    expect(messages.at(-1)?.content).toBe('steered reply')
  })

  // Regression: the raw "Asking for your input" tool call came back in the next turn, without its card.
  test('the tool call of a skipped question does not follow into the next turn', async () => {
    const turn = new ActiveTurn('chat')
    const next = new ActiveTurn('chat')
    const toolCallId = 'toolu_ask'
    turn.applyUpdate({ sessionUpdate: 'tool_call', toolCallId, title: 'Asking for your input' })
    const reply = turn.askQuestion({ mode: 'form', ...oneQuestion, toolCallId })
    turn.skipQuestions()
    expect(await reply).toEqual({ action: 'decline' })

    const { settledParts } = turn.handOffTo(next)
    next.applyUpdate({ sessionUpdate: 'tool_call_update', toolCallId, status: 'completed' })
    expect(settledParts.map((p) => p.type)).toEqual(['tool', 'question'])
    expect(next.parts).toEqual([])
  })
})
