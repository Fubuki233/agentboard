#!/usr/bin/env bun
/**
 * rollout-acp.ts - Zero-interruption versioned ACP daemon rollout (Option A).
 *
 * Freezes `src/server/acp/daemon.ts` into an immutable bundle under
 * `~/.agentboard/acp-releases/<genId>/daemon.js`, starts a new daemon generation
 * on its own Unix socket, switches `acp-generations.json` primary to the new
 * generation, and sends `POST /internal/drain` to prior generation(s) so active
 * chats finish on their frozen old version while new/idle chats use the new one.
 *
 * Usage:
 *   bun scripts/rollout-acp.ts [--dry-run] [--status] [--grace-ms 15000]
 */
import crypto from 'node:crypto'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { execFileSync, spawnSync } from 'node:child_process'
import {
  defaultGenerationsPath,
  isGenerationReachable,
  pruneDeadGenerations,
  readGenerationManifest,
  registerGeneration,
  updateGeneration,
  type AcpGenerationEntry,
} from '../src/server/acp/generations'

export interface RolloutPaths {
  stateDir: string
  legacySocketPath: string
  generationsPath: string
  releasesDir: string
  envFile: string
  repoRoot: string
}

export function resolveRolloutPaths(options?: {
  repoRoot?: string
  legacySocketPath?: string
  generationsPath?: string
  releasesDir?: string
  envFile?: string
}): RolloutPaths {
  const home = os.homedir()
  const legacySocketPath =
    options?.legacySocketPath ||
    process.env.AGENTBOARD_ACP_SOCKET?.trim() ||
    path.join(home, '.agentboard', 'acp.sock')
  const stateDir = path.dirname(legacySocketPath)
  const generationsPath =
    options?.generationsPath ||
    (options?.legacySocketPath
      ? defaultGenerationsPath(legacySocketPath)
      : process.env.AGENTBOARD_ACP_GENERATIONS_FILE?.trim() ||
        defaultGenerationsPath(legacySocketPath))
  const releasesDir =
    options?.releasesDir || path.join(stateDir, 'acp-releases')
  const envFile =
    options?.envFile || path.join(home, '.config', 'agentboard', 'agentboard.env')
  const repoRoot = options?.repoRoot || path.resolve(import.meta.dir, '..')
  return { stateDir, legacySocketPath, generationsPath, releasesDir, envFile, repoRoot }
}

export function createGenerationId(now = new Date()): string {
  const pad = (n: number) => String(n).padStart(2, '0')
  const stamp = [
    now.getFullYear(),
    pad(now.getMonth() + 1),
    pad(now.getDate()),
    '-',
    pad(now.getHours()),
    pad(now.getMinutes()),
    pad(now.getSeconds()),
  ].join('')
  const rand = crypto.randomBytes(3).toString('hex')
  return `${stamp}-${rand}`
}

export function detectRepoVersion(repoRoot: string): string {
  try {
    const sha = execFileSync('git', ['-C', repoRoot, 'rev-parse', '--short', 'HEAD'], {
      encoding: 'utf8',
    }).trim()
    const dirty = execFileSync('git', ['-C', repoRoot, 'status', '--porcelain'], {
      encoding: 'utf8',
    }).trim()
    return dirty ? `${sha}-dirty` : sha
  } catch {
    return 'unknown'
  }
}

export function buildFrozenDaemonBundle(options: {
  repoRoot: string
  releasesDir: string
  generationId: string
}): string {
  const releaseDir = path.join(options.releasesDir, options.generationId)
  fs.mkdirSync(releaseDir, { recursive: true })
  const bundlePath = path.join(releaseDir, 'daemon.js')
  const entry = path.join(options.repoRoot, 'src', 'server', 'acp', 'daemon.ts')
  const bunBin = process.execPath || Bun.which('bun') || 'bun'
  const res = spawnSync(
    bunBin,
    ['build', entry, '--target=bun', '--packages=external', '--outfile', bundlePath],
    {
      cwd: options.repoRoot,
      encoding: 'utf8',
    }
  )
  if (res.status !== 0) {
    throw new Error(`bun build failed: ${res.stderr || res.stdout || `exit ${res.status}`}`)
  }
  const repoNodeModules = path.join(options.repoRoot, 'node_modules')
  const releaseNodeModules = path.join(releaseDir, 'node_modules')
  if (fs.existsSync(repoNodeModules) && !fs.existsSync(releaseNodeModules)) {
    fs.symlinkSync(repoNodeModules, releaseNodeModules)
  }
  return bundlePath
}

