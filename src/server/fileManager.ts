import path from 'node:path'
import fs from 'node:fs/promises'
import os from 'node:os'
import type { Context, Hono } from 'hono'
import type { ManagedFileEntry, ManagedFileListing, Session } from '../shared/types'
import { describeFilePreview } from '../shared/filePreview'
import { shellQuote } from './shellQuote'
import { REMOTE_REFERENCE_SEARCH_PY, searchFileReference } from './fileReferenceSearch'
import { REMOTE_TRANSFER_PY, TransferError, transferLocal, type TransferMode } from './fileTransfer'
import { STAGED_UPLOAD_MAX_BYTES, STAGED_UPLOAD_MIN_BYTES } from '../shared/stagedUpload'
import type { UploadStagingStore } from './uploadStaging'
import { StagedUploads } from './stagedUploads'

const MAX_FILE_ENTRIES = 500
const MAX_TRANSFER_ITEMS = 1000
const MAX_TEXT_PREVIEW_BYTES = 1024 * 1024
const MAX_BINARY_PREVIEW_BYTES = 20 * 1024 * 1024
const REMOTE_TIMEOUT_MS = 120_000

type FileErrorCode =
  | 'invalid_request'
  | 'forbidden'
  | 'not_found'
  | 'conflict'
  | 'too_large'
  | 'unsupported'
  | 'internal_error'

class FileManagerError extends Error {
  constructor(
    readonly code: FileErrorCode,
    message: string,
    readonly status: 400 | 403 | 404 | 409 | 413 | 415 | 500
  ) {
    super(message)
  }
}

interface FileTarget {
  root: string
  remote?: { host: string; options: string[] }
}

interface FileManagerDependencies {
  getSession: (sessionId: string) => Session | undefined
  getSessionSystemUser: (session: Session) => string
  getSshTarget: (session: Session) => string | null
  getSshOptions: (systemUser?: string) => string[]
  // Bucket for large uploads; absent means every upload streams through the server request.
  staging?: UploadStagingStore | null
}

interface RemoteResult {
  exitCode: number
  stdout: Uint8Array<ArrayBuffer>
  stderr: string
}

