/**
 * Versioned ACP daemon generation manifest, routing, and liveness helpers.
 *
 * Enables zero-interruption ACP upgrades (Option A): a new generation starts on
 * its own socket from a frozen bundle and becomes primary for new/idle chats,
 * while previous generations drain active turns/tasks/live shells on their own
 * frozen code and exit automatically once idle.
 */
import fs from 'node:fs'
import path from 'node:path'

export type AcpGenerationStatus = 'active' | 'draining'

export interface AcpGenerationEntry {
  id: string
  socketPath: string
  bundlePath?: string
  version?: string
  pid?: number
  startedAt: string
  status: AcpGenerationStatus
  drainingSince?: string
  /** Chat IDs currently owned by this generation while draining. */
  ownedChatIds: string[]
}

export interface AcpGenerationManifest {
  version: 1
  primaryId: string | null
  generations: AcpGenerationEntry[]
  updatedAt: string
}

export interface AcpRouteDecision {
  socketPath: string
  generationId: string | null
  isDraining: boolean
}

export function defaultGenerationsPath(socketPath: string): string {
  return path.join(path.dirname(socketPath), 'acp-generations.json')
}

export function isPidAlive(pid: number): boolean {
  if (!Number.isInteger(pid) || pid <= 1) return false
  try {
    process.kill(pid, 0)
    return true
  } catch (err) {
    const code = (err as NodeJS.ErrnoException | undefined)?.code
    return code === 'EPERM'
  }
}

export function isGenerationReachable(entry: AcpGenerationEntry): boolean {
  if (!entry.socketPath || !fs.existsSync(entry.socketPath)) return false
  if (entry.pid !== undefined && !isPidAlive(entry.pid)) return false
  return true
}

function normalizeEntry(raw: unknown): AcpGenerationEntry | null {
  if (!raw || typeof raw !== 'object') return null
  const rec = raw as Record<string, unknown>
  const id = typeof rec.id === 'string' ? rec.id.trim() : ''
  const socketPath = typeof rec.socketPath === 'string' ? rec.socketPath.trim() : ''
  if (!id || !socketPath) return null
  const status: AcpGenerationStatus = rec.status === 'draining' ? 'draining' : 'active'
  const ownedChatIds = Array.isArray(rec.ownedChatIds)
    ? Array.from(
        new Set(rec.ownedChatIds.filter((v): v is string => typeof v === 'string' && v.trim().length > 0))
      )
    : []
  return {
    id,
    socketPath,
    bundlePath: typeof rec.bundlePath === 'string' && rec.bundlePath.trim() ? rec.bundlePath.trim() : undefined,
    version: typeof rec.version === 'string' && rec.version.trim() ? rec.version.trim() : undefined,
    pid: typeof rec.pid === 'number' && Number.isInteger(rec.pid) ? rec.pid : undefined,
    startedAt: typeof rec.startedAt === 'string' && rec.startedAt ? rec.startedAt : new Date().toISOString(),
    status,
    drainingSince: typeof rec.drainingSince === 'string' && rec.drainingSince ? rec.drainingSince : undefined,
    ownedChatIds,
  }
}

export function readGenerationManifest(manifestPath: string): AcpGenerationManifest | null {
  try {
    const raw = fs.readFileSync(manifestPath, 'utf8')
    const parsed = JSON.parse(raw) as Record<string, unknown>
    if (!parsed || typeof parsed !== 'object') return null
    const generations = Array.isArray(parsed.generations)
      ? parsed.generations.map(normalizeEntry).filter((e): e is AcpGenerationEntry => e !== null)
      : []
    const primaryId = typeof parsed.primaryId === 'string' && parsed.primaryId.trim() ? parsed.primaryId.trim() : null
    return {
      version: 1,
      primaryId,
      generations,
      updatedAt: typeof parsed.updatedAt === 'string' ? parsed.updatedAt : new Date().toISOString(),
    }
  } catch {
    return null
  }
}

export function writeGenerationManifest(manifestPath: string, manifest: AcpGenerationManifest): void {
  fs.mkdirSync(path.dirname(manifestPath), { recursive: true })
  const tmpPath = `${manifestPath}.tmp.${process.pid}.${Date.now()}.${Math.random().toString(36).slice(2, 8)}`
  const payload: AcpGenerationManifest = {
    version: 1,
    primaryId: manifest.primaryId,
    generations: manifest.generations,
    updatedAt: new Date().toISOString(),
  }
  fs.writeFileSync(tmpPath, `${JSON.stringify(payload, null, 2)}\n`, { mode: 0o600 })
  fs.renameSync(tmpPath, manifestPath)
}

export function mutateGenerationManifest(
  manifestPath: string,
  mutator: (current: AcpGenerationManifest) => AcpGenerationManifest
): AcpGenerationManifest {
  const current: AcpGenerationManifest = readGenerationManifest(manifestPath) ?? {
    version: 1,
    primaryId: null,
    generations: [],
    updatedAt: new Date().toISOString(),
  }
  const next = mutator(current)
  writeGenerationManifest(manifestPath, next)
  return next
}

