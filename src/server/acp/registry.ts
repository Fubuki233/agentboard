/**
 * Configurable registry of ACP-compatible agents (agy, claude, codex, dsh, plus any
 * custom agents via AGENTBOARD_ACP_AGENTS_JSON).
 */
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import type { AcpModesState } from '../../shared/acp'
import { config } from '../config'
import { shellQuote } from '../shellQuote'
import { buildSystemUserSshTarget } from '../systemUsers'

export interface AcpAgentSpec {
  id: string
  name: string
  command: string[]
  idleMinutes: number
  /** Extra environment variables passed to the agent subprocess. */
  env?: Record<string, string>
}

export const DSH_PERMISSION_MODE_IDS = [
  'workspace-write',
  'danger-full-access',
  'read-only',
] as const

export type DshPermissionModeId = (typeof DSH_PERMISSION_MODE_IDS)[number]

export function isDshPermissionMode(value: string | null | undefined): value is DshPermissionModeId {
  return Boolean(value && (DSH_PERMISSION_MODE_IDS as readonly string[]).includes(value))
}

export function defaultDshPermissionMode(): DshPermissionModeId {
  const envVal = process.env.DSH_PERMISSION_MODE?.trim()
  return isDshPermissionMode(envVal) ? envVal : 'workspace-write'
}

export function buildDshModesState(current?: string | null): AcpModesState {
  const resolved = isDshPermissionMode(current) ? current : defaultDshPermissionMode()
  return {
    current: resolved,
    available: [
      {
        id: 'workspace-write',
        name: '工作区可写',
        description: '允许工作区内读写，越界或高风险操作需要审批',
      },
      {
        id: 'danger-full-access',
        name: '完全访问',
        description: '完整文件与命令访问且免审批自动执行',
      },
      {
        id: 'read-only',
        name: '只读模式',
        description: '仅限只读检查，写入和命令执行需要审批',
      },
    ],
  }
}

export const DSH_PERMISSION_MODES: AcpModesState = buildDshModesState()

// 0 disables idle reaping by default so long-running background shells,
// monitors, and subagents are never killed while waiting between turns.
const DEFAULT_IDLE_MINUTES = 0

function splitCommandArgs(raw: string): string[] {
  const args: string[] = []
  let current = ''
  let quote: '"' | "'" | null = null

  for (let i = 0; i < raw.length; i += 1) {
    const ch = raw[i]
    if (quote) {
      if (ch === quote) {
        quote = null
      } else if (ch === '\\' && quote === '"' && i + 1 < raw.length) {
        current += raw[++i]
      } else {
        current += ch
      }
      continue
    }
    if (ch === '"' || ch === "'") {
      quote = ch
      continue
    }
    if (/\s/.test(ch)) {
      if (current.length > 0) {
        args.push(current)
        current = ''
      }
      continue
    }
    current += ch
  }
  if (current.length > 0) args.push(current)
  return args
}

function resolveExecutable(binName: string, extraCandidates: string[] = []): string {
  const repoBin = path.resolve(process.cwd(), 'node_modules', '.bin', binName)
  const candidates = [repoBin, ...extraCandidates]
  for (const candidate of candidates) {
    if (candidate && fs.existsSync(candidate)) {
      return candidate
    }
  }
  const found = Bun.which(binName)
  if (found) return found
  return binName
}

function getIdleMinutes(): number {
  const raw = process.env.AGENTBOARD_ACP_IDLE_MINUTES ?? process.env.AGENT_IDLE_MINUTES
  if (raw !== undefined && raw.trim() !== '') {
    const parsed = Number(raw)
    if (Number.isFinite(parsed) && parsed >= 0) return parsed
  }
  return DEFAULT_IDLE_MINUTES
}