const REMOTE_FILE_SCRIPT = String.raw`
import json, os, shutil, sys

action, requested_root, requested_path = sys.argv[1:4]
root = os.path.realpath(os.path.expanduser(requested_root))

def fail(code, message, exit_code):
    stream = sys.stderr if action in ("read", "preview") else sys.stdout
    print(json.dumps({"error": code, "message": message}), file=stream)
    raise SystemExit(exit_code)

def existing(value, follow=True):
    expanded = os.path.expanduser(value)
    absolute = os.path.abspath(expanded if os.path.isabs(expanded) else os.path.join(root, expanded))
    if not os.path.lexists(absolute):
        fail("not_found", "Path does not exist", 4)
    if follow:
        return os.path.realpath(absolute)
    return os.path.join(os.path.realpath(os.path.dirname(absolute)), os.path.basename(absolute))

def protected(candidate):
    return candidate == root or os.path.dirname(candidate) == candidate

${REMOTE_REFERENCE_SEARCH_PY}

${REMOTE_TRANSFER_PY}

def valid_name(value):
    return bool(value) and value not in (".", "..") and "/" not in value and "\\" not in value and len(value.encode("utf-8")) <= 255

try:
    root = existing(root)
    if action == "resolve" and not os.path.lexists(os.path.join(root, os.path.expanduser(requested_path))):
        requested_path = search_reference(requested_path) or requested_path
    target = existing(requested_path, action not in ("rename", "delete", "copy", "move"))

    if action == "list":
        if not os.path.isdir(target):
            fail("not_found", "Path is not a directory", 4)
        rows = []
        with os.scandir(target) as iterator:
            for entry in iterator:
                try:
                    stat = entry.stat(follow_symlinks=False)
                    rows.append({
                        "name": entry.name,
                        "path": os.path.join(target, entry.name),
                        "kind": "directory" if entry.is_dir(follow_symlinks=False) else "file",
                        "size": stat.st_size,
                        "modifiedAt": __import__("datetime").datetime.fromtimestamp(stat.st_mtime, __import__("datetime").timezone.utc).isoformat().replace("+00:00", "Z"),
                        "hidden": entry.name.startswith("."),
                    })
                except (FileNotFoundError, PermissionError):
                    pass
        rows.sort(key=lambda row: (row["kind"] != "directory", row["name"].startswith("."), row["name"].lower(), row["name"]))
        truncated = len(rows) > ${MAX_FILE_ENTRIES}
        parent = None if os.path.dirname(target) == target else os.path.dirname(target)
        print(json.dumps({"root": root, "path": target, "parent": parent, "entries": rows[:${MAX_FILE_ENTRIES}], "truncated": truncated}))
    elif action == "mkdir":
        name = sys.argv[4] if len(sys.argv) > 4 else ""
        if not os.path.isdir(target) or not valid_name(name):
            fail("invalid_request", "Invalid folder name", 2)
        destination = os.path.join(target, name)
        if os.path.lexists(destination):
            fail("conflict", "A file or folder with that name already exists", 5)
        os.mkdir(destination)
        print(json.dumps({"ok": True}))
    elif action == "rename":
        name = sys.argv[4] if len(sys.argv) > 4 else ""
        if protected(target) or not valid_name(name):
            fail("invalid_request", "Invalid file name", 2)
        destination = os.path.join(os.path.dirname(target), name)
        if os.path.lexists(destination):
            fail("conflict", "A file or folder with that name already exists", 5)
        os.rename(target, destination)
        print(json.dumps({"ok": True}))
    elif action == "delete":
        if protected(target):
            fail("forbidden", "The session or filesystem root cannot be deleted", 3)
        if os.path.isdir(target) and not os.path.islink(target):
            shutil.rmtree(target)
        else:
            os.unlink(target)
        print(json.dumps({"ok": True}))
    elif action in ("copy", "move"):
        destination = existing(sys.argv[4] if len(sys.argv) > 4 else "")
        print(json.dumps({"path": transfer(action, target, destination)}))
    elif action == "upload":
        name = sys.argv[4] if len(sys.argv) > 4 else ""
        if not os.path.isdir(target) or not valid_name(name):
            fail("invalid_request", "Invalid upload destination", 2)
        destination = os.path.join(target, name)
        if os.path.lexists(destination):
            fail("conflict", "A file or folder with that name already exists", 5)
        expected = int(sys.argv[5]) if len(sys.argv) > 5 else -1
        written = 0
        try:
            with open(destination, "xb") as output:
                while True:
                    chunk = sys.stdin.buffer.read(1048576)
                    if not chunk:
                        break
                    output.write(chunk)
                    written += len(chunk)
        except BaseException:
            try:
                os.unlink(destination)
            except OSError:
                pass
            raise
        if expected >= 0 and written != expected:
            os.unlink(destination)
            fail("invalid_request", "Upload was interrupted", 2)
        print(json.dumps({"ok": True}))
    elif action == "resolve":
        if not os.path.isfile(target) and not os.path.isdir(target):
            fail("not_found", "Path is not a file or folder", 4)
        kind = "directory" if os.path.isdir(target) else "file"
        print(json.dumps({"path": target, "name": os.path.basename(target), "type": kind}))
    elif action == "stat":
        if not os.path.isfile(target):
            fail("not_found", "Path is not a file", 4)
        size = os.path.getsize(target)
        print(json.dumps({"path": target, "name": os.path.basename(target), "size": size}))
    elif action == "read":
        if not os.path.isfile(target):
            fail("not_found", "Path is not a file", 4)
        with open(target, "rb") as source:
            shutil.copyfileobj(source, sys.stdout.buffer)
    elif action == "preview":
        if not os.path.isfile(target):
            fail("not_found", "Path is not a file", 4)
        limit = int(sys.argv[4]) if len(sys.argv) > 4 else ${MAX_TEXT_PREVIEW_BYTES}
        with open(target, "rb") as source:
            sys.stdout.buffer.write(source.read(limit))
    else:
        fail("invalid_request", "Unknown file action", 2)
except PermissionError:
    fail("forbidden", "Permission denied", 3)
except FileNotFoundError:
    fail("not_found", "Path does not exist", 4)
except FileExistsError:
    fail("conflict", "A file or folder with that name already exists", 5)
except SystemExit:
    raise
except Exception:
    fail("internal_error", "File operation failed", 7)
`

