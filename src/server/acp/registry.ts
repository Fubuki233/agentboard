/**
 * Configurable registry of ACP-compatible agents (agy, claude, codex, dsh, plus any
 * custom agents via AGENTBOARD_ACP_AGENTS_JSON).
 */
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { config } from '../config'
import { shellQuote } from '../shellQuote'
import { buildSystemUserSshTarget } from '../systemUsers'

export interface AcpAgentSpec {
  id: string
  name: string
  command: string[]
  idleMinutes: number
}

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
): { cmd: string[]; cwd?: string; isLocal: boolean } {
  if (systemUser === config.localSystemUser) {
    return {
      cmd: spec.command,
      cwd: fs.existsSync(cwd) ? cwd : undefined,
      isLocal: true,
    }
  }

  const target = buildSystemUserSshTarget(systemUser, config.systemUserSshHost)
  const sshOpts = config.systemUserSshOpts ? splitCommandArgs(config.systemUserSshOpts) : []
  const remoteCmd = [
    `cd ${shellQuote(cwd)} 2>/dev/null || true;`,
    'exec',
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