export function pruneUnusedReleases(
  releasesDir: string,
  activeEntries: AcpGenerationEntry[],
  keepIds: string[] = []
): string[] {
  if (!fs.existsSync(releasesDir)) return []
  const keepSet = new Set<string>(keepIds)
  for (const entry of activeEntries) {
    keepSet.add(entry.id)
    if (entry.bundlePath) {
      keepSet.add(path.basename(path.dirname(entry.bundlePath)))
    }
  }
  const removed: string[] = []
  for (const name of fs.readdirSync(releasesDir)) {
    if (keepSet.has(name)) continue
    const target = path.join(releasesDir, name)
    try {
      fs.rmSync(target, { recursive: true, force: true })
      removed.push(name)
    } catch {
      // Ignore concurrent cleanup failure.
    }
  }
  return removed
}

async function fetchSocketJson<T>(
  socketPath: string,
  endpoint: string,
  init: RequestInit = {},
  timeoutMs = 5_000
): Promise<{ ok: boolean; status: number; data: T | null }> {
  const controller = new AbortController()
  const timer = setTimeout(() => controller.abort(), timeoutMs)
  try {
    const res = await fetch(`http://localhost${endpoint}`, {
      ...init,
      signal: controller.signal,
      unix: socketPath,
    } as RequestInit & { unix: string })
    let data: T | null = null
    try {
      data = (await res.json()) as T
    } catch {
      data = null
    }
    return { ok: res.ok, status: res.status, data }
  } catch {
    return { ok: false, status: 0, data: null }
  } finally {
    clearTimeout(timer)
  }
}

async function waitForHealth(socketPath: string, timeoutMs = 15_000): Promise<{
  ok: boolean
  pid?: number
  generationId?: string
}> {
  const deadline = Date.now() + timeoutMs
  while (Date.now() < deadline) {
    if (fs.existsSync(socketPath)) {
      const res = await fetchSocketJson<{ ok?: boolean; pid?: number; generationId?: string }>(
        socketPath,
        '/health',
        {},
        2_000
      )
      if (res.ok && res.data?.ok) {
        return { ok: true, pid: res.data.pid, generationId: res.data.generationId }
      }
    }
    await new Promise((r) => setTimeout(r, 200))
  }
  return { ok: false }
}

async function printStatus(paths: RolloutPaths): Promise<void> {
  const manifest = readGenerationManifest(paths.generationsPath)
  console.log(`Manifest: ${paths.generationsPath}`)
  if (!manifest || manifest.generations.length === 0) {
    const legacyUp = fs.existsSync(paths.legacySocketPath)
    console.log(`No versioned generations registered. Legacy socket (${paths.legacySocketPath}): ${legacyUp ? 'present' : 'absent'}`)
    return
  }
  console.log(`Primary: ${manifest.primaryId ?? '(none)'}`)
  for (const gen of manifest.generations) {
    const reachable = isGenerationReachable(gen)
    const health = reachable
      ? await fetchSocketJson<{ activeTurns?: number; backgroundTasks?: number; ownedChatIds?: string[] }>(
          gen.socketPath,
          '/health',
          {},
          2_000
        )
      : null
    console.log(
      `- ${gen.id} [${gen.status}${gen.id === manifest.primaryId ? ', primary' : ''}] version=${gen.version ?? '?'} pid=${gen.pid ?? '?'} reachable=${reachable} turns=${health?.data?.activeTurns ?? '?'} ownedChats=${(health?.data?.ownedChatIds ?? gen.ownedChatIds).length} sock=${gen.socketPath}`
    )
  }
}

