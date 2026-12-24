// A message sent while Claude works on its own (a background task finished) gets its own turn.
// The end of that background work must not close the user's turn: the reply would stream unseen.
import { expect, test } from 'bun:test'
import { Database as SQLiteDatabase } from 'bun:sqlite'
import fs from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { AcpChatService } from '../acp/service'
import type { ActiveTurn } from '../acp/turns'

const MOCK_AGENT = `
import fs from 'node:fs'
import readline from 'node:readline'
const flag = process.argv[2]
const send = (m) => process.stdout.write(JSON.stringify({ jsonrpc: '2.0', ...m }) + '\\n')
const update = (u) => send({ method: 'session/update', params: { sessionId: 's1', update: u } })
const say = (text) => update({ sessionUpdate: 'agent_message_chunk', content: { type: 'text', text } })
let prompts = 0
readline.createInterface({ input: process.stdin }).on('line', (line) => {
  const msg = JSON.parse(line)
  if (msg.method === 'initialize') send({ id: msg.id, result: { protocolVersion: 1, agentCapabilities: {} } })
  if (msg.method === 'session/new') send({ id: msg.id, result: { sessionId: 's1' } })
  if (msg.method !== 'session/prompt') return
  prompts += 1
  if (prompts === 1) {
    send({ id: msg.id, result: { stopReason: 'end_turn' } })
    setTimeout(() => {
      update({ sessionUpdate: 'async_task_spawned', asyncTaskId: 'autonomous-turn-1', taskType: 'autonomous_turn' })
      say('background work')
    }, 30)
    return
  }
  update({ sessionUpdate: 'async_task_state_update', asyncTaskId: 'autonomous-turn-1', state: 'completed', status: 'completed' })
  say('answer to the user')
  const timer = setInterval(() => {
    if (!fs.existsSync(flag)) return
    clearInterval(timer)
    send({ id: msg.id, result: { stopReason: 'end_turn' } })
  }, 10)
})
`

async function waitFor(predicate: () => boolean, label: string): Promise<void> {
  const deadline = Date.now() + 5000
  while (Date.now() < deadline) {
    if (predicate()) return
    await new Promise((r) => setTimeout(r, 10))
  }
  throw new Error(`Timed out waiting for ${label}`)
}

test('the end of a background turn leaves the turn of an inserted message running', async () => {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'ab-acp-insert-bg-'))
  const script = path.join(dir, 'agent.mjs')
  const flag = path.join(dir, 'finish.flag')
  await fs.writeFile(script, MOCK_AGENT)
  const user = os.userInfo().username
  const db = new SQLiteDatabase(':memory:')
  const service = new AcpChatService(db, {
    specs: [{ id: 'claude', name: 'Mock', command: [process.execPath, script, flag], idleMinutes: 0 }],
  })
  const turns = (service as unknown as { activeTurns: Map<string, ActiveTurn> }).activeTurns
  try {
    const chat = service.createChat({ systemUser: user, agentId: 'claude', cwd: dir, title: 'Insert' })
    await service.sendMessage(chat.id, user, { text: 'start' })
    await waitFor(() => turns.get(chat.id)?.plainText === 'background work', 'background turn')

    await service.sendMessage(chat.id, user, { text: 'question' })
    const processes = (service as unknown as {
      processes: Map<string, { getSession(id: string): { turn: ActiveTurn | null } | undefined }>
    }).processes
    const session = [...processes.values()][0].getSession('s1')
    await waitFor(() => session?.turn?.plainText === 'answer to the user', 'answer')

    // The answer is in the turn the chat page is showing, not in a closed one.
    expect(turns.get(chat.id)?.plainText).toBe('answer to the user')
    expect(service.hasActiveTurn(chat.id)).toBe(true)

    await fs.writeFile(flag, '1')
    await waitFor(() => !service.hasActiveTurn(chat.id), 'end of the reply')
    const messages = service.getChatDetail(chat.id, user)?.messages ?? []
    expect(messages.map((m) => [m.role, m.content]).slice(-3)).toEqual([
      ['assistant', 'background work'],
      ['user', 'question'],
      ['assistant', 'answer to the user'],
    ])
    expect(messages.at(-1)?.meta?.stopReason).toBe('end_turn')
  } finally {
    await service.shutdown()
    db.close()
    await fs.rm(dir, { recursive: true, force: true })
  }
})