export function getRegisteredAcpAgents(): AcpAgentSpec[] {
  const idleMinutes = getIdleMinutes()
  const home = os.homedir()

  const agyCmdRaw = process.env.AGENTBOARD_ACP_AGY_COMMAND?.trim()
  const claudeCmdRaw = process.env.AGENTBOARD_ACP_CLAUDE_COMMAND?.trim()
  const codexCmdRaw = process.env.AGENTBOARD_ACP_CODEX_COMMAND?.trim()
  const dshCmdRaw = process.env.AGENTBOARD_ACP_DSH_COMMAND?.trim()

  const agyBin = resolveExecutable('agy', [
    path.join(home, '.local', 'bin', 'agy'),
    '/usr/local/bin/agy',
  ])
  const claudeAcpBin = resolveExecutable('claude-agent-acp', [
    '/usr/local/bin/claude-agent-acp',
  ])
  const codexAcpBin = resolveExecutable('codex-acp', [
    '/usr/local/bin/codex-acp',
  ])
  const dshBin = resolveExecutable('dsh', [
    path.join(home, '.local', 'bin', 'dsh'),
    '/usr/local/bin/dsh',
  ])

  const specs: AcpAgentSpec[] = [
    {
      id: 'agy',
      name: 'Antigravity',
      command: agyCmdRaw ? splitCommandArgs(agyCmdRaw) : [agyBin, 'acp', '--process-per-session'],
      idleMinutes,
    },
    {
      id: 'claude',
      name: 'Claude Code',
      command: claudeCmdRaw ? splitCommandArgs(claudeCmdRaw) : [claudeAcpBin],
      idleMinutes,
    },
    {
      id: 'codex',
      name: 'Codex',
      command: codexCmdRaw ? splitCommandArgs(codexCmdRaw) : [codexAcpBin],
      idleMinutes,
    },
    {
      id: 'dsh',
      name: 'DeepSeek Harness',
      command: dshCmdRaw ? splitCommandArgs(dshCmdRaw) : [dshBin, '--profile', 'acp'],
      idleMinutes,
    },
  ]

  const extraJson = process.env.AGENTBOARD_ACP_AGENTS_JSON?.trim()
  if (extraJson) {
    try {
      const parsed = JSON.parse(extraJson) as unknown
      if (Array.isArray(parsed)) {
        for (const item of parsed) {
          if (!item || typeof item !== 'object') continue
          const rec = item as Record<string, unknown>
          const id = typeof rec.id === 'string' ? rec.id.trim() : ''
          const name = typeof rec.name === 'string' ? rec.name.trim() : id
          const command = Array.isArray(rec.command)
            ? rec.command.map(String).filter(Boolean)
            : typeof rec.command === 'string'
              ? splitCommandArgs(rec.command)
              : []
          if (!id || command.length === 0) continue
          const idx = specs.findIndex((s) => s.id === id)
          const spec: AcpAgentSpec = { id, name, command, idleMinutes }
          if (idx >= 0) specs[idx] = spec
          else specs.push(spec)
        }
      }
    } catch {
      // Ignore invalid custom JSON env.
    }
  }

  return specs
}

export function isAgentCommandAvailable(command: string[]): boolean {
  const bin = command[0]
  if (!bin) return false
  if (path.isAbsolute(bin) || bin.includes('/')) {
    return fs.existsSync(bin)
  }
  return Boolean(Bun.which(bin))
}

export function buildAcpSpawnArgs(
  spec: AcpAgentSpec,
  systemUser: string,
  cwd: string
): { cmd: string[]; cwd?: string; env?: Record<string, string>; isLocal: boolean } {
  const extraEnv = spec.env && Object.keys(spec.env).length > 0 ? spec.env : undefined
  if (systemUser === config.localSystemUser) {
    return {
      cmd: spec.command,
      cwd: fs.existsSync(cwd) ? cwd : undefined,
      env: extraEnv ? { ...(process.env as Record<string, string>), ...extraEnv } : undefined,
      isLocal: true,
    }
  }

  const target = buildSystemUserSshTarget(systemUser, config.systemUserSshHost)
  const sshOpts = config.systemUserSshOpts ? splitCommandArgs(config.systemUserSshOpts) : []
  const envPrefix = extraEnv
    ? [
        'env',
        ...Object.entries(extraEnv).map(([k, v]) => `${k}=${shellQuote(v)}`),
      ]
    : []
  const remoteCmd = [
    `cd ${shellQuote(cwd)} 2>/dev/null || true;`,
    'exec',
    ...envPrefix,
    ...spec.command.map(shellQuote),
  ].join(' ')

  return {
    cmd: [
      'ssh',
      '-T',
      '-o',
      'BatchMode=yes',
      '-p',
      String(config.systemUserSshPort),
      ...sshOpts,
      target,
      remoteCmd,
    ],
    isLocal: false,
  }
}
