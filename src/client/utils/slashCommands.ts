/**
 * slashCommands.ts — Agent-aware slash command suggestions for the composer.
 */

import type { AgentType } from '@shared/types'

export interface SlashCommandSuggestion {
  command: string
  description: string
  argumentHint?: string
}

interface SlashCommandDefinition {
  command: string
  en: string
  zh: string
  argumentHint?: string
}

const CODEX_COMMANDS: SlashCommandDefinition[] = [
  { command: '/model', en: 'Choose the model and reasoning effort', zh: '选择模型和推理强度' },
  { command: '/permissions', en: 'Change approval and sandbox permissions', zh: '更改审批与沙箱权限' },
  { command: '/review', en: 'Review the current changes', zh: '审查当前代码变更' },
  { command: '/diff', en: 'Show the current Git diff', zh: '显示当前 Git 差异' },
  { command: '/status', en: 'Show session and context status', zh: '显示会话与上下文状态' },
  { command: '/compact', en: 'Compact the conversation context', zh: '压缩对话上下文' },
  { command: '/new', en: 'Start a new conversation', zh: '开始新对话' },
  { command: '/resume', en: 'Resume a saved conversation', zh: '恢复已保存的对话' },
  { command: '/fork', en: 'Fork the current conversation', zh: '从当前对话创建分支' },
  { command: '/init', en: 'Create project instructions', zh: '创建项目说明文件' },
  { command: '/mention', en: 'Attach a file to the prompt', zh: '在消息中附加文件', argumentHint: '<file>' },
  { command: '/mcp', en: 'Show configured MCP servers', zh: '查看已配置的 MCP 服务' },
  { command: '/apps', en: 'Browse connected apps', zh: '浏览已连接的应用' },
  { command: '/skills', en: 'Browse available skills', zh: '浏览可用技能' },
  { command: '/experimental', en: 'Configure experimental features', zh: '配置实验功能' },
  { command: '/rename', en: 'Rename this conversation', zh: '重命名当前对话', argumentHint: '<name>' },
  { command: '/feedback', en: 'Send product feedback', zh: '发送产品反馈' },
  { command: '/logout', en: 'Sign out of Codex', zh: '退出 Codex 登录' },
  { command: '/quit', en: 'Exit Codex', zh: '退出 Codex' },
]

const CLAUDE_COMMANDS: SlashCommandDefinition[] = [
  { command: '/model', en: 'Choose the active model', zh: '选择当前模型' },
  { command: '/permissions', en: 'View or change tool permissions', zh: '查看或修改工具权限' },
  { command: '/agents', en: 'Manage subagents', zh: '管理子 Agent' },
  { command: '/skills', en: 'Browse available skills', zh: '浏览可用技能' },
  { command: '/mcp', en: 'Manage MCP servers', zh: '管理 MCP 服务' },
  { command: '/memory', en: 'Edit project memory', zh: '编辑项目记忆' },
  { command: '/compact', en: 'Compact conversation context', zh: '压缩对话上下文' },
  { command: '/clear', en: 'Clear conversation history', zh: '清除对话历史' },
  { command: '/context', en: 'Inspect context usage', zh: '查看上下文用量' },
  { command: '/cost', en: 'Show token and cost usage', zh: '查看 Token 与费用' },
  { command: '/doctor', en: 'Check the Claude Code installation', zh: '检查 Claude Code 安装状态' },
  { command: '/init', en: 'Create a CLAUDE.md guide', zh: '创建 CLAUDE.md 指南' },
  { command: '/config', en: 'Open configuration', zh: '打开配置' },
  { command: '/hooks', en: 'Manage hooks', zh: '管理 Hooks' },
  { command: '/review', en: 'Review code changes', zh: '审查代码变更' },
  { command: '/pr-comments', en: 'Load pull request comments', zh: '载入拉取请求评论' },
  { command: '/rename', en: 'Rename this conversation', zh: '重命名当前对话', argumentHint: '<name>' },
  { command: '/resume', en: 'Resume a saved conversation', zh: '恢复已保存的对话' },
  { command: '/rewind', en: 'Rewind conversation or code', zh: '回退对话或代码' },
  { command: '/status', en: 'Show account and session status', zh: '显示账户与会话状态' },
  { command: '/terminal-setup', en: 'Configure terminal key bindings', zh: '配置终端快捷键' },
  { command: '/vim', en: 'Toggle Vim input mode', zh: '切换 Vim 输入模式' },
  { command: '/export', en: 'Export the conversation', zh: '导出当前对话' },
  { command: '/help', en: 'Show available commands', zh: '显示可用命令' },
  { command: '/logout', en: 'Sign out of Claude', zh: '退出 Claude 登录' },
  { command: '/exit', en: 'Exit Claude Code', zh: '退出 Claude Code' },
]