function statusForCode(code: FileErrorCode): 400 | 403 | 404 | 409 | 413 | 415 | 500 {
  if (code === 'forbidden') return 403
  if (code === 'not_found') return 404
  if (code === 'conflict') return 409
  if (code === 'too_large') return 413
  if (code === 'unsupported') return 415
  if (code === 'internal_error') return 500
  return 400
}

function validName(name: string): boolean {
  return Boolean(name) &&
    name !== '.' &&
    name !== '..' &&
    !name.includes('/') &&
    !name.includes('\\') &&
    Buffer.byteLength(name, 'utf8') <= 255
}

function parentOf(value: string): string | null {
  const parent = path.dirname(value)
  return parent === value ? null : parent
}

// Paths may point anywhere the session's system user can reach; relative paths
// resolve against the session directory, which is only the starting location.
async function localExisting(
  rootValue: string,
  requestedValue: string,
  followFinal = true
): Promise<{ root: string; path: string }> {
  try {
    const root = await fs.realpath(rootValue)
    const expanded = requestedValue === '~'
      ? os.homedir()
      : requestedValue.startsWith(`~${path.sep}`)
        ? path.join(os.homedir(), requestedValue.slice(2))
        : requestedValue
    const absolute = path.resolve(root, expanded)
    await fs.lstat(absolute)
    const checked = followFinal
      ? await fs.realpath(absolute)
      : path.join(await fs.realpath(path.dirname(absolute)), path.basename(absolute))
    return { root, path: checked }
  } catch (error) {
    if (error instanceof FileManagerError) throw error
    const code = (error as NodeJS.ErrnoException).code
    if (code === 'ENOENT' || code === 'ENOTDIR') {
      throw new FileManagerError('not_found', 'Path does not exist', 404)
    }
    if (code === 'EACCES' || code === 'EPERM') {
      throw new FileManagerError('forbidden', 'Permission denied', 403)
    }
    throw new FileManagerError('internal_error', 'File operation failed', 500)
  }
}

async function listLocal(rootValue: string, requestedValue: string): Promise<ManagedFileListing> {
  const resolved = await localExisting(rootValue, requestedValue)
  const stats = await fs.stat(resolved.path)
  if (!stats.isDirectory()) throw new FileManagerError('not_found', 'Path is not a directory', 404)
  const directoryEntries = await fs.readdir(resolved.path, { withFileTypes: true })
  const entries = (await Promise.all(directoryEntries.map(async (entry): Promise<ManagedFileEntry | null> => {
    try {
      const entryPath = path.join(resolved.path, entry.name)
      const stat = await fs.lstat(entryPath)
      return {
        name: entry.name,
        path: entryPath,
        kind: entry.isDirectory() ? 'directory' : 'file',
        size: stat.size,
        modifiedAt: stat.mtime.toISOString(),
        hidden: entry.name.startsWith('.'),
      }
    } catch {
      return null
    }
  }))).filter((entry): entry is ManagedFileEntry => entry !== null)
    .toSorted((a, b) =>
      Number(a.kind !== 'directory') - Number(b.kind !== 'directory') ||
      Number(a.hidden) - Number(b.hidden) ||
      a.name.localeCompare(b.name, undefined, { sensitivity: 'base' })
    )
  return {
    root: resolved.root,
    path: resolved.path,
    parent: parentOf(resolved.path),
    entries: entries.slice(0, MAX_FILE_ENTRIES),
    truncated: entries.length > MAX_FILE_ENTRIES,
  }
}

function spawnRemote(
  target: NonNullable<FileTarget['remote']>,
  args: string[],
  stdin?: ReadableStream<Uint8Array>
) {
  const command = ['python3', '-c', REMOTE_FILE_SCRIPT, ...args].map(shellQuote).join(' ')
  return Bun.spawn(['ssh', ...target.options, target.host, command], {
    stdin: stdin ?? 'ignore',
    stdout: 'pipe',
    stderr: 'pipe',
  })
}

