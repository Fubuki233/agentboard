import { describe, expect, test } from 'bun:test'
import { Database as SQLiteDatabase } from 'bun:sqlite'
import { SessionTaskTracker } from '../acp/backgroundTasks'
import { AcpChatService } from '../acp/service'

describe('ACP SessionTaskTracker status accuracy', () => {
  test('classifies autonomous-turn-* task IDs as autonomous even without explicit taskType', () => {
    const tracker = new SessionTaskTracker()
    const spawned = tracker.applyAsyncTaskSpawned({
      asyncTaskId: 'autonomous-turn-3d9a',
      description: 'Agent follow-up report',
    })
    expect(spawned?.kind).toBe('autonomous')

    const progress = tracker.applyAsyncTaskProgress({
      asyncTaskId: 'autonomous-turn-7f1b',
      summary: 'Working on follow-up',
    })
    expect(progress?.kind).toBe('autonomous')

    const visible = tracker.list().filter((t) => t.kind !== 'autonomous')
    expect(visible).toHaveLength(0)
  })

  test('settleFallbackTasks completes heuristic fallback tasks while preserving native async tasks', () => {
    const tracker = new SessionTaskTracker()

    // Native Claude async shell (authoritative lifecycle via async_task_state_update)
    tracker.applyAsyncTaskSpawned({
      asyncTaskId: 'bffog199b',
      taskType: 'shell',
      description: 'Long running training job',
    })

    // Heuristic AGY fallback subagent task (no native completion event)
    tracker.observeToolCall({
      toolCallId: 'call_1076848467066',
      title: 'invoke_subagent',
      rawInput: { Role: 'QA Engineer', Prompt: 'Verify PR' },
      rawOutput: '',
    })

    // Heuristic AGY fallback background command
    tracker.observeToolCall({
      toolCallId: 'call_cmd_1',
      title: 'run_command',
      rawInput: { CommandLine: 'bun test' },
      rawOutput: 'Tool is running in the background as task id "conv/task-1"',
    })

    expect(tracker.activeCount).toBe(3)

    // When parent turn finishes, heuristic fallback tasks settle while native task stays running
    const changed = tracker.settleFallbackTasks('completed')
    expect(changed).toBe(true)

    expect(tracker.get('bffog199b')?.status).toBe('running')
    expect(tracker.get('call_1076848467066')?.status).toBe('completed')
    expect(tracker.get('conv/task-1')?.status).toBe('completed')
    expect(tracker.activeCount).toBe(1)
  })

  test('marks AGY background task completed when tool output reports Task id finished', () => {
    const tracker = new SessionTaskTracker()
    tracker.observeToolCall({
      toolCallId: 'call_bg',
      title: 'run_command',
      rawInput: { CommandLine: 'bun run build' },
      rawOutput: 'Command is running in the background. Task id "conv/task-99"',
    })
    expect(tracker.get('conv/task-99')?.status).toBe('running')

    tracker.observeToolCall({
      toolCallId: 'call_bg_done',
      title: 'notification',
      rawOutput: 'Task id "conv/task-99" finished with result: exit 0',
    })
    expect(tracker.get('conv/task-99')?.status).toBe('completed')
    expect(tracker.activeCount).toBe(0)
  })
})

describe('ACP autonomous turn & tool_call_update notification filtering', () => {
  test('ignores stray tool_call_update when idle and never fires completion for tool-only autonomous turns', async () => {
    const db = new SQLiteDatabase(':memory:')
    const notifications: Array<{ kind: string; body: string }> = []
    const service = new AcpChatService(db, {
      specs: [{ id: 'claude', name: 'Claude Code', command: ['claude'], idleMinutes: 0 }],
      onNotify: (n) => notifications.push({ kind: n.kind, body: n.body }),
    })

    const created = service.createChat({
      systemUser: 'zyh',
      slot: 'default',
      agentId: 'claude',
      cwd: '/tmp',
      title: 'Test BG Chat',
      acpSessionId: 'sess-bg-1',
    })

    const svc = service as unknown as {
      handleAutonomousTurnEvent: (
        user: string,
        sessionId: string,
        event:
          | { kind: 'start'; cause?: string }
          | { kind: 'update'; update: Record<string, unknown> }
          | { kind: 'end'; failed?: boolean }
      ) => void
      finishAutonomousTurn: (chat: unknown) => void
    }

    // 1. Stray tool_call_update from an earlier turn's background shell while idle
    svc.handleAutonomousTurnEvent('zyh', 'sess-bg-1', {
      kind: 'update',
      update: {
        sessionUpdate: 'tool_call_update',
        toolCallId: 'toolu_prev_bg',
        status: 'in_progress',
      },
    })
    expect(service.hasActiveTurn(created.id)).toBe(false)
    expect(service.getChatDetail(created.id, 'zyh')?.messages).toHaveLength(0)
    expect(notifications).toHaveLength(0)

    // 2. Real autonomous turn that only runs a tool call with no assistant text reply
    svc.handleAutonomousTurnEvent('zyh', 'sess-bg-1', { kind: 'start' })
    svc.handleAutonomousTurnEvent('zyh', 'sess-bg-1', {
      kind: 'update',
      update: {
        sessionUpdate: 'tool_call',
        toolCallId: 'toolu_new_1',
        title: 'Bash: check log',
        status: 'completed',
        rawOutput: 'ok',
      },
    })
    expect(service.hasActiveTurn(created.id)).toBe(true)
    svc.handleAutonomousTurnEvent('zyh', 'sess-bg-1', { kind: 'end' })
    expect(service.hasActiveTurn(created.id)).toBe(false)
    expect(notifications).toHaveLength(0)

    // 3. Real autonomous turn that produces an assistant text reply DOES fire completion once
    svc.handleAutonomousTurnEvent('zyh', 'sess-bg-1', { kind: 'start' })
    svc.handleAutonomousTurnEvent('zyh', 'sess-bg-1', {
      kind: 'update',
      update: {
        sessionUpdate: 'agent_message_chunk',
        content: { type: 'text', text: '后台任务已完成，结果正常。' },
      },
    })
    svc.handleAutonomousTurnEvent('zyh', 'sess-bg-1', { kind: 'end' })
    expect(notifications).toEqual([
      { kind: 'completion', body: '后台任务已完成，结果正常。' },
    ])

    await service.shutdown()
    db.close()
  })
})
