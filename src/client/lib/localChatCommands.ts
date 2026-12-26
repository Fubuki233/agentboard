/**
 * localChatCommands.ts - Slash commands an open chat answers itself instead of
 * sending them to the agent.
 */
import type { AcpSlashCommand } from '@shared/acp'

export const LOCAL_CLI_COMMANDS: AcpSlashCommand[] = [
  { name: 'new', description: '新建同目录全新会话', hint: '[初始消息]' },
  { name: 'resume', description: '恢复历史会话（支持 Agent 本地会话与已归档对话）', hint: '[关键词或会话ID]' },
  { name: 'clear', description: '清空当前 ACP 上下文（下一条消息全新开始）' },
  { name: 'reset', description: '重置当前 ACP 上下文（同 /clear）' },
  { name: 'model', description: '切换模型或查看可用模型', hint: '[模型名]' },
  { name: 'mode', description: '切换执行模式（如 auto / ask / plan）', hint: '[模式名]' },
  { name: 'rename', description: '重命名当前会话', hint: '<新标题>' },
  { name: 'fork', description: '从当前对话创建分支会话' },
  { name: 'tmux', description: '将当前 ACP 会话切换为 tmux 终端' },
  { name: 'files', description: '打开当前工作区文件面板' },
  { name: 'export', description: '导出当前对话为 Markdown' },
  { name: 'status', description: '查看当前会话的 Agent、模型、目录、会话 ID、登录与用量限额' },
  { name: 'cost', description: '查看本会话的花费与 token 用量' },
  { name: 'login', description: '在终端窗口登录 Claude Code', hint: '[登录方式]' },
  { name: 'logout', description: '退出本机 Claude Code 的登录' },
  { name: 'rewind', description: '回退到之前的某条消息' },
  { name: 'progress', description: '查看长任务进度', hint: '[all]' },
  { name: 'end', description: '结束当前会话并移入历史记录' },
  { name: 'exit', description: '结束当前会话（同 /end）' },
  { name: 'help', description: '查看可用 CLI 与 Agent 斜杠命令' },
]

export function isLocalChatCommand(text: string): boolean {
  const name = text.trim().match(/^\/([a-zA-Z0-9_-]+)(?:\s|$)/)?.[1]?.toLowerCase()
  return LOCAL_CLI_COMMANDS.some((command) => command.name === name)
}
