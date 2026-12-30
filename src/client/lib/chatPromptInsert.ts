/**
 * chatPromptInsert.ts - Helpers for sending file/selection references from file
 * tabs and Monaco editors into the active chat composer, and for revealing files
 * in the sidebar explorer.
 */

export type EditorChatAction = 'add' | 'explain' | 'review' | 'copy_location'

export const INSERT_CHAT_PROMPT_EVENT = 'agentboard:insert-chat-prompt'
export const REVEAL_IN_EXPLORER_EVENT = 'agentboard:reveal-in-explorer'

export interface ChatPromptInsertPayload {
  text: string
  autoSend?: boolean
}

export interface EditorSnippetInput {
  path: string
  relativePath?: string
  selectionText?: string
  startLine?: number
  endLine?: number
  action: EditorChatAction
}

/** Computes a workspace-relative path when `filePath` is inside `rootPath`. */
export function toRelativeWorkspacePath(filePath: string, rootPath?: string | null): string {
  const normFile = filePath.replace(/\\/g, '/')
  if (!rootPath) return normFile
  const normRoot = rootPath.replace(/\\/g, '/').replace(/\/+$/, '')
  if (!normRoot) return normFile
  if (normFile === normRoot) return normFile.split('/').pop() || normFile
  if (normFile.startsWith(`${normRoot}/`)) {
    return normFile.slice(normRoot.length + 1)
  }
  return normFile
}

function formatLineSuffix(startLine?: number, endLine?: number): string {
  if (!startLine || startLine < 1) return ''
  if (endLine && endLine > startLine) return `:L${startLine}-L${endLine}`
  return `:L${startLine}`
}

function formatPlainLineSuffix(startLine?: number, endLine?: number): string {
  if (!startLine || startLine < 1) return ''
  if (endLine && endLine > startLine) return `:${startLine}-${endLine}`
  return `:${startLine}`
}

/**
 * Formats a file path and optional editor selection into a chat prompt snippet
 * or a plain `path:line` location string.
 */
export function formatEditorChatSnippet(input: EditorSnippetInput): string {
  const displayPath = input.relativePath?.trim() || input.path.trim()
  if (input.action === 'copy_location') {
    return `${displayPath}${formatPlainLineSuffix(input.startLine, input.endLine)}`
  }

  const ref = `@${displayPath}${formatLineSuffix(input.startLine, input.endLine)}`
  const trimmedSelection = input.selectionText?.trim() ?? ''
  const codeBlock = trimmedSelection ? `\n\`\`\`\n${trimmedSelection}\n\`\`\`` : ''

  switch (input.action) {
    case 'explain':
      return `请解释 ${ref} 中的代码：${codeBlock}`
    case 'review':
      return `请审查 ${ref} 中的代码，指出潜在问题与改进建议：${codeBlock}`
    case 'add':
    default:
      return codeBlock ? `${ref}${codeBlock}` : `${ref} `
  }
}

export function dispatchChatPromptInsert(payload: ChatPromptInsertPayload): void {
  if (typeof window === 'undefined') return
  window.dispatchEvent(new CustomEvent<ChatPromptInsertPayload>(INSERT_CHAT_PROMPT_EVENT, { detail: payload }))
}

let pendingRevealPath: string | null = null

export function dispatchRevealInExplorer(filePath: string): void {
  pendingRevealPath = filePath
  if (typeof window === 'undefined') return
  window.dispatchEvent(new CustomEvent<{ path: string }>(REVEAL_IN_EXPLORER_EVENT, { detail: { path: filePath } }))
}

export function consumePendingRevealInExplorer(): string | null {
  const path = pendingRevealPath
  pendingRevealPath = null
  return path
}
