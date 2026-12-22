/**
 * newChatFlow.ts - Turns the new-session page's first message into a chat: create it,
 * apply the options picked on the page, upload the files, then send. Nothing exists on
 * the server until then, so an abandoned page leaves no empty chat behind.
 */
import type { AcpChatSummary, AcpConfigOption, ChatAttachment } from '@shared/acp'
import type { DirectoryListing } from '@shared/types'
import type { useChatStore } from '../stores/chatStore'

/** Options picked before the chat exists; anything not listed keeps the agent's own value. */
export interface OptionDraft {
  options: Record<string, string | boolean>
  modeId?: string
}

export interface StartChatInput {
  systemUser?: string
  slot?: string
  agentId: string
  cwd: string
  text: string
  attachments: ChatAttachment[]
  /** Files not uploaded yet, by the path of the attachment standing in for them. */
  files: ReadonlyMap<string, File>
  draft?: OptionDraft
  /** The chat a failed first message left behind. */
  reuseChat?: AcpChatSummary
}

type ChatActions = ReturnType<typeof useChatStore.getState>

export interface StartChatDeps extends Pick<ChatActions, 'createChat' | 'updateChat' | 'deleteChat' | 'sendMessage'> {
  uploadFiles: (chat: AcpChatSummary, files: File[]) => Promise<ChatAttachment[]>
}

/** The chat is ready but its first message did not go through; a retry should reuse the chat. */
export class FirstMessageError extends Error {
  readonly chat: AcpChatSummary

  constructor(message: string, chat: AcpChatSummary) {
    super(message)
    this.name = 'FirstMessageError'
    this.chat = chat
  }
}

export function greetingForHour(hour: number): string {
  if (hour >= 5 && hour < 12) return '早上好'
  if (hour >= 12 && hour < 18) return '下午好'
  return '晚上好'
}

/** A chat stores its folder as is, and the file API needs a real path, so `~` is resolved first. */
export async function resolveChatFolder(cwd: string, systemUser?: string): Promise<string> {
  if (cwd !== '~' && !cwd.startsWith('~/')) return cwd
  const params = new URLSearchParams({ path: cwd })
  if (systemUser) params.set('systemUser', systemUser)
  const response = await fetch(`/api/directories?${params}`)
  if (!response.ok) throw new Error(`无法打开文件夹 ${cwd}`)
  return ((await response.json()) as DirectoryListing).path
}

function accepts(option: AcpConfigOption, value: string | boolean): boolean {
  if (option.type === 'boolean') return typeof value === 'boolean'
  return option.options.some((item) =>
    'options' in item && Array.isArray(item.options)
      ? item.options.some((choice) => choice.value === value)
      : 'value' in item && item.value === value
  )
}

export function applyOptionDraft(configOptions: AcpConfigOption[], draft?: OptionDraft): AcpConfigOption[] {
  if (!draft) return configOptions
  return configOptions.map((option) => {
    const value = draft.options[option.id]
    if (value === undefined || !accepts(option, value)) return option
    return { ...option, currentValue: value } as AcpConfigOption
  })
}

async function applyDraft(chat: AcpChatSummary, input: StartChatInput, deps: StartChatDeps): Promise<AcpChatSummary> {
  const { draft, systemUser } = input
  if (!draft) return chat
  let current = chat
  const isModel = (id: string) => chat.configOptions.find((option) => option.id === id)?.category === 'model'
  // The model goes first: it decides which other values are on offer.
  const ids = Object.keys(draft.options).sort((a, b) => Number(isModel(b)) - Number(isModel(a)))
  for (const id of ids) {
    const value = draft.options[id]
    const option = current.configOptions.find((item) => item.id === id)
    if (!option || option.currentValue === value || !accepts(option, value)) continue
    current = await deps.updateChat(chat.id, { systemUser, configOption: { id, value } })
  }
  const { modeId } = draft
  if (modeId && current.modes && current.modes.current !== modeId && current.modes.available.some((mode) => mode.id === modeId)) {
    current = await deps.updateChat(chat.id, { systemUser, modeId })
  }
  return current
}

async function uploadPending(chat: AcpChatSummary, input: StartChatInput, deps: StartChatDeps): Promise<ChatAttachment[]> {
  const pending = input.attachments.filter((item) => input.files.has(item.path))
  if (pending.length === 0) return input.attachments
  const uploaded = await deps.uploadFiles(chat, pending.map((item) => input.files.get(item.path)!))
  if (uploaded.length !== pending.length) throw new Error('文件上传失败，请重试')
  const byPath = new Map(pending.map((item, index) => [item.path, uploaded[index]]))
  return input.attachments.map((item) => byPath.get(item.path) ?? item)
}

export async function startNewChat(input: StartChatInput, deps: StartChatDeps): Promise<AcpChatSummary> {
  const { systemUser, slot, agentId, cwd, text } = input
  const created = input.reuseChat ?? (await deps.createChat({ systemUser, slot, agentId, cwd }))
  let attachments: ChatAttachment[]
  let chat: AcpChatSummary
  try {
    chat = await applyDraft(created, input, deps)
    attachments = await uploadPending(chat, input, deps)
  } catch (error) {
    // The original error matters more than a failed cleanup.
    await deps.deleteChat(created.id, systemUser).catch(() => {})
    throw error
  }
  try {
    await deps.sendMessage(chat.id, { systemUser, text, attachments })
  } catch (error) {
    throw new FirstMessageError(error instanceof Error ? error.message : String(error), chat)
  }
  return chat
}