// `timeoutMs` is omitted for transfers whose duration scales with file size.
async function collectRemote(
  proc: ReturnType<typeof spawnRemote>,
  timeoutMs?: number
): Promise<RemoteResult> {
  const timer = timeoutMs === undefined
    ? undefined
    : setTimeout(() => { try { proc.kill() } catch {} }, timeoutMs)
  try {
    const [exitCode, stdout, stderr] = await Promise.all([
      proc.exited,
      new Response(proc.stdout).bytes(),
      new Response(proc.stderr).text(),
    ])
    return { exitCode, stdout, stderr }
  } finally {
    clearTimeout(timer)
  }
}

function runRemote(
  target: NonNullable<FileTarget['remote']>,
  action: string,
  root: string,
  requestedPath: string,
  name?: string
): Promise<RemoteResult> {
  return collectRemote(spawnRemote(target, [action, root, requestedPath, ...(name ? [name] : [])]), REMOTE_TIMEOUT_MS)
}

function parseRemoteJson<T>(result: RemoteResult): T {
  const text = new TextDecoder().decode(result.stdout)
  try {
    const payload = JSON.parse(text) as T & { error?: FileErrorCode; message?: string }
    if (payload.error) {
      throw new FileManagerError(payload.error, payload.message || 'File operation failed', statusForCode(payload.error))
    }
    if (result.exitCode !== 0) throw new Error('Remote operation failed')
    return payload
  } catch (error) {
    if (error instanceof FileManagerError) throw error
    throw new FileManagerError('internal_error', result.stderr.trim() || 'Remote file operation failed', 500)
  }
}

