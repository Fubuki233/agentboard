import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, mock, test } from 'bun:test'
import TestRenderer, { act, type ReactTestInstance } from 'react-test-renderer'
import type {
  ChatBackgroundTask,
  ScheduledAutomation,
  ScheduledAutomationRun,
  SharedTaskItem,
} from '@shared/acp'

await import('../i18n/index')
const { default: i18n } = await import('i18next')
const { default: SharedTaskBoard } = await import('../components/chat/SharedTaskBoard')
const { default: ChatBackgroundTasksBar } = await import(
  '../components/chat/ChatBackgroundTasksBar'
)
const { default: AutomationsPanel } = await import('../components/AutomationsPanel')
const { default: ActivityBar } = await import('../components/ActivityBar')
const { default: SidebarPanels } = await import('../components/SidebarPanels')
const { SIDEBAR_VIEWS } = await import('../stores/workspaceStore')
const { useChatStore } = await import('../stores/chatStore')

const globalAny = globalThis as Record<string, unknown>

const originalFetch = globalAny.fetch
const originalDocument = globalAny.document
const originalWindow = globalAny.window
const mounted: TestRenderer.ReactTestRenderer[] = []

const flushAsync = async () => {
  await act(async () => {
    await new Promise((resolve) => setTimeout(resolve, 10))
  })
}

function findByTestId(root: ReactTestInstance, testId: string): ReactTestInstance[] {
  return root.findAll(
    (node) => typeof node.type === 'string' && node.props['data-testid'] === testId
  )
}

function collectTextNodes(node: ReactTestInstance | string): string[] {
  if (typeof node === 'string') return [node]
  const texts: string[] = []
  for (const child of node.children) {
    if (typeof child === 'string') texts.push(child)
    else texts.push(...collectTextNodes(child))
  }
  return texts
}

function jsonResponse(payload: unknown, status = 200): Response {
  return new Response(JSON.stringify(payload), {
    status,
    headers: { 'Content-Type': 'application/json' },
  })
}

function makeTask(overrides: Partial<SharedTaskItem> = {}): SharedTaskItem {
  return {
    id: 'task-1',
    chatId: 'chat-1',
    title: '初始化架构',
    status: 'pending',
    blocked: false,
    blockedBy: [],
    revision: 1,
    createdAt: '2026-12-30T01:00:00.000Z',
    updatedAt: '2026-12-30T01:00:00.000Z',
    ...overrides,
  }
}

function makeAutomation(overrides: Partial<ScheduledAutomation> = {}): ScheduledAutomation {
  return {
    id: 'auto-1',
    systemUser: 'alice',
    slot: null,
    name: '每日代码巡检',
    prompt: '检查最近提交并输出摘要',
    enabled: true,
    scheduleKind: 'cron',
    cronExpression: '0 9 * * *',
    runAt: null,
    intervalSeconds: null,
    timezone: 'Asia/Shanghai',
    targetMode: 'new_chat',
    targetChatId: null,
    agentId: 'claude',
    cwd: '/shared/agentboard',
    nextRunAt: '2026-12-31T01:00:00.000Z',
    lastRunAt: null,
    lastRunStatus: null,
    lastError: null,
    runCount: 0,
    createdAt: '2026-12-30T01:00:00.000Z',
    updatedAt: '2026-12-30T01:00:00.000Z',
    ...overrides,
  }
}

beforeAll(async () => {
  await i18n.changeLanguage('zh')
})

beforeEach(() => {
  useChatStore.setState({ chats: [] })
  globalAny.document = undefined
  globalAny.window = {
    addEventListener: () => {},
    removeEventListener: () => {},
  } as unknown as Window & typeof globalThis
})

afterEach(() => {
  for (const renderer of mounted.splice(0)) {
    act(() => renderer.unmount())
  }
  globalAny.fetch = originalFetch
  globalAny.document = originalDocument
  globalAny.window = originalWindow
})

afterAll(async () => {
  await i18n.changeLanguage('en')
})

