import { afterEach, beforeEach, describe, expect, spyOn, test } from 'bun:test'
import { Database as SQLiteDatabase } from 'bun:sqlite'
import type { Hono } from 'hono'
import { AcpChatStore } from '../acp/store'
import { AcpChatService } from '../acp/service'
import { createAcpRoutes } from '../acp/routes'
import { SharedTaskError, SharedTaskStore } from '../acp/sharedTasks'
import {
  AutomationError,
  AutomationScheduler,
  validateAutomationSchedule,
  type AutomationDeliveryAdapter,
} from '../acp/automations'

describe('SharedTaskStore DAG & HTTP routes', () => {
  let db: SQLiteDatabase
  let chatStore: AcpChatStore
  let taskStore: SharedTaskStore

  beforeEach(() => {
    db = new SQLiteDatabase(':memory:')
    chatStore = new AcpChatStore(db)
    taskStore = new SharedTaskStore(db)
  })

  afterEach(() => {
    db.close()
  })

  // S1: SQLite persistence, dynamic blocked computation, unblocking, dangling cleanup & chat cascade delete
  test('S1: persists shared tasks, dynamically unblocks on completion, strips deleted blocker ids, and cascades on chat delete', () => {
    const chat = chatStore.createChat({
      systemUser: 'alice',
      agentId: 'claude',
      cwd: '/tmp/proj',
      title: 'Team chat',
    })

    const blocker = taskStore.createTask({
      chatId: chat.id,
      title: '设计数据库表',
      owner: 'architect',
    })
    const dependent = taskStore.createTask({
      chatId: chat.id,
      title: '实现 API 路由',
      blockedBy: [blocker.id],
      owner: 'backend',
    })
    const secondary = taskStore.createTask({
      chatId: chat.id,
      title: '编写集成测试',
      blockedBy: [blocker.id, dependent.id],
    })

    expect(blocker.blocked).toBe(false)
    expect(dependent.blocked).toBe(true)
    expect(dependent.blockedBy).toEqual([blocker.id])
    expect(secondary.blocked).toBe(true)

    // Completing blocker automatically unblocks dependent (while secondary still awaits dependent).
    taskStore.updateTask(chat.id, blocker.id, { status: 'completed' })
    expect(taskStore.getTask(chat.id, dependent.id)!.blocked).toBe(false)
    expect(taskStore.getTask(chat.id, secondary.id)!.blocked).toBe(true)

    // Deleting dependent strips its id from secondary.blockedBy; since blocker is already completed, secondary unblocks.
    expect(taskStore.deleteTask(chat.id, dependent.id)).toBe(true)
    const afterDelete = taskStore.getTask(chat.id, secondary.id)!
    expect(afterDelete.blockedBy).toEqual([blocker.id])
    expect(afterDelete.blocked).toBe(false)

    // Deleting the parent chat cascades to acp_shared_tasks.
    expect(chatStore.deleteChat(chat.id)).toBe(true)
    const countRow = db
      .prepare('SELECT COUNT(*) AS cnt FROM acp_shared_tasks WHERE chat_id = $chatId')
      .get({ $chatId: chat.id }) as { cnt: number }
    expect(countRow.cnt).toBe(0)
  })

  // S2: Same-chat blocker validation & self/transitive DAG cycle detection
  test('S2: rejects cross-chat blockers and detects self & transitive DAG cycles', () => {
    const chatA = chatStore.createChat({ systemUser: 'alice', agentId: 'claude', cwd: '/tmp/a' })
    const chatB = chatStore.createChat({ systemUser: 'alice', agentId: 'codex', cwd: '/tmp/b' })

    const foreignTask = taskStore.createTask({ chatId: chatB.id, title: '他会话任务' })
    expect(() =>
      taskStore.createTask({
        chatId: chatA.id,
        title: '跨会话依赖',
        blockedBy: [foreignTask.id],
      })
    ).toThrow(SharedTaskError)

    const t1 = taskStore.createTask({ chatId: chatA.id, title: 'Task A' })
    const t2 = taskStore.createTask({ chatId: chatA.id, title: 'Task B', blockedBy: [t1.id] })
    const t3 = taskStore.createTask({ chatId: chatA.id, title: 'Task C', blockedBy: [t2.id] })

    // Self-cycle: t1 -> t1
    let selfErr: unknown
    try {
      taskStore.updateTask(chatA.id, t1.id, { blockedBy: [t1.id] })
    } catch (err) {
      selfErr = err
    }
    expect(selfErr).toBeInstanceOf(SharedTaskError)
    expect((selfErr as SharedTaskError).code).toBe('cycle')
    expect((selfErr as SharedTaskError).status).toBe(400)

    // Transitive cycle: t1 blockedBy t3 when t3 -> t2 -> t1
    let transitiveErr: unknown
    try {
      taskStore.updateTask(chatA.id, t1.id, { blockedBy: [t3.id] })
    } catch (err) {
      transitiveErr = err
    }
    expect(transitiveErr).toBeInstanceOf(SharedTaskError)
    expect((transitiveErr as SharedTaskError).code).toBe('cycle')
    expect((transitiveErr as SharedTaskError).status).toBe(400)
  })

  // S3: Shared Task HTTP routes with 403/404/400 ownership & error handling
  test('S3: enforces 403/404/400 and CRUD on /api/chats/:id/shared-tasks routes', async () => {
    const service = new AcpChatService(db, {
      specs: [{ id: 'agy', name: 'Antigravity', command: ['echo', 'acp'], idleMinutes: 10 }],
    })
    const app: Hono = createAcpRoutes({
      chatService: service,
      resolveSystemUser: (requested) =>
        requested === 'alice' || requested === 'bob' ? requested : null,
      defaultCwd: (u) => `/home/${u}`,
    })

    try {
      const aliceChat = service.createChat({
        systemUser: 'alice',
        agentId: 'agy',
        cwd: '/home/alice/repo',
      })

      // Disallowed user -> 403
      const forbiddenRes = await app.request(
        `http://localhost/chats/${aliceChat.id}/shared-tasks?systemUser=mallory`
      )
      expect(forbiddenRes.status).toBe(403)

      // Unknown or foreign chat -> 404
      const foreignGet = await app.request(
        `http://localhost/chats/${aliceChat.id}/shared-tasks?systemUser=bob`
      )
      expect(foreignGet.status).toBe(404)

      const missingGet = await app.request(
        'http://localhost/chats/non-existent/shared-tasks?systemUser=alice'
      )
      expect(missingGet.status).toBe(404)

      // Create two tasks
      const createA = await app.request(
        `http://localhost/chats/${aliceChat.id}/shared-tasks`,
        {
          method: 'POST',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify({ systemUser: 'alice', title: 'Step 1' }),
        }
      )
      expect(createA.status).toBe(201)
      const { task: taskA } = (await createA.json()) as { task: { id: string } }

      const createB = await app.request(
        `http://localhost/chats/${aliceChat.id}/shared-tasks`,
        {
          method: 'POST',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify({
            systemUser: 'alice',
            title: 'Step 2',
            blockedBy: [taskA.id],
          }),
        }
      )
      expect(createB.status).toBe(201)
      const { task: taskB } = (await createB.json()) as {
        task: { id: string; blocked: boolean }
      }
      expect(taskB.blocked).toBe(true)

      // Cycle attempt via PATCH -> 400
      const cyclePatch = await app.request(
        `http://localhost/chats/${aliceChat.id}/shared-tasks/${taskA.id}`,
        {
          method: 'PATCH',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify({ systemUser: 'alice', blockedBy: [taskB.id] }),
        }
      )
      expect(cyclePatch.status).toBe(400)

      // Foreign PATCH / DELETE -> 404
      const foreignPatch = await app.request(
        `http://localhost/chats/${aliceChat.id}/shared-tasks/${taskA.id}`,
        {
          method: 'PATCH',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify({ systemUser: 'bob', status: 'completed' }),
        }
      )
      expect(foreignPatch.status).toBe(404)

      // Complete taskA -> unblocks taskB
      const okPatch = await app.request(
        `http://localhost/chats/${aliceChat.id}/shared-tasks/${taskA.id}`,
        {
          method: 'PATCH',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify({ systemUser: 'alice', status: 'completed' }),
        }
      )
      expect(okPatch.status).toBe(200)

      const listRes = await app.request(
        `http://localhost/chats/${aliceChat.id}/shared-tasks?systemUser=alice`
      )
      expect(listRes.status).toBe(200)
      const listBody = (await listRes.json()) as {
        tasks: Array<{ id: string; blocked: boolean }>
      }
      expect(listBody.tasks.find((t) => t.id === taskB.id)?.blocked).toBe(false)

      // Delete missing task -> 404, existing task -> 200
      const missingDelete = await app.request(
        `http://localhost/chats/${aliceChat.id}/shared-tasks/missing-id?systemUser=alice`,
        { method: 'DELETE' }
      )
      expect(missingDelete.status).toBe(404)

      const okDelete = await app.request(
        `http://localhost/chats/${aliceChat.id}/shared-tasks/${taskB.id}?systemUser=alice`,
        { method: 'DELETE' }
      )
      expect(okDelete.status).toBe(200)
    } finally {
      await service.shutdown()
    }
  })
})