export function registerGeneration(
  manifestPath: string,
  entry: Omit<AcpGenerationEntry, 'ownedChatIds'> & { ownedChatIds?: string[] },
  options?: { setPrimary?: boolean }
): AcpGenerationManifest {
  return mutateGenerationManifest(manifestPath, (current) => {
    const normalized: AcpGenerationEntry = {
      ...entry,
      ownedChatIds: entry.ownedChatIds ? Array.from(new Set(entry.ownedChatIds)) : [],
    }
    const others = current.generations.filter((g) => g.id !== normalized.id)
    const nextGenerations = [...others, normalized]
    const nextPrimary =
      options?.setPrimary === true
        ? normalized.id
        : current.primaryId ?? (normalized.status === 'active' ? normalized.id : null)
    return {
      ...current,
      primaryId: nextPrimary,
      generations: nextGenerations,
    }
  })
}

export function updateGeneration(
  manifestPath: string,
  generationId: string,
  patch: Partial<Pick<AcpGenerationEntry, 'status' | 'drainingSince' | 'ownedChatIds' | 'pid'>>
): AcpGenerationManifest {
  return mutateGenerationManifest(manifestPath, (current) => {
    const generations = current.generations.map((g) => {
      if (g.id !== generationId) return g
      return {
        ...g,
        ...(patch.status !== undefined ? { status: patch.status } : {}),
        ...(patch.drainingSince !== undefined ? { drainingSince: patch.drainingSince } : {}),
        ...(patch.pid !== undefined ? { pid: patch.pid } : {}),
        ...(patch.ownedChatIds !== undefined
          ? { ownedChatIds: Array.from(new Set(patch.ownedChatIds)) }
          : {}),
      }
    })
    return { ...current, generations }
  })
}

export function unregisterGeneration(manifestPath: string, generationId: string): AcpGenerationManifest {
  return mutateGenerationManifest(manifestPath, (current) => {
    const generations = current.generations.filter((g) => g.id !== generationId)
    let primaryId = current.primaryId
    if (primaryId === generationId) {
      const fallbackActive = [...generations].reverse().find((g) => g.status === 'active')
      primaryId = fallbackActive?.id ?? null
    }
    return { ...current, primaryId, generations }
  })
}

export function pruneDeadGenerations(manifestPath: string): AcpGenerationManifest {
  return mutateGenerationManifest(manifestPath, (current) => {
    const generations = current.generations.filter((g) => isGenerationReachable(g))
    let primaryId = current.primaryId
    if (primaryId && !generations.some((g) => g.id === primaryId)) {
      const fallbackActive = [...generations].reverse().find((g) => g.status === 'active')
      primaryId = fallbackActive?.id ?? null
    }
    return { ...current, primaryId, generations }
  })
}

/** Extracts `:chatId` from `/api/chats/:chatId` or `/chats/:chatId/...`. */
export function extractChatIdFromPath(pathname: string): string | null {
  const match = pathname.match(/^\/(?:api\/)?chats\/([^/?#]+)/)
  if (!match?.[1]) return null
  try {
    return decodeURIComponent(match[1])
  } catch {
    return match[1]
  }
}

export function resolvePrimaryGeneration(
  manifest: AcpGenerationManifest | null
): AcpGenerationEntry | null {
  if (!manifest) return null
  if (manifest.primaryId) {
    const primary = manifest.generations.find((g) => g.id === manifest.primaryId)
    if (primary && isGenerationReachable(primary)) return primary
  }
  const active = [...manifest.generations]
    .reverse()
    .find((g) => g.status === 'active' && isGenerationReachable(g))
  if (active) return active
  return null
}

export function listDrainingGenerations(manifest: AcpGenerationManifest | null): AcpGenerationEntry[] {
  if (!manifest) return []
  return manifest.generations.filter(
    (g) => g.status === 'draining' && g.id !== manifest.primaryId && isGenerationReachable(g)
  )
}

export function resolveRouteForRequest(
  manifest: AcpGenerationManifest | null,
  fallbackSocketPath: string,
  pathname: string
): AcpRouteDecision {
  const chatId = extractChatIdFromPath(pathname)
  if (chatId && manifest) {
    const drainingOwner = manifest.generations.find(
      (g) =>
        g.status === 'draining' &&
        g.ownedChatIds.includes(chatId) &&
        isGenerationReachable(g)
    )
    if (drainingOwner) {
      return {
        socketPath: drainingOwner.socketPath,
        generationId: drainingOwner.id,
        isDraining: true,
      }
    }
  }

  const primary = resolvePrimaryGeneration(manifest)
  if (primary) {
    return {
      socketPath: primary.socketPath,
      generationId: primary.id,
      isDraining: false,
    }
  }

  return {
    socketPath: fallbackSocketPath,
    generationId: null,
    isDraining: false,
  }
}

export function listNotificationSockets(
  manifest: AcpGenerationManifest | null,
  fallbackSocketPath: string
): string[] {
  const sockets: string[] = []
  const primary = resolvePrimaryGeneration(manifest)
  if (primary) sockets.push(primary.socketPath)
  for (const draining of listDrainingGenerations(manifest)) {
    if (!sockets.includes(draining.socketPath)) {
      sockets.push(draining.socketPath)
    }
  }
  if (sockets.length === 0) {
    sockets.push(fallbackSocketPath)
  }
  return sockets
}
