// Barkeep progress in ACP chats: state-file parsing, display rules, directory reading and the route.
import { afterEach, beforeEach, describe, expect, test } from 'bun:test'
import { Database as SQLiteDatabase } from 'bun:sqlite'
import fs from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import {
  arrangeProgressJobs,
  parseProgressJob,
  progressAmount,
  progressStatus,
  type ChatProgressJob,
  type ChatProgressSnapshot,
} from '../../shared/chatProgress'
import { readProgressJobs } from '../acp/progressJobs'
import { createAcpRoutes } from '../acp/routes'
import { AcpChatService } from '../acp/service'

/** A state file as the barkeep Python API writes it; times are unix seconds. */
function stateFile(name: string, now: number, overrides: Record<string, unknown> = {}) {
  return JSON.stringify({
    v: 1,
    id: name,
    run: 'r1',
    name,
    unit: '条',
    state: 'running',
    done: 500,
    total: 1000,
    percent: 50,
    rate: 12.5,
    eta_seconds: 40,
    message: '第 3 批',
    label: '正在爬',
    current: 'baidu.com',
    details: { 状态码: '200', 已抓: '12 页' },
    pid: 123,
    host: 'h',
    started_at: now - 100,
    progress_at: now - 1,
    heartbeat_at: now - 1,
    finished_at: null,
    ...overrides,
  })
}

const NOW = 1_790_000_000

function job(name: string, overrides: Record<string, unknown> = {}): ChatProgressJob {
  return parseProgressJob(stateFile(name, NOW, overrides), name)!
}

describe('parseProgressJob', () => {
  test('reads a full state file', () => {
    expect(parseProgressJob(stateFile('品目回填', NOW), 'k')).toMatchObject({
      key: 'k',
      name: '品目回填',
      unit: '条',
      state: 'running',
      done: 500,
      total: 1000,
      percent: 50,
      rate: 12.5,
      etaSeconds: 40,
      message: '第 3 批',
      label: '正在爬',
      current: 'baidu.com',
      details: [
        ['状态码', '200'],
        ['已抓', '12 页'],
      ],
      startedAt: NOW - 100,
      progressAt: NOW - 1,
      heartbeatAt: NOW - 1,
      finishedAt: null,
    })
  })

  test('returns null for broken JSON and for an unknown state', () => {
    expect(parseProgressJob('{"name": "x", ', 'k')).toBeNull()
    expect(parseProgressJob(stateFile('x', NOW, { state: 'paused' }), 'k')).toBeNull()
  })
})

describe('arrangeProgressJobs', () => {
  const finished = (name: string, state: string, ago: number, startedAgo: number) =>
    job(name, { state, finished_at: NOW - ago, heartbeat_at: NOW - ago, started_at: NOW - startedAgo })

  test('orders by group, then newest start first', () => {
    const jobs = [
      finished('done', 'done', 60, 10),
      finished('cancelled', 'cancelled', 60, 20),
      finished('failed', 'failed', 60, 30),
      job('stopped', { heartbeat_at: NOW - 120, started_at: NOW - 5 }),
      job('running-old', { started_at: NOW - 500 }),
      job('running-new', { started_at: NOW - 50 }),
    ]
    expect(arrangeProgressJobs(jobs, NOW).map((j) => j.name)).toEqual([
      'running-new',
      'running-old',
      'stopped',
      'failed',
      'cancelled',
      'done',
    ])
  })

  test('keeps done and cancelled for 30 minutes and failed for 24 hours', () => {
    const jobs = [
      finished('done-29m', 'done', 29 * 60, 1),
      finished('done-31m', 'done', 31 * 60, 2),
      finished('cancelled-29m', 'cancelled', 29 * 60, 3),
      finished('cancelled-31m', 'cancelled', 31 * 60, 4),
      finished('failed-23h', 'failed', 23 * 3600, 5),
      finished('failed-25h', 'failed', 25 * 3600, 6),
    ]
    expect(
      arrangeProgressJobs(jobs, NOW)
        .map((j) => j.name)
        .sort()
    ).toEqual(['cancelled-29m', 'done-29m', 'failed-23h'])
  })
})