describe('croner Scheduled Automations & HTTP routes', () => {
  let db: SQLiteDatabase

  beforeEach(() => {
    db = new SQLiteDatabase(':memory:')
  })

  afterEach(() => {
    db.close()
  })

  // S4: croner schedule validation, nextRunAt calculation & SQLite cascade delete
  test('S4: validates cron/once/interval schedules with croner and cascades run history on delete', async () => {
    const fixedNow = new Date('2026-12-30T00:00:00.000Z')

    // Valid 5-field cron with timezone
    const cron5 = validateAutomationSchedule(
      { scheduleKind: 'cron', cronExpression: '0 9 * * *', timezone: 'Asia/Shanghai' },
      fixedNow
    )
    expect(cron5.cronExpression).toBe('0 9 * * *')
    expect(cron5.nextRunAt).toBe('2026-12-30T01:00:00.000Z')

    // Valid 6-field cron (with seconds)
    const cron6 = validateAutomationSchedule(
      { scheduleKind: 'cron', cronExpression: '30 15 10 * * 1-5', timezone: 'UTC' },
      fixedNow
    )
    expect(cron6.nextRunAt).toBe('2026-12-30T10:15:30.000Z')

    // Valid future once & >=60s interval
    const futureIso = '2026-12-31T12:00:00.000Z'
    const onceOk = validateAutomationSchedule(
      { scheduleKind: 'once', runAt: futureIso },
      fixedNow
    )
    expect(onceOk.nextRunAt).toBe(futureIso)

    const intervalOk = validateAutomationSchedule(
      { scheduleKind: 'interval', intervalSeconds: 120 },
      fixedNow
    )
    expect(intervalOk.nextRunAt).toBe('2026-12-30T00:02:00.000Z')

    // Invalid cron, past/invalid once, too-short interval -> AutomationError (status 400)
    for (const invalid of [
      { scheduleKind: 'cron' as const, cronExpression: 'not a valid cron' },
      { scheduleKind: 'once' as const, runAt: '2026-12-29T00:00:00.000Z' },
      { scheduleKind: 'once' as const, runAt: 'invalid-date' },
      { scheduleKind: 'interval' as const, intervalSeconds: 59 },
    ]) {
      let caught: unknown
      try {
        validateAutomationSchedule(invalid, fixedNow)
      } catch (err) {
        caught = err
      }
      expect(caught).toBeInstanceOf(AutomationError)
      expect((caught as AutomationError).status).toBe(400)
    }

    // Persistence + cascade delete of acp_automation_runs
    const delivery: AutomationDeliveryAdapter = {
      hasOwnedChat: () => false,
      createChat: () => ({ id: 'chat-new-1' }),
      sendMessage: async () => ({}),
    }
    const scheduler = new AutomationScheduler(db, delivery, { autoStart: false })
    const created = scheduler.createAutomation({
      systemUser: 'alice',
      name: 'Morning check',
      prompt: 'Check status',
      scheduleKind: 'cron',
      cronExpression: '0 9 * * *',
      targetMode: 'new_chat',
      agentId: 'claude',
      cwd: '/home/alice/repo',
    })
    await scheduler.runNow(created.id, 'alice', 'manual')
    expect(scheduler.listRuns(created.id, 'alice')).toHaveLength(1)

    expect(scheduler.deleteAutomation(created.id, 'alice')).toBe(true)
    const runRows = db
      .prepare('SELECT COUNT(*) AS cnt FROM acp_automation_runs WHERE automation_id = $id')
      .get({ $id: created.id }) as { cnt: number }
    expect(runRows.cnt).toBe(0)
    scheduler.shutdown()
  })

  // S5: runNow supports new_chat & existing_chat, records history, increments runCount, disables once, handles missing targetChatId
  test('S5: runNow delivers to new_chat and existing_chat, disables once tasks, and marks missing chat as failed', async () => {
    const ownedChats = new Set<string>(['existing-chat-1'])
    const createdChats: Array<{ agentId: string; cwd: string; title: string }> = []
    const sentMessages: Array<{ chatId: string; systemUser: string; text: string }> = []

    const delivery: AutomationDeliveryAdapter = {
      hasOwnedChat: (chatId, user) => user === 'alice' && ownedChats.has(chatId),
      createChat: (input) => {
        createdChats.push({ agentId: input.agentId, cwd: input.cwd, title: input.title })
        return { id: `created-${createdChats.length}` }
      },
      sendMessage: async (chatId, systemUser, input) => {
        sentMessages.push({ chatId, systemUser, text: input.text })
        return {}
      },
    }

    const scheduler = new AutomationScheduler(db, delivery, { autoStart: false })

    // 1) new_chat mode (once schedule -> disabled after execution)
    const onceAuto = scheduler.createAutomation({
      systemUser: 'alice',
      name: 'One-shot audit',
      prompt: 'Run audit',
      scheduleKind: 'once',
      runAt: new Date(Date.now() + 60_000).toISOString(),
      targetMode: 'new_chat',
      agentId: 'codex',
      cwd: '/home/alice/work',
    })
    const onceRes = await scheduler.runNow(onceAuto.id, 'alice', 'manual')
    expect(onceRes).not.toBeNull()
    expect(onceRes!.run.status).toBe('succeeded')
    expect(onceRes!.run.chatId).toBe('created-1')
    expect(onceRes!.automation.runCount).toBe(1)
    expect(onceRes!.automation.enabled).toBe(false)
    expect(createdChats).toEqual([
      { agentId: 'codex', cwd: '/home/alice/work', title: '[定时] One-shot audit' },
    ])
    expect(sentMessages[0]).toEqual({
      chatId: 'created-1',
      systemUser: 'alice',
      text: 'Run audit',
    })

    // 2) existing_chat mode: succeeds while owned, fails cleanly after chat disappears
    const existingAuto = scheduler.createAutomation({
      systemUser: 'alice',
      name: 'Existing chat ping',
      prompt: 'Ping target chat',
      scheduleKind: 'interval',
      intervalSeconds: 120,
      targetMode: 'existing_chat',
      targetChatId: 'existing-chat-1',
      agentId: 'claude',
      cwd: '/home/alice/work',
    })
    const okRes = await scheduler.runNow(existingAuto.id, 'alice', 'schedule')
    expect(okRes!.run.status).toBe('succeeded')
    expect(okRes!.run.chatId).toBe('existing-chat-1')
    expect(okRes!.automation.runCount).toBe(1)

    // Simulate deleted target chat
    ownedChats.delete('existing-chat-1')
    const failRes = await scheduler.runNow(existingAuto.id, 'alice', 'schedule')
    expect(failRes!.run.status).toBe('failed')
    expect(failRes!.run.error).toBeTruthy()
    expect(failRes!.automation.lastRunStatus).toBe('failed')
    expect(failRes!.automation.runCount).toBe(2)

    const runs = scheduler.listRuns(existingAuto.id, 'alice')!
    expect(runs).toHaveLength(2)
    expect(runs.map((r) => r.status)).toEqual(['failed', 'succeeded'])

    scheduler.shutdown()
  })

  // S6: AcpChatService.startDrain pauses AutomationScheduler so draining generations never double-fire
  test('S6: AcpChatService.startDrain pauses automation scheduler to prevent double-firing', async () => {
    const service = new AcpChatService(db, {
      specs: [{ id: 'agy', name: 'Antigravity', command: ['echo', 'acp'], idleMinutes: 10 }],
    })
    const pauseSpy = spyOn(service.automations, 'pause')
    try {
      service.createAutomation({
        systemUser: 'alice',
        name: 'Periodic task',
        prompt: 'Check',
        scheduleKind: 'cron',
        cronExpression: '0 * * * *',
        targetMode: 'new_chat',
        agentId: 'agy',
        cwd: '/home/alice',
      })
      expect(service.automations.isPaused).toBe(false)

      const drainRes = await service.startDrain({ graceMs: 50, pollMs: 20 })
      expect(drainRes.draining).toBe(true)
      expect(pauseSpy).toHaveBeenCalledTimes(1)
      expect(service.automations.isPaused).toBe(true)
    } finally {
      await service.shutdown()
    }
  })

  // S7: Automation HTTP routes with 403/404/400 user isolation & CRUD/run/runs
  test('S7: enforces 403/404/400 user isolation and CRUD/run/runs on /api/acp/automations routes', async () => {
    const service = new AcpChatService(db, {
      specs: [{ id: 'agy', name: 'Antigravity', command: ['echo', 'acp'], idleMinutes: 10 }],
    })
    // Avoid spawning a real ACP binary when runNow triggers sendMessage
    spyOn(service, 'sendMessage').mockImplementation(async () => ({
      queuedMessages: [],
      chat: {} as never,
    }))
    const app: Hono = createAcpRoutes({
      chatService: service,
      resolveSystemUser: (requested) =>
        requested === 'alice' || requested === 'bob' ? requested : null,
      defaultCwd: (u) => `/home/${u}`,
    })

    try {
      // Disallowed user -> 403
      expect((await app.request('http://localhost/acp/automations?systemUser=mallory')).status).toBe(
        403
      )

      // Invalid schedule -> 400
      const invalidRes = await app.request('http://localhost/acp/automations', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({
          systemUser: 'alice',
          name: 'Bad cron',
          prompt: 'Hello',
          scheduleKind: 'cron',
          cronExpression: 'bad expr',
        }),
      })
      expect(invalidRes.status).toBe(400)

      // Create valid automation for alice
      const createRes = await app.request('http://localhost/acp/automations', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({
          systemUser: 'alice',
          name: 'Daily summary',
          prompt: 'Summarize changes',
          scheduleKind: 'cron',
          cronExpression: '0 9 * * *',
          targetMode: 'new_chat',
          agentId: 'agy',
        }),
      })
      expect(createRes.status).toBe(201)
      const { automation } = (await createRes.json()) as {
        automation: { id: string; enabled: boolean }
      }

      // Cross-user isolation: bob gets 404 on PATCH / DELETE / run / runs and empty list
      const bobList = await app.request('http://localhost/acp/automations?systemUser=bob')
      expect(((await bobList.json()) as { automations: unknown[] }).automations).toHaveLength(0)

      expect(
        (
          await app.request(`http://localhost/acp/automations/${automation.id}`, {
            method: 'PATCH',
            headers: { 'content-type': 'application/json' },
            body: JSON.stringify({ systemUser: 'bob', enabled: false }),
          })
        ).status
      ).toBe(404)

      expect(
        (
          await app.request(
            `http://localhost/acp/automations/${automation.id}/run?systemUser=bob`,
            { method: 'POST' }
          )
        ).status
      ).toBe(404)

      expect(
        (
          await app.request(
            `http://localhost/acp/automations/${automation.id}/runs?systemUser=bob`
          )
        ).status
      ).toBe(404)

      expect(
        (
          await app.request(
            `http://localhost/acp/automations/${automation.id}?systemUser=bob`,
            { method: 'DELETE' }
          )
        ).status
      ).toBe(404)

      // Alice runs, pauses, checks runs, and deletes
      const runRes = await app.request(
        `http://localhost/acp/automations/${automation.id}/run`,
        {
          method: 'POST',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify({ systemUser: 'alice' }),
        }
      )
      expect(runRes.status).toBe(200)
      const runBody = (await runRes.json()) as { run: { status: string } }
      expect(runBody.run.status).toBe('succeeded')

      const runsRes = await app.request(
        `http://localhost/acp/automations/${automation.id}/runs?systemUser=alice`
      )
      expect(runsRes.status).toBe(200)
      expect(((await runsRes.json()) as { runs: unknown[] }).runs).toHaveLength(1)

      const patchRes = await app.request(
        `http://localhost/acp/automations/${automation.id}`,
        {
          method: 'PATCH',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify({ systemUser: 'alice', enabled: false }),
        }
      )
      expect(patchRes.status).toBe(200)
      expect(
        ((await patchRes.json()) as { automation: { enabled: boolean } }).automation.enabled
      ).toBe(false)

      const deleteRes = await app.request(
        `http://localhost/acp/automations/${automation.id}?systemUser=alice`,
        { method: 'DELETE' }
      )
      expect(deleteRes.status).toBe(200)
    } finally {
      await service.shutdown()
    }
  })
})