async function main(): Promise<void> {
  const args = process.argv.slice(2)
  let dryRun = false
  let showStatus = false
  let graceMs = 15_000

  for (let i = 0; i < args.length; i += 1) {
    const arg = args[i]
    if (arg === '--dry-run') dryRun = true
    else if (arg === '--status') showStatus = true
    else if (arg === '--grace-ms' && args[i + 1]) {
      const parsed = Number(args[++i])
      if (Number.isFinite(parsed) && parsed >= 0) graceMs = parsed
    } else if (arg === '--help' || arg === '-h') {
      console.log('Usage: bun scripts/rollout-acp.ts [--status] [--dry-run] [--grace-ms <ms>]')
      return
    }
  }

  const paths = resolveRolloutPaths()
  if (showStatus) {
    await printStatus(paths)
    return
  }

  const generationId = createGenerationId()
  const version = detectRepoVersion(paths.repoRoot)
  const newSocketPath = path.join(paths.stateDir, `acp-gen-${generationId}.sock`)
  const unitName = `agentboard-acp-gen-${generationId}`
  const bunBin = process.execPath || Bun.which('bun') || '/home/zyh/.local/bin/bun'

  const existingManifest = readGenerationManifest(paths.generationsPath)
  const priorGenerations = (existingManifest?.generations ?? []).filter((g) => isGenerationReachable(g))
  const legacyAlive =
    fs.existsSync(paths.legacySocketPath) &&
    !priorGenerations.some((g) => g.socketPath === paths.legacySocketPath)

  if (dryRun) {
    console.log('[rollout-acp] Dry run:')
    console.log(`  generationId: ${generationId}`)
    console.log(`  version: ${version}`)
    console.log(`  unit: ${unitName}.service`)
    console.log(`  socket: ${newSocketPath}`)
    console.log(`  priorGenerations: ${priorGenerations.map((g) => g.id).join(', ') || '(none)'}`)
    console.log(`  legacySocketAlive: ${legacyAlive}`)
    return
  }

  console.log(`[rollout-acp] Building frozen bundle for ${generationId} (${version})...`)
  const bundlePath = buildFrozenDaemonBundle({
    repoRoot: paths.repoRoot,
    releasesDir: paths.releasesDir,
    generationId,
  })
  console.log(`[rollout-acp] Bundle written to ${bundlePath}`)

  const systemdArgs = [
    '--user',
    `--unit=${unitName}`,
    '--collect',
    '--property=KillMode=process',
    '--property=Restart=on-failure',
    '--property=RestartSec=3',
    '--property=UMask=0077',
    `--working-directory=${paths.repoRoot}`,
    `--setenv=HOME=${os.homedir()}`,
    '--setenv=NODE_ENV=production',
    `--setenv=PATH=${os.homedir()}/.local/bin:/usr/local/bin:/usr/bin:/bin`,
    `--setenv=AGENTBOARD_ACP_GENERATION_SOCKET=${newSocketPath}`,
    `--setenv=AGENTBOARD_ACP_SOCKET=${newSocketPath}`,
    `--setenv=AGENTBOARD_ACP_GENERATION_ID=${generationId}`,
    `--setenv=AGENTBOARD_ACP_GENERATIONS_FILE=${paths.generationsPath}`,
    `--setenv=AGENTBOARD_ACP_BUNDLE_PATH=${bundlePath}`,
    `--setenv=AGENTBOARD_ACP_VERSION=${version}`,
    '--setenv=AGENTBOARD_ACP_REGISTER_PRIMARY=false',
    `--setenv=AGENTBOARD_ACP_DRAIN_GRACE_MS=${graceMs}`,
  ]
  if (fs.existsSync(paths.envFile)) {
    systemdArgs.push(`--property=EnvironmentFile=-${paths.envFile}`)
  }
  systemdArgs.push(bunBin, bundlePath)

  console.log(`[rollout-acp] Starting ${unitName}.service...`)
  const startRes = spawnSync('systemd-run', systemdArgs, { encoding: 'utf8' })
  if (startRes.status !== 0) {
    fs.rmSync(path.dirname(bundlePath), { recursive: true, force: true })
    throw new Error(`systemd-run failed: ${startRes.stderr || startRes.stdout}`)
  }

  const health = await waitForHealth(newSocketPath, 15_000)
  if (!health.ok) {
    spawnSync('systemctl', ['--user', 'stop', `${unitName}.service`], { encoding: 'utf8' })
    fs.rmSync(path.dirname(bundlePath), { recursive: true, force: true })
    throw new Error(`New generation ${generationId} failed health check within 15s; aborted without touching running generations.`)
  }

  // Promote new generation to primary first so all new chats immediately route to it.
  registerGeneration(
    paths.generationsPath,
    {
      id: generationId,
      socketPath: newSocketPath,
      bundlePath,
      version,
      pid: health.pid,
      startedAt: new Date().toISOString(),
      status: 'active',
      ownedChatIds: [],
    },
    { setPrimary: true }
  )
  console.log(`[rollout-acp] Promoted ${generationId} (pid ${health.pid ?? '?'}) to primary.`)

  // Drain every previous generation so active chats finish on their frozen old version.
  for (const prev of priorGenerations) {
    if (prev.id === generationId) continue
    console.log(`[rollout-acp] Draining previous generation ${prev.id}...`)
    const drainRes = await fetchSocketJson<{ drained?: boolean; ownedChatIds?: string[] }>(
      prev.socketPath,
      '/internal/drain',
      {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ graceMs }),
      },
      10_000
    )
    if (drainRes.ok) {
      const owned = drainRes.data?.ownedChatIds ?? []
      console.log(
        `[rollout-acp] Generation ${prev.id}: drained=${Boolean(drainRes.data?.drained)}, remainingOwnedChats=${owned.length}`
      )
    } else {
      console.warn(`[rollout-acp] Could not call /internal/drain on ${prev.id} (HTTP ${drainRes.status}); marking draining in manifest.`)
      updateGeneration(paths.generationsPath, prev.id, {
        status: 'draining',
        drainingSince: new Date().toISOString(),
      })
    }
  }

  // If the legacy single-socket daemon is still alive, try draining it (or register as draining).
  if (legacyAlive) {
    const legacyHealth = await fetchSocketJson<{
      ok?: boolean
      pid?: number
      activeTurns?: number
      ownedChatIds?: string[]
      chats?: Array<{ chatId: string }>
    }>(paths.legacySocketPath, '/health', {}, 3_000)
    if (legacyHealth.ok && legacyHealth.data?.ok) {
      const legacyDrain = await fetchSocketJson<{ drained?: boolean; ownedChatIds?: string[] }>(
        paths.legacySocketPath,
        '/internal/drain',
        {
          method: 'POST',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify({ graceMs }),
        },
        10_000
      )
      if (legacyDrain.ok) {
        console.log(
          `[rollout-acp] Legacy daemon draining: drained=${Boolean(legacyDrain.data?.drained)}, ownedChats=${(legacyDrain.data?.ownedChatIds ?? []).length}`
        )
      } else {
        // Older legacy daemon without /internal/drain: pin its active chats in the manifest
        // so they finish cleanly on the legacy socket until manually stopped.
        const owned = Array.isArray(legacyHealth.data.ownedChatIds)
          ? legacyHealth.data.ownedChatIds
          : (legacyHealth.data.chats ?? []).map((c) => c.chatId)
        if (owned.length > 0) {
          registerGeneration(
            paths.generationsPath,
            {
              id: 'legacy',
              socketPath: paths.legacySocketPath,
              version: 'legacy',
              pid: legacyHealth.data.pid,
              startedAt: new Date().toISOString(),
              status: 'draining',
              drainingSince: new Date().toISOString(),
              ownedChatIds: owned,
            },
            { setPrimary: false }
          )
          console.log(
            `[rollout-acp] Legacy daemon lacks /internal/drain; pinned ${owned.length} active chat(s) to legacy socket.`
          )
        } else {
          console.log('[rollout-acp] Legacy daemon is idle and lacks /internal/drain; you may stop agentboard-acp.service when ready.')
        }
      }
    }
  }

  const cleanedManifest = pruneDeadGenerations(paths.generationsPath)
  const pruned = pruneUnusedReleases(paths.releasesDir, cleanedManifest.generations, [generationId])
  if (pruned.length > 0) {
    console.log(`[rollout-acp] Pruned ${pruned.length} unused release(s): ${pruned.join(', ')}`)
  }
  console.log('[rollout-acp] Rollout complete.')
}

if (import.meta.main) {
  void main().catch((err) => {
    console.error(`[rollout-acp] ERROR: ${err instanceof Error ? err.message : String(err)}`)
    process.exit(1)
  })
}