describe('progressStatus and progressAmount', () => {
  test('live job', () => {
    const live = job('live')
    expect(progressStatus(live, NOW)).toEqual({ label: '', tone: 'normal' })
    expect(progressAmount(live, NOW)).toEqual(['500/1,000条', '12.5条/秒', '剩 40秒'])
  })

  test('heartbeat 2 minutes old', () => {
    const stale = job('stale', { heartbeat_at: NOW - 120, progress_at: NOW - 120 })
    expect(progressStatus(stale, NOW)).toEqual({ label: '可能已停止 2分钟无心跳', tone: 'warning' })
    expect(progressAmount(stale, NOW)).toEqual(['500/1,000条'])
  })

  test('unknown total', () => {
    const open = job('open', { total: null, percent: null, eta_seconds: null })
    expect(progressStatus(open, NOW)).toEqual({ label: '', tone: 'normal' })
    expect(progressAmount(open, NOW)).toEqual(['已处理 500条', '12.5条/秒'])
  })
})

let tmp: string
let root: string

async function put(relative: string, name: string) {
  const file = path.join(root, relative)
  await fs.mkdir(path.dirname(file), { recursive: true })
  await fs.writeFile(file, stateFile(name, Date.now() / 1000))
}

const names = (snapshot: ChatProgressSnapshot) => snapshot.jobs.map((j) => j.name).sort()

async function makeRoot() {
  tmp = await fs.mkdtemp(path.join(os.tmpdir(), 'chat-progress-'))
  root = path.join(tmp, 'root')
  await fs.mkdir(root)
}

describe('readProgressJobs', () => {
  beforeEach(async () => {
    await makeRoot()
    await put('mine/a.json', 'mine')
    await put('other/b.json', 'other')
    await put('loose.json', 'loose')
  })

  afterEach(async () => {
    await fs.rm(tmp, { recursive: true, force: true })
  })

  test('reads only the session folder by default', async () => {
    expect(names(await readProgressJobs({ root, sessionId: 'mine' }))).toEqual(['mine'])
  })

  test('all: true adds the root folder and other sessions', async () => {
    expect(names(await readProgressJobs({ root, sessionId: 'mine', all: true }))).toEqual([
      'loose',
      'mine',
      'other',
    ])
  })

  test('skips non-.json and dot files', async () => {
    await put('mine/notes.txt', 'text')
    await put('mine/.hidden.json', 'hidden')
    await put('mine/.a.json.tmp', 'tmp')
    expect(names(await readProgressJobs({ root, sessionId: 'mine' }))).toEqual(['mine'])
  })

  test('a path-like sessionId reads nothing from outside', async () => {
    await put('../other/secret.json', 'outside')
    expect((await readProgressJobs({ root, sessionId: '../other' })).jobs).toEqual([])
  })

  test('a missing directory gives no jobs', async () => {
    const missing = path.join(tmp, 'nope')
    expect((await readProgressJobs({ root: missing, sessionId: 'mine' })).jobs).toEqual([])
  })
})

describe('GET /chats/:id/progress', () => {
  let db: SQLiteDatabase
  let service: AcpChatService
  let app: ReturnType<typeof createAcpRoutes>
  let chatId: string
  const savedRoot = process.env.BARKEEP_ROOT

  beforeEach(async () => {
    await makeRoot()
    process.env.BARKEEP_ROOT = root
    db = new SQLiteDatabase(':memory:')
    service = new AcpChatService(db, {
      specs: [{ id: 'claude', name: 'Claude', command: ['echo', 'acp'], idleMinutes: 10 }],
    })
    chatId = service.store.createChat({
      systemUser: 'alice',
      agentId: 'claude',
      cwd: '/w',
      acpSessionId: 'sess-1',
    }).id
    app = createAcpRoutes({
      chatService: service,
      resolveSystemUser: (r) => (r === 'alice' || r === 'bob' ? r : null),
      defaultCwd: () => '/w',
    })
  })

  afterEach(async () => {
    if (savedRoot === undefined) delete process.env.BARKEEP_ROOT
    else process.env.BARKEEP_ROOT = savedRoot
    await service.shutdown()
    db.close()
    await fs.rm(tmp, { recursive: true, force: true })
  })

  const get = (user: string) =>
    app.request(`http://localhost/chats/${chatId}/progress?systemUser=${user}`)

  test("returns the jobs of the chat's ACP session", async () => {
    await put('sess-1/a.json', '品目回填')
    await put('sess-2/b.json', 'other')
    const res = await get('alice')
    expect(res.status).toBe(200)
    const body = (await res.json()) as ChatProgressSnapshot
    expect(names(body)).toEqual(['品目回填'])
    expect(typeof body.now).toBe('number')
  })

  test('is 404 for a chat of another system user', async () => {
    await put('sess-1/a.json', '品目回填')
    const res = await get('bob')
    expect(res.status).toBe(404)
    expect(await res.json()).toEqual({ error: 'Chat not found.' })
  })
})
