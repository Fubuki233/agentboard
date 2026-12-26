/**
 * progressJobs.ts - Reads the state files barkeep's Python API writes for
 * long-running scripts: one folder per Claude session under a shared root, one
 * JSON file per job. The folder is world-writable, so only small regular files
 * are read and a session id is checked before it becomes a path.
 */
import fsSync from 'node:fs'
import fs from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import {
  arrangeProgressJobs,
  parseProgressJob,
  type ChatProgressJob,
  type ChatProgressSnapshot,
} from '../../shared/chatProgress'

const SHARED_ROOT = '/shared'
const MAX_FILE_AGE_MS = 7 * 86_400_000
const MAX_FILE_BYTES = 64 * 1024
const MAX_JOBS = 50
const SESSION_ID = /^[A-Za-z0-9_-]+$/

interface JobFile {
  file: string
  mtimeMs: number
}

/** Same lookup as the plugin: BARKEEP_ROOT, then /shared/barkeep, then ~/.barkeep. */
export function progressRoot(env: NodeJS.ProcessEnv = process.env): string {
  if (env.BARKEEP_ROOT) return env.BARKEEP_ROOT
  return fsSync.existsSync(SHARED_ROOT)
    ? path.join(SHARED_ROOT, 'barkeep')
    : path.join(os.homedir(), '.barkeep')
}

async function listJobFiles(folder: string, nowMs: number): Promise<JobFile[]> {
  const entries = await fs.readdir(folder, { withFileTypes: true }).catch(() => [])
  const files = await Promise.all(
    entries
      .filter((e) => e.isFile() && e.name.endsWith('.json') && !e.name.startsWith('.'))
      .map(async (e): Promise<JobFile | null> => {
        const file = path.join(folder, e.name)
        const stat = await fs.stat(file).catch(() => null)
        if (!stat || stat.size > MAX_FILE_BYTES || nowMs - stat.mtimeMs > MAX_FILE_AGE_MS) return null
        return { file, mtimeMs: stat.mtimeMs }
      })
  )
  return files.filter((f): f is JobFile => f !== null)
}

async function listFolders(root: string): Promise<string[]> {
  const entries = await fs.readdir(root, { withFileTypes: true }).catch(() => [])
  // The root itself holds scripts that no session started.
  return [root, ...entries.filter((e) => e.isDirectory()).map((e) => path.join(root, e.name))]
}

/** Jobs of one session, or of every session with `all`, in display order. */
export async function readProgressJobs(input: {
  root: string
  sessionId: string | null
  all?: boolean
  nowMs?: number
}): Promise<ChatProgressSnapshot> {
  const nowMs = input.nowMs ?? Date.now()
  let folders: string[] = []
  if (input.all) {
    folders = await listFolders(input.root)
  } else if (input.sessionId && SESSION_ID.test(input.sessionId)) {
    folders = [path.join(input.root, input.sessionId)]
  }
  const files = (await Promise.all(folders.map((folder) => listJobFiles(folder, nowMs)))).flat()
  const newest = files.sort((a, b) => b.mtimeMs - a.mtimeMs).slice(0, MAX_JOBS)
  const jobs = await Promise.all(
    newest.map(async ({ file }) => {
      const raw = await fs.readFile(file, 'utf8').catch(() => '')
      return parseProgressJob(raw, path.relative(input.root, file))
    })
  )
  const now = nowMs / 1000
  return { jobs: arrangeProgressJobs(jobs.filter((j): j is ChatProgressJob => j !== null), now), now }
}