const PI_COMMANDS: SlashCommandDefinition[] = [
  { command: '/model', en: 'Choose the active model', zh: '选择当前模型' },
  { command: '/settings', en: 'Open settings', zh: '打开设置' },
  { command: '/session', en: 'Show session information', zh: '显示会话信息' },
  { command: '/new', en: 'Start a new conversation', zh: '开始新对话' },
  { command: '/compact', en: 'Compact conversation context', zh: '压缩对话上下文' },
  { command: '/export', en: 'Export the conversation', zh: '导出当前对话' },
  { command: '/help', en: 'Show available commands', zh: '显示可用命令' },
  { command: '/quit', en: 'Exit Pi', zh: '退出 Pi' },
]

const AGY_COMMANDS: SlashCommandDefinition[] = [
  { command: '/model', en: 'Choose the active model', zh: '选择当前模型' },
  { command: '/usage', en: 'Show subscription quota and usage', zh: '查看订阅额度与用量' },
  { command: '/credits', en: 'Show AI credits balance', zh: '查看 AI 积分余额' },
  { command: '/agents', en: 'Manage subagents', zh: '管理子 Agent' },
  { command: '/skills', en: 'Browse available skills', zh: '浏览可用技能' },
  { command: '/mcp', en: 'Manage MCP servers', zh: '管理 MCP 服务' },
  { command: '/compact', en: 'Compact conversation context', zh: '压缩对话上下文' },
  { command: '/clear', en: 'Clear conversation history', zh: '清除对话历史' },
  { command: '/help', en: 'Show available commands', zh: '显示可用命令' },
  { command: '/exit', en: 'Exit Antigravity CLI', zh: '退出 Antigravity CLI' },
]

const GENERIC_COMMANDS: SlashCommandDefinition[] = [
  { command: '/model', en: 'Choose the active model', zh: '选择当前模型' },
  { command: '/status', en: 'Show session status', zh: '显示会话状态' },
  { command: '/compact', en: 'Compact conversation context', zh: '压缩对话上下文' },
  { command: '/clear', en: 'Clear conversation history', zh: '清除对话历史' },
  { command: '/help', en: 'Show available commands', zh: '显示可用命令' },
  { command: '/exit', en: 'Exit the agent', zh: '退出 Agent' },
]

function definitionsForAgent(agentType: AgentType | undefined): SlashCommandDefinition[] {
  switch (agentType) {
    case 'codex':
      return CODEX_COMMANDS
    case 'claude':
    case 'claude-rp':
      return CLAUDE_COMMANDS
    case 'pi':
      return PI_COMMANDS
    case 'agy':
      return AGY_COMMANDS
    default:
      return GENERIC_COMMANDS
  }
}

export function getSlashCommandSuggestions(
  value: string,
  agentType: AgentType | undefined,
  language: string
): SlashCommandSuggestion[] {
  const query = value.trimStart()
  if (!query.startsWith('/') || /\s/.test(query)) return []

  const isChinese = language.toLowerCase().startsWith('zh')
  return definitionsForAgent(agentType)
    .filter((definition) => definition.command.startsWith(query.toLowerCase()))
    .map((definition) => ({
      command: definition.command,
      description: isChinese ? definition.zh : definition.en,
      argumentHint: definition.argumentHint,
    }))
}