function fileNameHeader(name: string): string {
  const fallback = name.replace(/[^\x20-\x7e]/g, '_').replace(/["\\]/g, '_') || 'download'
  return `attachment; filename="${fallback}"; filename*=UTF-8''${encodeURIComponent(name)}`
}

function inlineFileNameHeader(name: string): string {
  const fallback = name.replace(/[^\x20-\x7e]/g, '_').replace(/["\\]/g, '_') || 'preview'
  return `inline; filename="${fallback}"; filename*=UTF-8''${encodeURIComponent(name)}`
}

function previewHeaders(
  name: string,
  contentType: string,
  contentLength: number,
  truncated: boolean
): HeadersInit {
  return {
    'Content-Type': contentType,
    'Content-Length': String(contentLength),
    'Content-Disposition': inlineFileNameHeader(name),
    'Cache-Control': 'no-store',
    'X-Content-Type-Options': 'nosniff',
    'X-Agentboard-Preview-Truncated': truncated ? 'true' : 'false',
  }
}

async function localChildPath(target: FileTarget, requestedPath: string, name: string): Promise<string> {
  const resolved = await localExisting(target.root, requestedPath)
  if (!validName(name)) throw new FileManagerError('invalid_request', 'Invalid file name', 400)
  const stats = await fs.stat(resolved.path)
  if (!stats.isDirectory()) throw new FileManagerError('not_found', 'Path is not a directory', 404)
  return path.join(resolved.path, name)
}

async function* streamChunks(body: ReadableStream<Uint8Array> | null): AsyncGenerator<Uint8Array> {
  if (!body) return
  const reader = body.getReader()
  for (;;) {
    const { done, value } = await reader.read()
    if (done) return
    yield value
  }
}

// Streams the request body to disk so upload size is bounded by disk space,
// not memory. A short body (client disconnect) leaves no partial file behind.
async function localUpload(
  target: FileTarget,
  requestedPath: string,
  name: string,
  body: ReadableStream<Uint8Array> | null,
  expectedBytes: number | null
): Promise<void> {
  const destination = await localChildPath(target, requestedPath, name)
  // Claim the name exclusively first so an existing item is never overwritten.
  try {
    await (await fs.open(destination, 'wx')).close()
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'EEXIST') {
      throw new FileManagerError('conflict', 'A file or folder with that name already exists', 409)
    }
    throw error
  }
  // Bun's FileSink, flushed per chunk, keeps memory flat; Node write streams
  // let the whole body pile up in memory when the disk is slower than the network.
  const writer = Bun.file(destination).writer()
  let written = 0
  try {
    for await (const chunk of streamChunks(body)) {
      writer.write(chunk)
      await writer.flush()
      written += chunk.byteLength
    }
    await writer.end()
    if (expectedBytes !== null && written !== expectedBytes) {
      throw new FileManagerError('invalid_request', 'Upload was interrupted', 400)
    }
  } catch (error) {
    try { await writer.end() } catch {}
    await fs.rm(destination, { force: true })
    throw error
  }
}

async function localMutation(
  target: FileTarget,
  action: 'mkdir' | 'rename' | 'delete',
  requestedPath: string,
  name?: string
): Promise<void> {
  if (action === 'mkdir') {
    const destination = await localChildPath(target, requestedPath, name ?? '')
    try {
      await fs.mkdir(destination)
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === 'EEXIST') {
        throw new FileManagerError('conflict', 'A file or folder with that name already exists', 409)
      }
      throw error
    }
    return
  }
  const resolved = await localExisting(target.root, requestedPath, false)
  if (resolved.path === resolved.root || parentOf(resolved.path) === null) {
    throw new FileManagerError('forbidden', 'The session or filesystem root cannot be changed', 403)
  }
  if (action === 'rename') {
    if (!validName(name ?? '')) throw new FileManagerError('invalid_request', 'Invalid file name', 400)
    const destination = path.join(path.dirname(resolved.path), name!)
    try {
      await fs.lstat(destination)
      throw new FileManagerError('conflict', 'A file or folder with that name already exists', 409)
    } catch (error) {
      if (error instanceof FileManagerError) throw error
      if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error
    }
    try {
      await fs.rename(resolved.path, destination)
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === 'EEXIST') {
        throw new FileManagerError('conflict', 'A file or folder with that name already exists', 409)
      }
      throw error
    }
    return
  }
  const stats = await fs.lstat(resolved.path)
  await fs.rm(resolved.path, { recursive: stats.isDirectory(), force: false })
}

async function localTransfer(
  target: FileTarget,
  mode: TransferMode,
  requestedPath: string,
  destinationPath: string
): Promise<string> {
  const destination = await localExisting(target.root, destinationPath)
  if (!(await fs.stat(destination.path)).isDirectory()) {
    throw new FileManagerError('not_found', 'Target is not a folder', 404)
  }
  const source = await localExisting(target.root, requestedPath, false)
  try {
    return await transferLocal(mode, source.path, destination.path, source.root)
  } catch (error) {
    if (error instanceof TransferError) {
      throw new FileManagerError(error.code, error.message, statusForCode(error.code))
    }
    throw error
  }
}

export function registerFileManagerRoutes(app: Hono, dependencies: FileManagerDependencies): void {
  const resolveTarget = (sessionId: string, requestedSystemUser: string): FileTarget => {
    const session = dependencies.getSession(sessionId)
    if (!session) throw new FileManagerError('not_found', 'Session not found', 404)
    const systemUser = dependencies.getSessionSystemUser(session)
    if (!requestedSystemUser || requestedSystemUser !== systemUser) {
      throw new FileManagerError('forbidden', 'System user does not own this session', 403)
    }
    if (!session.projectPath.trim()) {
      throw new FileManagerError('not_found', 'Session directory is unavailable', 404)
    }
    const sshTarget = dependencies.getSshTarget(session)
    return {
      root: session.projectPath,
      remote: sshTarget
        ? { host: sshTarget, options: dependencies.getSshOptions(systemUser) }
        : undefined,
    }
  }

  const respondError = (c: Context, error: unknown) => {
    const nativeCode = (error as NodeJS.ErrnoException | undefined)?.code
    const managed = error instanceof FileManagerError
      ? error
      : nativeCode === 'EACCES' || nativeCode === 'EPERM'
        ? new FileManagerError('forbidden', 'Permission denied', 403)
        : nativeCode === 'ENOENT' || nativeCode === 'ENOTDIR'
          ? new FileManagerError('not_found', 'Path does not exist', 404)
          : new FileManagerError('internal_error', 'File operation failed', 500)
    return c.json({ error: managed.code, message: managed.message }, managed.status)
  }

  app.get('/api/files', async (c) => {
    try {
      const target = resolveTarget(c.req.query('sessionId') ?? '', c.req.query('systemUser') ?? '')
      const requestedPath = c.req.query('path')?.trim() || target.root
      const listing = target.remote
        ? parseRemoteJson<ManagedFileListing>(await runRemote(target.remote, 'list', target.root, requestedPath))
        : await listLocal(target.root, requestedPath)
      return c.json(listing)
    } catch (error) {
      return respondError(c, error)
    }
  })

  app.post('/api/files/folders', async (c) => {
    try {
      const body = await c.req.json<{ sessionId?: string; systemUser?: string; path?: string; name?: string }>()
      const target = resolveTarget(body.sessionId ?? '', body.systemUser ?? '')
      const requestedPath = body.path?.trim() || target.root
      const name = body.name?.trim() || ''
      if (target.remote) parseRemoteJson(await runRemote(target.remote, 'mkdir', target.root, requestedPath, name))
      else await localMutation(target, 'mkdir', requestedPath, name)
      return c.json({ ok: true }, 201)
    } catch (error) {
      return respondError(c, error)
    }
  })

  app.patch('/api/files', async (c) => {
    try {
      const body = await c.req.json<{ sessionId?: string; systemUser?: string; path?: string; name?: string }>()
      const target = resolveTarget(body.sessionId ?? '', body.systemUser ?? '')
      const requestedPath = body.path?.trim() || ''
      const name = body.name?.trim() || ''
      if (target.remote) parseRemoteJson(await runRemote(target.remote, 'rename', target.root, requestedPath, name))
      else await localMutation(target, 'rename', requestedPath, name)
      return c.json({ ok: true })
    } catch (error) {
      return respondError(c, error)
    }
  })

  app.delete('/api/files', async (c) => {
    try {
      const target = resolveTarget(c.req.query('sessionId') ?? '', c.req.query('systemUser') ?? '')
      const requestedPath = c.req.query('path')?.trim() || ''
      if (target.remote) parseRemoteJson(await runRemote(target.remote, 'delete', target.root, requestedPath))
      else await localMutation(target, 'delete', requestedPath)
      return c.json({ ok: true })
    } catch (error) {
      return respondError(c, error)
    }
  })

  const transferRoute = (mode: TransferMode) => async (c: Context) => {
    try {
      const body = await c.req.json<{ sessionId?: string; systemUser?: string; paths?: unknown; target?: unknown }>()
      const target = resolveTarget(body.sessionId ?? '', body.systemUser ?? '')
      const paths = body.paths
      const destination = typeof body.target === 'string' ? body.target.trim() : ''
      if (
        !Array.isArray(paths) ||
        paths.length === 0 ||
        paths.length > MAX_TRANSFER_ITEMS ||
        !paths.every((value) => typeof value === 'string' && value.trim()) ||
        !destination
      ) {
        throw new FileManagerError('invalid_request', 'Invalid copy or move request', 400)
      }
      // Sequential on purpose: the first failure stops the batch, earlier items stay done.
      const results: string[] = []
      for (const source of paths as string[]) {
        results.push(target.remote
          ? parseRemoteJson<{ path: string }>(
            await runRemote(target.remote, mode, target.root, source.trim(), destination)
          ).path
          : await localTransfer(target, mode, source.trim(), destination))
      }
      return c.json({ ok: true, paths: results })
    } catch (error) {
      return respondError(c, error)
    }
  }

  app.post('/api/files/copy', transferRoute('copy'))
  app.post('/api/files/move', transferRoute('move'))

  const writeUpload = async (
    target: FileTarget,
    requestedPath: string,
    name: string,
    body: ReadableStream<Uint8Array> | null,
    expectedBytes: number | null
  ) => {
    if (target.remote) {
      const args = ['upload', target.root, requestedPath, name, String(expectedBytes ?? -1)]
      parseRemoteJson(await collectRemote(spawnRemote(target.remote, args, body ?? undefined)))
    } else {
      await localUpload(target, requestedPath, name, body, expectedBytes)
    }
  }

  // The raw request body is the file; metadata rides in the query string so
  // the body can be streamed to its destination without buffering.
  app.post('/api/files/upload', async (c) => {
    try {
      const target = resolveTarget(c.req.query('sessionId') ?? '', c.req.query('systemUser') ?? '')
      const requestedPath = c.req.query('path')?.trim() || target.root
      const name = c.req.query('name') ?? ''
      const declaredLength = c.req.header('content-length')
      const expectedBytes = declaredLength && /^\d+$/.test(declaredLength) ? Number(declaredLength) : null
      await writeUpload(target, requestedPath, name, c.req.raw.body, expectedBytes)
      return c.json({ ok: true, name }, 201)
    } catch (error) {
      return respondError(c, error)
    }
  })

  const staged = dependencies.staging
    ? new StagedUploads(dependencies.staging, (error) => {
      const managed = error instanceof FileManagerError ? error : null
      return managed
        ? { error: managed.code, message: managed.message }
        : { error: 'internal_error', message: 'File operation failed' }
    })
    : null

  // Large files skip the server: the browser PUTs them to the bucket with the
  // returned URL, then asks the server to pull the object into place.
  app.post('/api/files/upload-ticket', async (c) => {
    try {
      const body = await c.req.json<Record<string, unknown>>().catch(() => ({} as Record<string, unknown>))
      const sessionId = typeof body.sessionId === 'string' ? body.sessionId : ''
      const systemUser = typeof body.systemUser === 'string' ? body.systemUser : ''
      const target = resolveTarget(sessionId, systemUser)
      const requestedPath = (typeof body.path === 'string' ? body.path.trim() : '') || target.root
      const name = typeof body.name === 'string' ? body.name : ''
      const size = body.size
      if (typeof size !== 'number' || !Number.isSafeInteger(size) || size < 0) {
        throw new FileManagerError('invalid_request', 'Invalid upload size', 400)
      }
      if (!validName(name)) throw new FileManagerError('invalid_request', 'Invalid file name', 400)
      if (!staged || size < STAGED_UPLOAD_MIN_BYTES || size > STAGED_UPLOAD_MAX_BYTES) {
        return c.json({ mode: 'direct' })
      }
      // Refuse a taken name before the browser spends minutes sending the file.
      if (!target.remote) {
        const destination = await localChildPath(target, requestedPath, name)
        if (await fs.lstat(destination).then(() => true, () => false)) {
          throw new FileManagerError('conflict', 'A file or folder with that name already exists', 409)
        }
      }
      const issued = staged.issue({ sessionId, systemUser, path: requestedPath, name, size })
      return c.json({ mode: 'staged', ...issued }, 201)
    } catch (error) {
      return respondError(c, error)
    }
  })

  app.post('/api/files/upload-complete', async (c) => {
    try {
      const body = await c.req.json<Record<string, unknown>>().catch(() => ({} as Record<string, unknown>))
      const ticket = typeof body.ticket === 'string' ? body.ticket : ''
      const destination = staged?.destination(ticket)
      if (!staged || !destination) throw new FileManagerError('not_found', 'Upload expired', 404)
      // Re-check access: the session may have ended or changed hands since the ticket.
      const target = resolveTarget(destination.sessionId, destination.systemUser)
      const status = staged.complete(ticket, (stream, size) =>
        writeUpload(target, destination.path, destination.name, stream, size))
      if (!status) throw new FileManagerError('not_found', 'Upload expired', 404)
      return c.json(status, 202)
    } catch (error) {
      return respondError(c, error)
    }
  })

  app.get('/api/files/upload-status', (c) => {
    const status = staged?.status(c.req.query('ticket') ?? '')
    if (!status) return c.json({ error: 'not_found', message: 'Upload expired' }, 404)
    return c.json(status)
  })

  app.get('/api/files/resolve', async (c) => {
    try {
      const target = resolveTarget(c.req.query('sessionId') ?? '', c.req.query('systemUser') ?? '')
      const requestedPath = c.req.query('path')?.trim() || ''
      if (!requestedPath || requestedPath.length > 4096 || requestedPath.includes('\0')) {
        throw new FileManagerError('invalid_request', 'Invalid file reference', 400)
      }

      if (target.remote) {
        const info = parseRemoteJson<{ path: string; name: string; type?: 'file' | 'directory' }>(
          await runRemote(target.remote, 'resolve', target.root, requestedPath)
        )
        return c.json({ path: info.path, name: info.name, type: info.type ?? 'file' })
      }

      const resolved = await localExisting(target.root, requestedPath).catch(async (error: unknown) => {
        if (!(error instanceof FileManagerError) || error.code !== 'not_found') throw error
        const found = await searchFileReference(target.root, requestedPath)
        if (!found) throw error
        return localExisting(target.root, found)
      })
      const stats = await fs.stat(resolved.path)
      if (!stats.isFile() && !stats.isDirectory()) {
        throw new FileManagerError('not_found', 'Path is not a file or folder', 404)
      }
      return c.json({
        path: resolved.path,
        name: path.basename(resolved.path),
        type: stats.isDirectory() ? 'directory' : 'file',
      })
    } catch (error) {
      return respondError(c, error)
    }
  })

  app.get('/api/files/download', async (c) => {
    try {
      const target = resolveTarget(c.req.query('sessionId') ?? '', c.req.query('systemUser') ?? '')
      const requestedPath = c.req.query('path')?.trim() || ''
      if (target.remote) {
        const info = parseRemoteJson<{ name: string; size: number }>(await runRemote(target.remote, 'stat', target.root, requestedPath))
        // Stream straight from ssh; a failure mid-transfer surfaces to the
        // browser as a body shorter than Content-Length.
        const proc = spawnRemote(target.remote, ['read', target.root, requestedPath])
        void new Response(proc.stderr).text()
        c.req.raw.signal.addEventListener('abort', () => { try { proc.kill() } catch {} })
        return new Response(proc.stdout, {
          headers: {
            'Content-Type': 'application/octet-stream',
            'Content-Length': String(info.size),
            'Content-Disposition': fileNameHeader(info.name),
            'Cache-Control': 'no-store',
          },
        })
      }
      const resolved = await localExisting(target.root, requestedPath)
      const stats = await fs.stat(resolved.path)
      if (!stats.isFile()) throw new FileManagerError('not_found', 'Path is not a file', 404)
      const file = Bun.file(resolved.path)
      return new Response(file.stream(), {
        headers: {
          'Content-Type': file.type || 'application/octet-stream',
          'Content-Length': String(stats.size),
          'Content-Disposition': fileNameHeader(path.basename(resolved.path)),
          'Cache-Control': 'no-store',
        },
      })
    } catch (error) {
      return respondError(c, error)
    }
  })

  app.get('/api/files/preview', async (c) => {
    try {
      const target = resolveTarget(c.req.query('sessionId') ?? '', c.req.query('systemUser') ?? '')
      const requestedPath = c.req.query('path')?.trim() || ''
      const descriptor = describeFilePreview(requestedPath)
      if (descriptor.kind === 'unsupported') {
        throw new FileManagerError('unsupported', 'Preview is not available for this file type', 415)
      }
      const previewLimit = descriptor.kind === 'text'
        ? MAX_TEXT_PREVIEW_BYTES
        : MAX_BINARY_PREVIEW_BYTES

      if (target.remote) {
        const info = parseRemoteJson<{ name: string; size: number }>(
          await runRemote(target.remote, 'stat', target.root, requestedPath)
        )
        if (descriptor.kind !== 'text' && info.size > previewLimit) {
          throw new FileManagerError('too_large', 'File is too large to preview', 413)
        }
        const contentLength = Math.min(info.size, previewLimit)
        const result = await runRemote(
          target.remote,
          'preview',
          target.root,
          requestedPath,
          String(previewLimit)
        )
        if (result.exitCode !== 0) {
          throw new FileManagerError('internal_error', result.stderr.trim() || 'Preview failed', 500)
        }
        return new Response(result.stdout, {
          headers: previewHeaders(
            info.name,
            descriptor.contentType,
            contentLength,
            info.size > previewLimit
          ),
        })
      }

      const resolved = await localExisting(target.root, requestedPath)
      const stats = await fs.stat(resolved.path)
      if (!stats.isFile()) throw new FileManagerError('not_found', 'Path is not a file', 404)
      if (descriptor.kind !== 'text' && stats.size > previewLimit) {
        throw new FileManagerError('too_large', 'File is too large to preview', 413)
      }
      const contentLength = Math.min(stats.size, previewLimit)
      const file = Bun.file(resolved.path).slice(0, contentLength)
      return new Response(file.stream(), {
        headers: previewHeaders(
          path.basename(resolved.path),
          descriptor.contentType,
          contentLength,
          stats.size > previewLimit
        ),
      })
    } catch (error) {
      return respondError(c, error)
    }
  })
}
