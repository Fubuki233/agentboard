/**
 * automationAndTaskApi.ts - Typed HTTP fetchers for cross-Agent shared task
 * boards (/api/chats/:id/shared-tasks) and croner-powered scheduled automations
 * (/api/acp/automations).
 */
import type {
  AutomationScheduleKind,
  AutomationTargetMode,
  ScheduledAutomation,
  ScheduledAutomationRun,
  SharedTaskItem,
  SharedTaskStatus,
} from '@shared/acp'
import { appPath } from './basePath'

function buildQuery(params: Record<string, string | undefined>): string {
  const sp = new URLSearchParams()
  for (const [k, v] of Object.entries(params)) {
    if (v !== undefined && v !== '') sp.set(k, v)
  }
  const str = sp.toString()
  return str ? `?${str}` : ''
}

async function parseJson<T>(res: Response, fallback: string): Promise<T> {
  const text = await res.text()
  let parsed: unknown = null
  try {
    parsed = text ? JSON.parse(text) : null
  } catch {
    parsed = null
  }
  if (!res.ok) {
    const message =
      parsed && typeof parsed === 'object' && 'error' in parsed && typeof (parsed as { error?: unknown }).error === 'string'
        ? (parsed as { error: string }).error
        : fallback
    throw new Error(message)
  }
  return parsed as T
}

export async function fetchSharedTasksApi(
  chatId: string,
  systemUser?: string
): Promise<SharedTaskItem[]> {
  const res = await fetch(
    appPath(`/api/chats/${encodeURIComponent(chatId)}/shared-tasks${buildQuery({ systemUser })}`)
  )
  const data = await parseJson<{ tasks: SharedTaskItem[] }>(res, '无法加载共享任务')
  return data.tasks
}

export async function createSharedTaskApi(
  chatId: string,
  input: {
    systemUser?: string
    title: string
    description?: string
    owner?: string
    blockedBy?: string[]
    subagentTaskId?: string
  }
): Promise<SharedTaskItem> {
  const res = await fetch(
    appPath(`/api/chats/${encodeURIComponent(chatId)}/shared-tasks`),
    {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(input),
    }
  )
  const data = await parseJson<{ task: SharedTaskItem }>(res, '创建共享任务失败')
  return data.task
}

export async function updateSharedTaskApi(
  chatId: string,
  taskId: string,
  patch: {
    systemUser?: string
    title?: string
    description?: string | null
    status?: SharedTaskStatus
    owner?: string | null
    blockedBy?: string[]
    resultSummary?: string | null
  }
): Promise<SharedTaskItem> {
  const res = await fetch(
    appPath(`/api/chats/${encodeURIComponent(chatId)}/shared-tasks/${encodeURIComponent(taskId)}`),
    {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(patch),
    }
  )
  const data = await parseJson<{ task: SharedTaskItem }>(res, '更新共享任务失败')
  return data.task
}

export async function deleteSharedTaskApi(
  chatId: string,
  taskId: string,
  systemUser?: string
): Promise<void> {
  const res = await fetch(
    appPath(
      `/api/chats/${encodeURIComponent(chatId)}/shared-tasks/${encodeURIComponent(taskId)}${buildQuery({ systemUser })}`
    ),
    { method: 'DELETE' }
  )
  await parseJson<{ ok: boolean }>(res, '删除共享任务失败')
}

export async function fetchAutomationsApi(
  systemUser?: string
): Promise<ScheduledAutomation[]> {
  const res = await fetch(
    appPath(`/api/acp/automations${buildQuery({ systemUser })}`)
  )
  const data = await parseJson<{ automations: ScheduledAutomation[] }>(res, '无法加载定时任务')
  return data.automations
}

export async function createAutomationApi(input: {
  systemUser?: string
  slot?: string | null
  name: string
  prompt: string
  enabled?: boolean
  scheduleKind: AutomationScheduleKind
  cronExpression?: string | null
  runAt?: string | null
  intervalSeconds?: number | null
  timezone?: string | null
  targetMode: AutomationTargetMode
  targetChatId?: string | null
  agentId: string
  cwd: string
}): Promise<ScheduledAutomation> {
  const res = await fetch(appPath('/api/acp/automations'), {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(input),
  })
  const data = await parseJson<{ automation: ScheduledAutomation }>(res, '创建定时任务失败')
  return data.automation
}

export async function updateAutomationApi(
  id: string,
  patch: {
    systemUser?: string
    name?: string
    prompt?: string
    enabled?: boolean
    scheduleKind?: AutomationScheduleKind
    cronExpression?: string | null
    runAt?: string | null
    intervalSeconds?: number | null
    timezone?: string | null
    targetMode?: AutomationTargetMode
    targetChatId?: string | null
    agentId?: string
    cwd?: string
  }
): Promise<ScheduledAutomation> {
  const res = await fetch(appPath(`/api/acp/automations/${encodeURIComponent(id)}`), {
    method: 'PATCH',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(patch),
  })
  const data = await parseJson<{ automation: ScheduledAutomation }>(res, '更新定时任务失败')
  return data.automation
}

export async function deleteAutomationApi(id: string, systemUser?: string): Promise<void> {
  const res = await fetch(
    appPath(`/api/acp/automations/${encodeURIComponent(id)}${buildQuery({ systemUser })}`),
    { method: 'DELETE' }
  )
  await parseJson<{ ok: boolean }>(res, '删除定时任务失败')
}

export async function runAutomationNowApi(
  id: string,
  systemUser?: string
): Promise<{ automation: ScheduledAutomation; run: ScheduledAutomationRun }> {
  const res = await fetch(appPath(`/api/acp/automations/${encodeURIComponent(id)}/run`), {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ systemUser }),
  })
  return await parseJson<{ automation: ScheduledAutomation; run: ScheduledAutomationRun }>(
    res,
    '触发定时任务失败'
  )
}

export async function fetchAutomationRunsApi(
  id: string,
  systemUser?: string
): Promise<ScheduledAutomationRun[]> {
  const res = await fetch(
    appPath(`/api/acp/automations/${encodeURIComponent(id)}/runs${buildQuery({ systemUser })}`)
  )
  const data = await parseJson<{ runs: ScheduledAutomationRun[] }>(res, '无法加载执行记录')
  return data.runs
}