describe('SharedTaskBoard, AutomationsPanel & Sidebar UI', () => {
  // C1: SharedTaskBoard DAG rendering, creation with blocker checkboxes, status cycling, deletion & ChatBackgroundTasksBar integration
  test('C1: SharedTaskBoard renders blocked state, creates with blocker, cycles status, deletes, and integrates into ChatBackgroundTasksBar', async () => {
    let tasks: SharedTaskItem[] = [
      makeTask({ id: 't-1', title: '步骤一', status: 'pending', blocked: false }),
      makeTask({
        id: 't-2',
        title: '步骤二',
        status: 'pending',
        blocked: true,
        blockedBy: ['t-1'],
      }),
    ]

    const recomputeBlocked = () => {
      const statusMap = new Map(tasks.map((t) => [t.id, t.status]))
      tasks = tasks.map((t) => ({
        ...t,
        blockedBy: t.blockedBy.filter((id) => statusMap.has(id)),
        blocked:
          t.status === 'pending' &&
          t.blockedBy.some((id) => statusMap.has(id) && statusMap.get(id) !== 'completed'),
      }))
    }

    globalAny.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = typeof input === 'string' ? input : input.toString()
      const method = (init?.method ?? 'GET').toUpperCase()
      if (url.includes('/shared-tasks') && method === 'GET') {
        return jsonResponse({ tasks })
      }
      if (url.includes('/shared-tasks') && method === 'POST') {
        const body = JSON.parse(String(init?.body ?? '{}')) as {
          title: string
          blockedBy?: string[]
        }
        const created = makeTask({
          id: 't-3',
          title: body.title,
          blockedBy: body.blockedBy ?? [],
        })
        tasks = [...tasks, created]
        recomputeBlocked()
        return jsonResponse({ task: tasks.find((t) => t.id === 't-3') }, 201)
      }
      if (url.includes('/shared-tasks/') && method === 'PATCH') {
        const id = url.split('/shared-tasks/')[1]!.split('?')[0]!
        const body = JSON.parse(String(init?.body ?? '{}')) as { status?: SharedTaskItem['status'] }
        tasks = tasks.map((t) => (t.id === id ? { ...t, status: body.status ?? t.status } : t))
        recomputeBlocked()
        return jsonResponse({ task: tasks.find((t) => t.id === id) })
      }
      if (url.includes('/shared-tasks/') && method === 'DELETE') {
        const id = url.split('/shared-tasks/')[1]!.split('?')[0]!
        tasks = tasks.filter((t) => t.id !== id)
        recomputeBlocked()
        return jsonResponse({ ok: true })
      }
      return jsonResponse({ error: 'Not found' }, 404)
    }) as unknown as typeof fetch

    const bgTasks: ChatBackgroundTask[] = [
      {
        id: 'sub-1',
        kind: 'subagent',
        name: 'worker-1',
        description: '实现任务面板',
        status: 'running',
        startedAt: '2026-12-30T01:00:00.000Z',
        updatedAt: '2026-12-30T01:00:05.000Z',
      },
    ]

    let renderer!: TestRenderer.ReactTestRenderer
    act(() => {
      renderer = TestRenderer.create(
        <ChatBackgroundTasksBar chatId="chat-1" systemUser="alice" tasks={bgTasks} />
      )
    })
    mounted.push(renderer)

    // Toggle SharedTaskBoard inside ChatBackgroundTasksBar
    const toggleBoardBtn = findByTestId(renderer.root, 'bg-tasks-board-toggle')[0]!
    act(() => toggleBoardBtn.props.onClick())
    await flushAsync()

    expect(findByTestId(renderer.root, 'shared-task-board')).toHaveLength(1)
    expect(findByTestId(renderer.root, 'shared-task-badge-t-2')).toHaveLength(1)

    // Open inline create form, check t-1 as blocker, submit t-3
    act(() => findByTestId(renderer.root, 'shared-task-add-toggle')[0]!.props.onClick())
    act(() => {
      findByTestId(renderer.root, 'shared-task-title-input')[0]!.props.onChange({
        target: { value: '步骤三' },
      })
      findByTestId(renderer.root, 'shared-task-blocker-t-1')[0]!.props.onChange()
    })
    await act(async () => {
      await findByTestId(renderer.root, 'shared-task-create-form')[0]!.props.onSubmit({
        preventDefault: () => {},
      })
    })
    await flushAsync()
    expect(findByTestId(renderer.root, 'shared-task-row-t-3')).toHaveLength(1)
    expect(findByTestId(renderer.root, 'shared-task-badge-t-3')).toHaveLength(1)

    // Cycle t-1 status: pending -> in_progress -> completed (unblocks t-2 and t-3)
    await act(async () => {
      await findByTestId(renderer.root, 'shared-task-toggle-t-1')[0]!.props.onClick()
    })
    await act(async () => {
      await findByTestId(renderer.root, 'shared-task-toggle-t-1')[0]!.props.onClick()
    })
    await flushAsync()
    expect(findByTestId(renderer.root, 'shared-task-badge-t-2')).toHaveLength(0)
    expect(findByTestId(renderer.root, 'shared-task-badge-t-3')).toHaveLength(0)

    // Delete t-3
    await act(async () => {
      await findByTestId(renderer.root, 'shared-task-delete-t-3')[0]!.props.onClick()
    })
    await flushAsync()
    expect(findByTestId(renderer.root, 'shared-task-row-t-3')).toHaveLength(0)
  })

  // C2: AutomationsPanel lists automations, supports pause/resume, run-now, and viewing delivery history
  test('C2: AutomationsPanel lists automations, toggles pause/resume, runs now, and displays delivery history', async () => {
    let automation = makeAutomation()
    let runs: ScheduledAutomationRun[] = [
      {
        id: 'run-0',
        automationId: 'auto-1',
        chatId: 'chat-old',
        status: 'succeeded',
        triggeredBy: 'schedule',
        startedAt: '2026-12-29T09:00:00.000Z',
        finishedAt: '2026-12-29T09:00:03.000Z',
        error: null,
      },
    ]

    globalAny.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = typeof input === 'string' ? input : input.toString()
      const method = (init?.method ?? 'GET').toUpperCase()
      if (url.includes('/api/acp/automations/auto-1/runs') && method === 'GET') {
        return jsonResponse({ runs })
      }
      if (url.includes('/api/acp/automations/auto-1/run') && method === 'POST') {
        const newRun: ScheduledAutomationRun = {
          id: 'run-1',
          automationId: 'auto-1',
          chatId: 'chat-new',
          status: 'succeeded',
          triggeredBy: 'manual',
          startedAt: '2026-12-30T05:00:00.000Z',
          finishedAt: '2026-12-30T05:00:02.000Z',
          error: null,
        }
        runs = [newRun, ...runs]
        automation = { ...automation, runCount: automation.runCount + 1 }
        return jsonResponse({ automation, run: newRun })
      }
      if (url.includes('/api/acp/automations/auto-1') && method === 'PATCH') {
        const body = JSON.parse(String(init?.body ?? '{}')) as { enabled?: boolean }
        automation = { ...automation, enabled: body.enabled ?? automation.enabled }
        return jsonResponse({ automation })
      }
      if (url.includes('/api/acp/automations') && method === 'GET') {
        return jsonResponse({ automations: [automation] })
      }
      return jsonResponse({ error: 'Not found' }, 404)
    }) as unknown as typeof fetch

    let renderer!: TestRenderer.ReactTestRenderer
    act(() => {
      renderer = TestRenderer.create(<AutomationsPanel systemUser="alice" />)
    })
    mounted.push(renderer)
    await flushAsync()

    expect(findByTestId(renderer.root, 'automation-item-auto-1')).toHaveLength(1)

    // Pause automation
    await act(async () => {
      await findByTestId(renderer.root, 'automation-toggle-auto-1')[0]!.props.onClick({
        stopPropagation: () => {},
      })
    })
    await flushAsync()
    expect(automation.enabled).toBe(false)
    expect(collectTextNodes(renderer.root).join(' ')).toContain('已暂停')

    // Run now -> expands delivery history
    await act(async () => {
      await findByTestId(renderer.root, 'automation-run-auto-1')[0]!.props.onClick({
        stopPropagation: () => {},
      })
    })
    await flushAsync()
    expect(automation.runCount).toBe(1)
    expect(findByTestId(renderer.root, 'automation-runs-auto-1')).toHaveLength(1)
    expect(collectTextNodes(findByTestId(renderer.root, 'automation-runs-auto-1')[0]!).join(' ')).toContain(
      '成功'
    )
  })

  // C3: AutomationsPanel creates an automation via centered modal dialog (role="dialog", aria-modal="true")
  test('C3: AutomationsPanel opens centered modal dialog and creates a scheduled automation', async () => {
    const createdPayloads: Array<Record<string, unknown>> = []
    globalAny.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = typeof input === 'string' ? input : input.toString()
      const method = (init?.method ?? 'GET').toUpperCase()
      if (url.includes('/api/acp/automations') && method === 'GET') {
        return jsonResponse({ automations: [] })
      }
      if (url.includes('/api/acp/automations') && method === 'POST') {
        const body = JSON.parse(String(init?.body ?? '{}')) as Record<string, unknown>
        createdPayloads.push(body)
        return jsonResponse(
          {
            automation: makeAutomation({
              id: 'auto-created',
              name: String(body.name ?? ''),
              prompt: String(body.prompt ?? ''),
              cronExpression: String(body.cronExpression ?? ''),
            }),
          },
          201
        )
      }
      return jsonResponse({ error: 'Not found' }, 404)
    }) as unknown as typeof fetch

    let renderer!: TestRenderer.ReactTestRenderer
    act(() => {
      renderer = TestRenderer.create(
        <AutomationsPanel systemUser="alice" defaultCwd="/home/alice/project" />
      )
    })
    mounted.push(renderer)
    await flushAsync()

    // Click empty-state create button to open modal
    act(() => {
      findByTestId(renderer.root, 'automation-empty-create-btn')[0]!.props.onClick()
    })

    const modal = findByTestId(renderer.root, 'automation-create-modal')[0]!
    expect(modal.props.role).toBe('dialog')
    expect(modal.props['aria-modal']).toBe('true')

    act(() => {
      findByTestId(renderer.root, 'automation-name-input')[0]!.props.onChange({
        target: { value: '每周构建检查' },
      })
      findByTestId(renderer.root, 'automation-cron-input')[0]!.props.onChange({
        target: { value: '30 9 * * 1-5' },
      })
      findByTestId(renderer.root, 'automation-prompt-input')[0]!.props.onChange({
        target: { value: '运行 lint 与测试并汇总' },
      })
    })

    await act(async () => {
      const form = modal.findByType('form')
      await form.props.onSubmit({ preventDefault: () => {} })
    })
    await flushAsync()

    expect(createdPayloads).toHaveLength(1)
    expect(createdPayloads[0]).toMatchObject({
      systemUser: 'alice',
      name: '每周构建检查',
      scheduleKind: 'cron',
      cronExpression: '30 9 * * 1-5',
      prompt: '运行 lint 与测试并汇总',
    })
    expect(findByTestId(renderer.root, 'automation-item-auto-created')).toHaveLength(1)
  })

  // C4: SIDEBAR_VIEWS / ActivityBar / SidebarPanels wiring for 'automations'
  test('C4: wires automations view across SIDEBAR_VIEWS, ActivityBar, and SidebarPanels', async () => {
    expect(SIDEBAR_VIEWS).toContain('automations')

    globalAny.fetch = (async () => jsonResponse({ automations: [] })) as unknown as typeof fetch

    const onSelectView = mock((_view: string) => {})
    let activityRenderer!: TestRenderer.ReactTestRenderer
    act(() => {
      activityRenderer = TestRenderer.create(
        <ActivityBar
          openView="automations"
          onSelectView={onSelectView}
          terminalOpen={false}
          attentionCount={0}
          onOpenSettings={() => {}}
          account={{ connectionStatus: 'connected', userName: 'alice', tailscaleIp: null }}
        />
      )
    })
    mounted.push(activityRenderer)

    const autoBtn = findByTestId(activityRenderer.root, 'activity-automations')[0]!
    expect(autoBtn.props['aria-pressed']).toBe(true)
    act(() => autoBtn.props.onClick())
    expect(onSelectView).toHaveBeenCalledWith('automations')

    let panelsRenderer!: TestRenderer.ReactTestRenderer
    await act(async () => {
      panelsRenderer = TestRenderer.create(
        <SidebarPanels
          view="automations"
          counts={{ attention: 0, running: 0, review: 0, idle: 0 }}
          sessionList={null}
          explorerSession={null}
          systemUser="alice"
          canEmbedPreview={false}
          onSelectSession={() => {}}
        />
      )
    })
    await flushAsync()
    mounted.push(panelsRenderer)

    expect(findByTestId(panelsRenderer.root, 'automations-panel')).toHaveLength(1)
  })

  // C5: Strict UI standard check: NO middot · / • / ・ in rendered UI copy
  test('C5: contains zero middot characters (·, •, ・) across rendered SharedTaskBoard, ChatBackgroundTasksBar, and AutomationsPanel', async () => {
    const forbiddenMiddots = /[·•・]/
    const tasks: SharedTaskItem[] = [
      makeTask({ id: 't-1', title: '任务甲', owner: 'claude', status: 'pending' }),
      makeTask({
        id: 't-2',
        title: '任务乙',
        owner: 'codex',
        status: 'pending',
        blocked: true,
        blockedBy: ['t-1'],
      }),
      makeTask({ id: 't-3', title: '任务丙', status: 'failed' }),
    ]
    const bgTasks: ChatBackgroundTask[] = [
      {
        id: 'sub-1',
        kind: 'subagent',
        name: 'worker',
        description: '分析代码',
        status: 'running',
        startedAt: '2026-12-30T01:00:00.000Z',
        updatedAt: '2026-12-30T01:00:05.000Z',
      },
    ]
    const automations: ScheduledAutomation[] = [
      makeAutomation({ lastRunStatus: 'failed', lastError: '目标不存在' }),
      makeAutomation({
        id: 'auto-2',
        name: '间隔巡检',
        scheduleKind: 'interval',
        intervalSeconds: 300,
        enabled: false,
      }),
    ]
    const runs: ScheduledAutomationRun[] = [
      {
        id: 'run-1',
        automationId: 'auto-1',
        chatId: 'chat-1',
        status: 'succeeded',
        triggeredBy: 'manual',
        startedAt: '2026-12-30T01:00:00.000Z',
        finishedAt: '2026-12-30T01:00:02.000Z',
        error: null,
      },
    ]

    globalAny.fetch = (async (input: RequestInfo | URL) => {
      const url = typeof input === 'string' ? input : input.toString()
      if (url.includes('/shared-tasks')) return jsonResponse({ tasks })
      if (url.includes('/runs')) return jsonResponse({ runs })
      if (url.includes('/api/acp/automations')) return jsonResponse({ automations })
      return jsonResponse({})
    }) as unknown as typeof fetch

    for (const lang of ['zh', 'en'] as const) {
      await i18n.changeLanguage(lang)
      let barRenderer!: TestRenderer.ReactTestRenderer
      act(() => {
        barRenderer = TestRenderer.create(
          <ChatBackgroundTasksBar chatId="chat-1" systemUser="alice" tasks={bgTasks} />
        )
      })
      mounted.push(barRenderer)
      act(() => findByTestId(barRenderer.root, 'bg-tasks-board-toggle')[0]!.props.onClick())
      await flushAsync()

      let autoRenderer!: TestRenderer.ReactTestRenderer
      act(() => {
        autoRenderer = TestRenderer.create(
          <AutomationsPanel systemUser="alice" onOpenChat={() => {}} />
        )
      })
      mounted.push(autoRenderer)
      await flushAsync()

      // Expand first automation and open create modal to include modal copy in check
      const firstRow = findByTestId(autoRenderer.root, 'automation-item-auto-1')[0]!
      const rowTrigger = firstRow.find((n) => n.props.role === 'button')
      act(() => rowTrigger.props.onClick())
      await flushAsync()

      const allText = [
        ...collectTextNodes(barRenderer.root),
        ...collectTextNodes(autoRenderer.root),
      ].join(' ')
      expect(forbiddenMiddots.test(allText)).toBe(false)
    }

    // Also render SharedTaskBoard standalone with empty state & add form open
    let boardRenderer!: TestRenderer.ReactTestRenderer
    act(() => {
      boardRenderer = TestRenderer.create(<SharedTaskBoard chatId="chat-1" systemUser="alice" />)
    })
    mounted.push(boardRenderer)
    await flushAsync()
    act(() => findByTestId(boardRenderer.root, 'shared-task-add-toggle')[0]!.props.onClick())
    expect(forbiddenMiddots.test(collectTextNodes(boardRenderer.root).join(' '))).toBe(false)
  })
})
