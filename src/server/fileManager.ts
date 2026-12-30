import path from 'node:path'
import fs from 'node:fs/promises'
import os from 'node:os'
import type { Context, Hono } from 'hono'
import type { ManagedFileEntry, ManagedFileListing, Session } from '../shared/types'
import { describeFilePreview, renderContentType } from '../shared/filePreview'
import { shellQuote } from './shellQuote'
import { REMOTE_REFERENCE_SEARCH_PY, searchFileReference } from './fileReferenceSearch'
import { REMOTE_TRANSFER_PY, TransferError, transferLocal, type TransferMode } from './fileTransfer'
import { STAGED_UPLOAD_MAX_BYTES, STAGED_UPLOAD_MIN_BYTES } from '../shared/stagedUpload'
import { STAGED_DOWNLOAD_MAX_BYTES, STAGED_DOWNLOAD_MIN_BYTES } from '../shared/stagedDownload'
import type { UploadStagingStore } from './uploadStaging'
import { StagedUploads } from './stagedUploads'
import { fileBody } from './fileResponse'
import { StagedDownloads } from './stagedDownloads'

const MAX_FILE_ENTRIES = 500
const MAX_TRANSFER_ITEMS = 1000
const MAX_TEXT_PREVIEW_BYTES = 1024 * 1024
const MAX_BINARY_PREVIEW_BYTES = 20 * 1024 * 1024
const MAX_OFFICE_PREVIEW_BYTES = 50 * 1024 * 1024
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
import json, os, shutil, sys, time

action, requested_root, requested_path = sys.argv[1:4]
root = os.path.realpath(os.path.expanduser(requested_root))

def fail(code, message, exit_code):
    stream = sys.stderr if action in ("read", "read_range", "preview") else sys.stdout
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

def unique_conflict_name(name, is_dir, attempt):
    dot = -1 if is_dir else name.rfind(".")
    stem, ext = (name[:dot], name[dot:]) if dot > 0 else (name, "")
    suffix = "-" + str(attempt + 1)
    max_stem = max(1, 255 - len(suffix.encode("utf-8")) - len(ext.encode("utf-8")))
    encoded = stem.encode("utf-8")
    if len(encoded) > max_stem:
        stem = encoded[:max_stem].decode("utf-8", "ignore")
    return stem + suffix + ext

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
        on_conflict = sys.argv[5] if len(sys.argv) > 5 else "fail"
        if not os.path.isdir(target) or not valid_name(name) or on_conflict not in ("fail", "existOk", "rename"):
            fail("invalid_request", "Invalid folder name", 2)
        if on_conflict == "rename":
            created = False
            chosen = None
            destination = None
            for attempt in range(1000):
                candidate = name if attempt == 0 else unique_conflict_name(name, True, attempt)
                candidate_path = os.path.join(target, candidate)
                try:
                    os.mkdir(candidate_path)
                    chosen = candidate
                    destination = candidate_path
                    created = True
                    break
                except FileExistsError:
                    continue
            if not created:
                fail("conflict", "A file or folder with that name already exists", 5)
            print(json.dumps({"ok": True, "created": True, "name": chosen, "path": destination}))
        else:
            destination = os.path.join(target, name)
            try:
                os.mkdir(destination)
                print(json.dumps({"ok": True, "created": True, "name": name, "path": destination}))
            except FileExistsError:
                if on_conflict == "existOk" and os.path.isdir(destination):
                    print(json.dumps({"ok": True, "created": False, "name": name, "path": destination}))
                else:
                    fail("conflict", "A file or folder with that name already exists", 5)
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
        expected = int(sys.argv[5]) if len(sys.argv) > 5 else -1
        on_conflict = sys.argv[6] if len(sys.argv) > 6 else "fail"
        if not os.path.isdir(target) or not valid_name(name) or on_conflict not in ("fail", "rename"):
            fail("invalid_request", "Invalid upload destination", 2)
        chosen = None
        destination = None
        output = None
        max_attempts = 1000 if on_conflict == "rename" else 1
        for attempt in range(max_attempts):
            candidate = name if attempt == 0 else unique_conflict_name(name, False, attempt)
            candidate_path = os.path.join(target, candidate)
            try:
                output = open(candidate_path, "xb")
                chosen = candidate
                destination = candidate_path
                break
            except FileExistsError:
                if on_conflict != "rename":
                    fail("conflict", "A file or folder with that name already exists", 5)
        if output is None:
            fail("conflict", "A file or folder with that name already exists", 5)
        written = 0
        try:
            with output:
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
        print(json.dumps({"ok": True, "name": chosen, "path": destination}))
    elif action == "resolve":
        if not os.path.isfile(target) and not os.path.isdir(target):
            fail("not_found", "Path is not a file or folder", 4)
        kind = "directory" if os.path.isdir(target) else "file"
        payload = {"path": target, "name": os.path.basename(target), "type": kind}
        if kind == "file":
            payload["mtimeMs"] = os.stat(target).st_mtime * 1000.0
        print(json.dumps(payload))
    elif action == "stat":
        if not os.path.isfile(target):
            fail("not_found", "Path is not a file", 4)
        st = os.stat(target)
        print(json.dumps({"path": target, "name": os.path.basename(target), "size": st.st_size, "mtimeMs": st.st_mtime * 1000.0}))
    elif action == "write_content":
        root_prefix = root if root.endswith(os.sep) else root + os.sep
        if target != root and not target.startswith(root_prefix):
            fail("forbidden", "Path is outside session root", 3)
        if not os.path.isfile(target):
            fail("not_found", "Path is not a file", 4)
        expected_raw = sys.argv[4] if len(sys.argv) > 4 else ""
        force_flag = (sys.argv[5] if len(sys.argv) > 5 else "0") == "1"
        st = os.stat(target)
        disk_mtime_ms = st.st_mtime * 1000.0
        if expected_raw and not force_flag:
            expected_ms = float(expected_raw)
            if abs(disk_mtime_ms - expected_ms) > 1.0:
                with open(target, "rb") as src:
                    disk_bytes = src.read(${MAX_TEXT_PREVIEW_BYTES})
                print(json.dumps({
                    "error": "conflict",
                    "message": "File was modified on disk since it was loaded",
                    "diskMtimeMs": disk_mtime_ms,
                    "diskContent": disk_bytes.decode("utf-8", errors="replace"),
                }))
                sys.exit(5)
        data = sys.stdin.buffer.read()
        tmp_path = os.path.join(os.path.dirname(target), f".agentboard-edit-{os.getpid()}-{int(time.time() * 1000)}.tmp")
        try:
            with open(tmp_path, "wb") as out:
                out.write(data)
            try:
                os.chmod(tmp_path, st.st_mode & 0o777)
            except OSError:
                pass
            os.replace(tmp_path, target)
        except BaseException:
            try:
                os.unlink(tmp_path)
            except OSError:
                pass
            raise
        new_st = os.stat(target)
        print(json.dumps({"ok": True, "path": target, "mtimeMs": new_st.st_mtime * 1000.0, "size": new_st.st_size}))
    elif action == "write_binary":
        root_prefix = root if root.endswith(os.sep) else root + os.sep
        if target != root and not target.startswith(root_prefix):
            fail("forbidden", "Path is outside session root", 3)
        if not os.path.isfile(target):
            fail("not_found", "Path is not a file", 4)
        expected_raw = sys.argv[4] if len(sys.argv) > 4 else ""
        force_flag = (sys.argv[5] if len(sys.argv) > 5 else "0") == "1"
        st = os.stat(target)
        disk_mtime_ms = st.st_mtime * 1000.0
        if expected_raw and not force_flag:
            expected_ms = float(expected_raw)
            if abs(disk_mtime_ms - expected_ms) > 1.0:
                print(json.dumps({
                    "error": "conflict",
                    "message": "File was modified on disk since it was loaded",
                    "diskMtimeMs": disk_mtime_ms,
                }))
                sys.exit(5)
        tmp_path = os.path.join(os.path.dirname(target), f".agentboard-edit-{os.getpid()}-{int(time.time() * 1000)}.tmp")
        written = 0
        try:
            with open(tmp_path, "wb") as out:
                while True:
                    chunk = sys.stdin.buffer.read(1048576)
                    if not chunk:
                        break
                    written += len(chunk)
                    if written > ${MAX_OFFICE_PREVIEW_BYTES}:
                        fail("too_large", "File content exceeds editable size limit", 6)
                    out.write(chunk)
            try:
                os.chmod(tmp_path, st.st_mode & 0o777)
            except OSError:
                pass
            os.replace(tmp_path, target)
        except BaseException:
            try:
                os.unlink(tmp_path)
            except OSError:
                pass
            raise
        new_st = os.stat(target)
        print(json.dumps({"ok": True, "path": target, "mtimeMs": new_st.st_mtime * 1000.0, "size": new_st.st_size}))
    elif action == "read":
        if not os.path.isfile(target):
            fail("not_found", "Path is not a file", 4)
        with open(target, "rb") as source:
            shutil.copyfileobj(source, sys.stdout.buffer)
    elif action == "read_range":
        if not os.path.isfile(target):
            fail("not_found", "Path is not a file", 4)
        start = int(sys.argv[4]) if len(sys.argv) > 4 else 0
        remaining = int(sys.argv[5]) if len(sys.argv) > 5 else 0
        with open(target, "rb") as source:
            source.seek(start)
            while remaining > 0:
                chunk = source.read(min(1048576, remaining))
                if not chunk:
                    break
                sys.stdout.buffer.write(chunk)
                remaining -= len(chunk)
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

function parseByteRange(
  rangeHeader: string,
  totalSize: number
): { start: number; end: number } | null {
  const match = /^bytes=(\d*)-(\d*)$/.exec(rangeHeader.trim())
  if (!match || (!match[1] && !match[2]) || totalSize === 0) return null
  let start: number
  let end: number
  if (!match[1]) {
    const suffix = Number.parseInt(match[2], 10)
    if (Number.isNaN(suffix) || suffix <= 0) return null
    start = Math.max(0, totalSize - suffix)
    end = totalSize - 1
  } else {
    start = Number.parseInt(match[1], 10)
    end = match[2] ? Math.min(Number.parseInt(match[2], 10), totalSize - 1) : totalSize - 1
  }
  if (Number.isNaN(start) || Number.isNaN(end) || start < 0 || start >= totalSize || end < start) {
    return null
  }
  return { start, end }
}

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
  ...extraArgs: string[]
): Promise<RemoteResult> {
  return collectRemote(spawnRemote(target, [action, root, requestedPath, ...extraArgs]), REMOTE_TIMEOUT_MS)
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
  truncated: boolean,
  mtimeMs?: number
): HeadersInit {
  const headers: Record<string, string> = {
    'Content-Type': contentType,
    'Content-Length': String(contentLength),
    'Content-Disposition': inlineFileNameHeader(name),
    'Cache-Control': 'no-store',
    'X-Content-Type-Options': 'nosniff',
    'X-Agentboard-Preview-Truncated': truncated ? 'true' : 'false',
  }
  if (mtimeMs !== undefined && Number.isFinite(mtimeMs)) {
    headers['X-Agentboard-File-Mtime-Ms'] = String(mtimeMs)
  }
  return headers
}

type FolderConflictPolicy = 'fail' | 'existOk' | 'rename'
type UploadConflictPolicy = 'fail' | 'rename'

const MAX_RENAME_ATTEMPTS = 1000

function parseFolderConflict(value: unknown): FolderConflictPolicy {
  if (value === undefined || value === 'fail') return 'fail'
  if (value === 'existOk' || value === 'rename') return value
  throw new FileManagerError('invalid_request', 'Invalid conflict policy', 400)
}

function parseUploadConflict(value: unknown): UploadConflictPolicy {
  if (value === undefined || value === '' || value === 'fail') return 'fail'
  if (value === 'rename') return value
  throw new FileManagerError('invalid_request', 'Invalid conflict policy', 400)
}

function truncateUtf8(value: string, maxBytes: number): string {
  if (Buffer.byteLength(value, 'utf8') <= maxBytes) return value
  let out = ''
  let used = 0
  for (const ch of value) {
    const bytes = Buffer.byteLength(ch, 'utf8')
    if (used + bytes > maxBytes) break
    out += ch
    used += bytes
  }
  return out
}

function uniqueConflictName(name: string, isDirectory: boolean, attempt: number): string {
  const dot = isDirectory ? -1 : name.lastIndexOf('.')
  const stem = dot > 0 ? name.slice(0, dot) : name
  const ext = dot > 0 ? name.slice(dot) : ''
  const suffix = `-${attempt + 1}`
  const maxStemBytes = Math.max(1, 255 - Buffer.byteLength(suffix, 'utf8') - Buffer.byteLength(ext, 'utf8'))
  return `${truncateUtf8(stem, maxStemBytes)}${suffix}${ext}`
}

async function localParentDir(target: FileTarget, requestedPath: string, name: string): Promise<string> {
  const resolved = await localExisting(target.root, requestedPath)
  if (!validName(name)) throw new FileManagerError('invalid_request', 'Invalid file name', 400)
  const stats = await fs.stat(resolved.path)
  if (!stats.isDirectory()) throw new FileManagerError('not_found', 'Path is not a directory', 404)
  return resolved.path
}

async function localChildPath(target: FileTarget, requestedPath: string, name: string): Promise<string> {
  return path.join(await localParentDir(target, requestedPath, name), name)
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
  expectedBytes: number | null,
  onConflict: UploadConflictPolicy = 'fail'
): Promise<{ name: string; path: string }> {
  const parentDir = await localParentDir(target, requestedPath, name)
  let chosenName = ''
  let destination = ''
  const maxAttempts = onConflict === 'rename' ? MAX_RENAME_ATTEMPTS : 1
  // Claim the name exclusively first so an existing item is never overwritten.
  for (let attempt = 0; attempt < maxAttempts; attempt++) {
    const candidate = attempt === 0 ? name : uniqueConflictName(name, false, attempt)
    const candidatePath = path.join(parentDir, candidate)
    try {
      await (await fs.open(candidatePath, 'wx')).close()
      chosenName = candidate
      destination = candidatePath
      break
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === 'EEXIST') {
        if (onConflict !== 'rename') {
          throw new FileManagerError('conflict', 'A file or folder with that name already exists', 409)
        }
        continue
      }
      throw error
    }
  }
  if (!destination) {
    throw new FileManagerError('conflict', 'A file or folder with that name already exists', 409)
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
    return { name: chosenName, path: destination }
  } catch (error) {
    try { await writer.end() } catch {}
    await fs.rm(destination, { force: true })
    throw error
  }
}

async function localMkdir(
  target: FileTarget,
  requestedPath: string,
  name: string,
  onConflict: FolderConflictPolicy = 'fail'
): Promise<{ created: boolean; name: string; path: string }> {
  const parentDir = await localParentDir(target, requestedPath, name)
  if (onConflict === 'rename') {
    for (let attempt = 0; attempt < MAX_RENAME_ATTEMPTS; attempt++) {
      const candidate = attempt === 0 ? name : uniqueConflictName(name, true, attempt)
      const candidatePath = path.join(parentDir, candidate)
      try {
        await fs.mkdir(candidatePath)
        return { created: true, name: candidate, path: candidatePath }
      } catch (error) {
        if ((error as NodeJS.ErrnoException).code === 'EEXIST') continue
        throw error
      }
    }
    throw new FileManagerError('conflict', 'A file or folder with that name already exists', 409)
  }
  const destination = path.join(parentDir, name)
  try {
    await fs.mkdir(destination)
    return { created: true, name, path: destination }
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'EEXIST') {
      if (onConflict === 'existOk') {
        const stats = await fs.stat(destination).catch(() => null)
        if (stats?.isDirectory()) return { created: false, name, path: destination }
      }
      throw new FileManagerError('conflict', 'A file or folder with that name already exists', 409)
    }
    throw error
  }
}

async function localMutation(
  target: FileTarget,
  action: 'rename' | 'delete',
  requestedPath: string,
  name?: string
): Promise<void> {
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
      const body = await c.req.json<{
        sessionId?: string
        systemUser?: string
        path?: string
        name?: string
        onConflict?: unknown
      }>()
      const target = resolveTarget(body.sessionId ?? '', body.systemUser ?? '')
      const requestedPath = body.path?.trim() || target.root
      const name = body.name?.trim() || ''
      const onConflict = parseFolderConflict(body.onConflict)
      const result = target.remote
        ? parseRemoteJson<{ ok: true; created?: boolean; name: string; path: string }>(
          await runRemote(target.remote, 'mkdir', target.root, requestedPath, name, onConflict)
        )
        : await localMkdir(target, requestedPath, name, onConflict)
      return c.json({ ok: true, name: result.name, path: result.path }, result.created === false ? 200 : 201)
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
    expectedBytes: number | null,
    onConflict: UploadConflictPolicy = 'fail'
  ): Promise<string> => {
    if (target.remote) {
      const args = ['upload', target.root, requestedPath, name, String(expectedBytes ?? -1), onConflict]
      const result = parseRemoteJson<{ name?: string }>(
        await collectRemote(spawnRemote(target.remote, args, body ?? undefined))
      )
      return result.name || name
    }
    return (await localUpload(target, requestedPath, name, body, expectedBytes, onConflict)).name
  }

  // The raw request body is the file; metadata rides in the query string so
  // the body can be streamed to its destination without buffering.
  app.post('/api/files/upload', async (c) => {
    try {
      const target = resolveTarget(c.req.query('sessionId') ?? '', c.req.query('systemUser') ?? '')
      const requestedPath = c.req.query('path')?.trim() || target.root
      const name = c.req.query('name') ?? ''
      const onConflict = parseUploadConflict(c.req.query('onConflict'))
      const declaredLength = c.req.header('content-length')
      const expectedBytes = declaredLength && /^\d+$/.test(declaredLength) ? Number(declaredLength) : null
      const savedName = await writeUpload(target, requestedPath, name, c.req.raw.body, expectedBytes, onConflict)
      return c.json({ ok: true, name: savedName }, 201)
    } catch (error) {
      return respondError(c, error)
    }
  })

  const describeStagingFailure = (error: unknown) => {
    const managed = error instanceof FileManagerError ? error : null
    return managed
      ? { error: managed.code, message: managed.message }
      : { error: 'internal_error', message: 'File operation failed' }
  }

  const stagingStore = dependencies.staging
  const staged = stagingStore ? new StagedUploads(stagingStore, describeStagingFailure) : null
  const stagedDownloads = stagingStore?.put && stagingStore?.presignGet
    ? new StagedDownloads(
      {
        put: (key, stream, options) => stagingStore.put!(key, stream, options),
        presignGet: (key, expiresInSeconds, contentDisposition) =>
          stagingStore.presignGet!(key, expiresInSeconds, contentDisposition),
        remove: (key) => stagingStore.remove(key),
      },
      describeStagingFailure
    )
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
      const onConflict = parseUploadConflict(body.onConflict)
      const size = body.size
      if (typeof size !== 'number' || !Number.isSafeInteger(size) || size < 0) {
        throw new FileManagerError('invalid_request', 'Invalid upload size', 400)
      }
      if (!validName(name)) throw new FileManagerError('invalid_request', 'Invalid file name', 400)
      if (!staged || size < STAGED_UPLOAD_MIN_BYTES || size > STAGED_UPLOAD_MAX_BYTES) {
        return c.json({ mode: 'direct' })
      }
      // Refuse a taken name before the browser spends minutes sending the file.
      if (!target.remote && onConflict !== 'rename') {
        const destination = await localChildPath(target, requestedPath, name)
        if (await fs.lstat(destination).then(() => true, () => false)) {
          throw new FileManagerError('conflict', 'A file or folder with that name already exists', 409)
        }
      }
      const issued = staged.issue({ sessionId, systemUser, path: requestedPath, name, size, onConflict })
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
        writeUpload(target, destination.path, destination.name, stream, size, destination.onConflict ?? 'fail'))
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
        const info = parseRemoteJson<{ path: string; name: string; type?: 'file' | 'directory'; mtimeMs?: number }>(
          await runRemote(target.remote, 'resolve', target.root, requestedPath)
        )
        const headers: Record<string, string> =
          typeof info.mtimeMs === 'number' && Number.isFinite(info.mtimeMs)
            ? { 'X-Agentboard-File-Mtime-Ms': String(info.mtimeMs) }
            : {}
        return c.json({ path: info.path, name: info.name, type: info.type ?? 'file' }, 200, headers)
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
      const headers: Record<string, string> =
        stats.isFile() && Number.isFinite(stats.mtimeMs)
          ? { 'X-Agentboard-File-Mtime-Ms': String(stats.mtimeMs) }
          : {}
      return c.json(
        {
          path: resolved.path,
          name: path.basename(resolved.path),
          type: stats.isDirectory() ? 'directory' : 'file',
        },
        200,
        headers
      )
    } catch (error) {
      return respondError(c, error)
    }
  })

  // Large downloads stage through object storage: the server uploads the file to
  // the bucket and hands the browser a presigned GET URL so downloads skip the slow tunnel.
  app.post('/api/files/download-ticket', async (c) => {
    try {
      const body = await c.req.json<Record<string, unknown>>().catch(() => ({} as Record<string, unknown>))
      const sessionId = typeof body.sessionId === 'string' ? body.sessionId : ''
      const systemUser = typeof body.systemUser === 'string' ? body.systemUser : ''
      const target = resolveTarget(sessionId, systemUser)
      const requestedPath = typeof body.path === 'string' ? body.path.trim() : ''

      if (target.remote) {
        const remote = target.remote
        const info = parseRemoteJson<{ name: string; size: number }>(
          await runRemote(remote, 'stat', target.root, requestedPath)
        )
        if (!stagedDownloads || info.size < STAGED_DOWNLOAD_MIN_BYTES || info.size > STAGED_DOWNLOAD_MAX_BYTES) {
          return c.json({ mode: 'direct' })
        }
        const started = stagedDownloads.start(
          {
            name: info.name,
            size: info.size,
            contentDisposition: fileNameHeader(info.name),
            contentType: 'application/octet-stream',
          },
          () => {
            const proc = spawnRemote(remote, ['read', target.root, requestedPath])
            const stderrPromise = new Response(proc.stderr).text()
            return {
              stream: proc.stdout,
              verify: async () => {
                const exitCode = await proc.exited
                if (exitCode !== 0) {
                  const message = (await stderrPromise).trim()
                  throw new FileManagerError('internal_error', message || 'Remote read failed', 500)
                }
              },
              abort: () => {
                try { proc.kill() } catch {}
              },
            }
          }
        )
        return c.json({ mode: 'staged', ...started }, 201)
      }

      const resolved = await localExisting(target.root, requestedPath)
      const stats = await fs.stat(resolved.path)
      if (!stats.isFile()) throw new FileManagerError('not_found', 'Path is not a file', 404)
      if (!stagedDownloads || stats.size < STAGED_DOWNLOAD_MIN_BYTES || stats.size > STAGED_DOWNLOAD_MAX_BYTES) {
        return c.json({ mode: 'direct' })
      }
      const name = path.basename(resolved.path)
      const size = stats.size
      const started = stagedDownloads.start(
        {
          name,
          size,
          contentDisposition: fileNameHeader(name),
          contentType: 'application/octet-stream',
        },
        () => ({
          stream: Bun.file(resolved.path).slice(0, size).stream(),
        })
      )
      return c.json({ mode: 'staged', ...started }, 201)
    } catch (error) {
      return respondError(c, error)
    }
  })

  app.get('/api/files/download-status', (c) => {
    const status = stagedDownloads?.status(c.req.query('ticket') ?? '')
    if (!status) return c.json({ error: 'not_found', message: 'Download expired' }, 404)
    return c.json(status)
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
      return new Response(fileBody(resolved.path, 0, stats.size), {
        headers: {
          'Content-Type': Bun.file(resolved.path).type || 'application/octet-stream',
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
        : descriptor.kind === 'office'
          ? MAX_OFFICE_PREVIEW_BYTES
          : MAX_BINARY_PREVIEW_BYTES

      if (target.remote) {
        const info = parseRemoteJson<{ name: string; size: number; mtimeMs?: number }>(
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
            info.size > previewLimit,
            info.mtimeMs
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
      return new Response(fileBody(resolved.path, 0, contentLength), {
        headers: previewHeaders(
          path.basename(resolved.path),
          descriptor.contentType,
          contentLength,
          stats.size > previewLimit,
          stats.mtimeMs
        ),
      })
    } catch (error) {
      return respondError(c, error)
    }
  })

  app.put('/api/files/content', async (c) => {
    try {
      const body = await c.req.json().catch(() => null) as {
        sessionId?: unknown
        systemUser?: unknown
        path?: unknown
        content?: unknown
        expectedMtimeMs?: unknown
        force?: unknown
      } | null
      if (!body || typeof body !== 'object') {
        throw new FileManagerError('invalid_request', 'Invalid request body', 400)
      }
      const sessionId = typeof body.sessionId === 'string' ? body.sessionId : ''
      const systemUser = typeof body.systemUser === 'string' ? body.systemUser : ''
      const requestedPath = typeof body.path === 'string' ? body.path.trim() : ''
      if (!requestedPath) {
        throw new FileManagerError('invalid_request', 'File path is required', 400)
      }
      if (typeof body.content !== 'string') {
        throw new FileManagerError('invalid_request', 'File content must be a string', 400)
      }
      const contentBytes = Buffer.byteLength(body.content, 'utf8')
      if (contentBytes > MAX_TEXT_PREVIEW_BYTES) {
        throw new FileManagerError('too_large', 'File content exceeds editable size limit', 413)
      }
      const expectedMtimeMs =
        typeof body.expectedMtimeMs === 'number' && Number.isFinite(body.expectedMtimeMs)
          ? body.expectedMtimeMs
          : undefined
      const force = body.force === true

      const target = resolveTarget(sessionId, systemUser)
      if (target.remote) {
        const proc = spawnRemote(
          target.remote,
          [
            'write_content',
            target.root,
            requestedPath,
            expectedMtimeMs !== undefined ? String(expectedMtimeMs) : '',
            force ? '1' : '0',
          ],
          new Blob([body.content]).stream()
        )
        const result = await collectRemote(proc, REMOTE_TIMEOUT_MS)
        const text = new TextDecoder().decode(result.stdout)
        let parsed: Record<string, unknown> | null = null
        try {
          parsed = JSON.parse(text) as Record<string, unknown>
        } catch {
          parsed = null
        }
        if (parsed?.error === 'conflict') {
          return c.json(parsed, 409)
        }
        const payload = parseRemoteJson<{ ok: boolean; path: string; mtimeMs: number; size: number }>(result)
        return c.json(payload)
      }

      const canonicalRoot = await fs.realpath(target.root)
      const rootPrefix = canonicalRoot.endsWith(path.sep) ? canonicalRoot : `${canonicalRoot}${path.sep}`
      const expandedRequested = requestedPath === '~'
        ? os.homedir()
        : requestedPath.startsWith(`~${path.sep}`)
          ? path.join(os.homedir(), requestedPath.slice(2))
          : requestedPath
      const lexicalAbsolute = path.resolve(canonicalRoot, expandedRequested)
      if (lexicalAbsolute !== canonicalRoot && !lexicalAbsolute.startsWith(rootPrefix)) {
        throw new FileManagerError('forbidden', 'Path is outside session root', 403)
      }

      const resolved = await localExisting(target.root, requestedPath)
      if (resolved.path !== resolved.root && !resolved.path.startsWith(rootPrefix)) {
        throw new FileManagerError('forbidden', 'Path is outside session root', 403)
      }
      const stats = await fs.stat(resolved.path)
      if (!stats.isFile()) {
        throw new FileManagerError('not_found', 'Path is not a file', 404)
      }

      if (expectedMtimeMs !== undefined && !force && Math.abs(stats.mtimeMs - expectedMtimeMs) > 1) {
        const diskBytes = await Bun.file(resolved.path).slice(0, MAX_TEXT_PREVIEW_BYTES).arrayBuffer()
        const diskContent = new TextDecoder('utf-8', { fatal: false }).decode(diskBytes)
        return c.json(
          {
            error: 'conflict',
            message: 'File was modified on disk since it was loaded',
            diskMtimeMs: stats.mtimeMs,
            diskContent,
          },
          409
        )
      }

      const tmpName = `.agentboard-edit-${process.pid}-${Date.now()}-${Math.random().toString(36).slice(2, 8)}.tmp`
      const tmpPath = path.join(path.dirname(resolved.path), tmpName)
      try {
        await fs.writeFile(tmpPath, body.content, { encoding: 'utf8', mode: stats.mode & 0o777 })
        await fs.rename(tmpPath, resolved.path)
      } catch (err) {
        await fs.rm(tmpPath, { force: true }).catch(() => {})
        throw err
      }
      const nextStats = await fs.stat(resolved.path)
      return c.json({
        ok: true,
        path: resolved.path,
        mtimeMs: nextStats.mtimeMs,
        size: nextStats.size,
      })
    } catch (error) {
      return respondError(c, error)
    }
  })

  app.put('/api/files/binary', async (c) => {
    try {
      const sessionId = c.req.query('sessionId') ?? ''
      const systemUser = c.req.query('systemUser') ?? ''
      const requestedPath = c.req.query('path')?.trim() || ''
      if (!requestedPath) {
        throw new FileManagerError('invalid_request', 'File path is required', 400)
      }
      const rawExpected = c.req.query('expectedMtimeMs')
      const parsedExpected = rawExpected !== undefined && rawExpected !== '' ? Number(rawExpected) : undefined
      const expectedMtimeMs = parsedExpected !== undefined && Number.isFinite(parsedExpected)
        ? parsedExpected
        : undefined
      const forceParam = c.req.query('force')
      const force = forceParam === '1' || forceParam === 'true'
      const declaredLength = c.req.header('content-length')
      if (declaredLength && /^\d+$/.test(declaredLength) && Number(declaredLength) > MAX_OFFICE_PREVIEW_BYTES) {
        throw new FileManagerError('too_large', 'File content exceeds editable size limit', 413)
      }

      const target = resolveTarget(sessionId, systemUser)
      const bytes = new Uint8Array(await c.req.arrayBuffer())
      if (bytes.byteLength > MAX_OFFICE_PREVIEW_BYTES) {
        throw new FileManagerError('too_large', 'File content exceeds editable size limit', 413)
      }

      if (target.remote) {
        const proc = spawnRemote(
          target.remote,
          [
            'write_binary',
            target.root,
            requestedPath,
            expectedMtimeMs !== undefined ? String(expectedMtimeMs) : '',
            force ? '1' : '0',
          ],
          new Blob([bytes]).stream()
        )
        const result = await collectRemote(proc, REMOTE_TIMEOUT_MS)
        const text = new TextDecoder().decode(result.stdout)
        let parsed: Record<string, unknown> | null = null
        try {
          parsed = JSON.parse(text) as Record<string, unknown>
        } catch {
          parsed = null
        }
        if (parsed?.error === 'conflict') {
          return c.json(parsed, 409)
        }
        const payload = parseRemoteJson<{ ok: boolean; path: string; mtimeMs: number; size: number }>(result)
        return c.json(payload)
      }

      const canonicalRoot = await fs.realpath(target.root)
      const rootPrefix = canonicalRoot.endsWith(path.sep) ? canonicalRoot : `${canonicalRoot}${path.sep}`
      const expandedRequested = requestedPath === '~'
        ? os.homedir()
        : requestedPath.startsWith(`~${path.sep}`)
          ? path.join(os.homedir(), requestedPath.slice(2))
          : requestedPath
      const lexicalAbsolute = path.resolve(canonicalRoot, expandedRequested)
      if (lexicalAbsolute !== canonicalRoot && !lexicalAbsolute.startsWith(rootPrefix)) {
        throw new FileManagerError('forbidden', 'Path is outside session root', 403)
      }

      const resolved = await localExisting(target.root, requestedPath)
      if (resolved.path !== resolved.root && !resolved.path.startsWith(rootPrefix)) {
        throw new FileManagerError('forbidden', 'Path is outside session root', 403)
      }
      const stats = await fs.stat(resolved.path)
      if (!stats.isFile()) {
        throw new FileManagerError('not_found', 'Path is not a file', 404)
      }

      if (expectedMtimeMs !== undefined && !force && Math.abs(stats.mtimeMs - expectedMtimeMs) > 1) {
        return c.json(
          {
            error: 'conflict',
            message: 'File was modified on disk since it was loaded',
            diskMtimeMs: stats.mtimeMs,
          },
          409
        )
      }

      const tmpName = `.agentboard-edit-${process.pid}-${Date.now()}-${Math.random().toString(36).slice(2, 8)}.tmp`
      const tmpPath = path.join(path.dirname(resolved.path), tmpName)
      try {
        await fs.writeFile(tmpPath, bytes, { mode: stats.mode & 0o777 })
        await fs.rename(tmpPath, resolved.path)
      } catch (err) {
        await fs.rm(tmpPath, { force: true }).catch(() => {})
        throw err
      }
      const nextStats = await fs.stat(resolved.path)
      return c.json({
        ok: true,
        path: resolved.path,
        mtimeMs: nextStats.mtimeMs,
        size: nextStats.size,
      })
    } catch (error) {
      return respondError(c, error)
    }
  })

  // Serves HTML files and their relative assets (CSS, JS, images, fonts, video,
  // audio, linked pages) from a path-based URL so relative navigation and media
  // playback work natively inside the preview iframe.
  app.get('/api/files/render/:sessionSeg/:userSeg/*', async (c) => {
    try {
      const sessionSeg = c.req.param('sessionSeg') ?? ''
      const userSeg = c.req.param('userSeg') ?? ''
      if (!sessionSeg.startsWith('session=') || !userSeg.startsWith('user=')) {
        throw new FileManagerError('invalid_request', 'Invalid render target', 400)
      }
      const sessionId = decodeURIComponent(sessionSeg.slice('session='.length))
      const systemUser = decodeURIComponent(userSeg.slice('user='.length))
      const target = resolveTarget(sessionId, systemUser)

      const pathname = new URL(c.req.url).pathname
      const parts = pathname.split('/')
      // ['', 'api', 'files', 'render', sessionSeg, userSeg, ...pathSegments]
      const rawPathSegments = parts.slice(6)
      if (rawPathSegments.length === 0) {
        throw new FileManagerError('invalid_request', 'Missing file path', 400)
      }
      const decodedSegments = rawPathSegments
        .filter((segment) => segment.length > 0)
        .map((segment) => decodeURIComponent(segment))
      if (decodedSegments.length === 0) {
        throw new FileManagerError('invalid_request', 'Missing file path', 400)
      }
      const requestedPath = `/${decodedSegments.join('/')}`

      if (target.remote) {
        const info = parseRemoteJson<{ name: string; size: number; mtimeMs?: number }>(
          await runRemote(target.remote, 'stat', target.root, requestedPath)
        )
        const contentType = renderContentType(info.name) ?? 'application/octet-stream'
        const rangeHeader = c.req.header('range')
        const mtimeHeaders: Record<string, string> =
          info.mtimeMs !== undefined && Number.isFinite(info.mtimeMs)
            ? { 'X-Agentboard-File-Mtime-Ms': String(info.mtimeMs) }
            : {}
        if (rangeHeader) {
          const parsedRange = parseByteRange(rangeHeader, info.size)
          if (!parsedRange) {
            return new Response(null, {
              status: 416,
              headers: { 'Content-Range': `bytes */${info.size}` },
            })
          }
          const chunkLength = parsedRange.end - parsedRange.start + 1
          const proc = spawnRemote(target.remote, [
            'read_range',
            target.root,
            requestedPath,
            String(parsedRange.start),
            String(chunkLength),
          ])
          void new Response(proc.stderr).text()
          c.req.raw.signal.addEventListener('abort', () => { try { proc.kill() } catch {} })
          return new Response(proc.stdout, {
            status: 206,
            headers: {
              'Content-Type': contentType,
              'Content-Length': String(chunkLength),
              'Content-Range': `bytes ${parsedRange.start}-${parsedRange.end}/${info.size}`,
              'Accept-Ranges': 'bytes',
              'Content-Disposition': inlineFileNameHeader(info.name),
              'Cache-Control': 'no-store',
              'X-Content-Type-Options': 'nosniff',
              ...mtimeHeaders,
            },
          })
        }
        const proc = spawnRemote(target.remote, ['read', target.root, requestedPath])
        void new Response(proc.stderr).text()
        c.req.raw.signal.addEventListener('abort', () => { try { proc.kill() } catch {} })
        return new Response(proc.stdout, {
          headers: {
            'Content-Type': contentType,
            'Content-Length': String(info.size),
            'Accept-Ranges': 'bytes',
            'Content-Disposition': inlineFileNameHeader(info.name),
            'Cache-Control': 'no-store',
            'X-Content-Type-Options': 'nosniff',
            ...mtimeHeaders,
          },
        })
      }

      let resolved = await localExisting(target.root, requestedPath)
      let stats = await fs.stat(resolved.path)
      if (stats.isDirectory()) {
        const indexPath = path.join(resolved.path, 'index.html')
        try {
          const indexStats = await fs.stat(indexPath)
          if (indexStats.isFile()) {
            resolved = { ...resolved, path: indexPath }
            stats = indexStats
          }
        } catch {
          // Fall through to not_found below.
        }
      }
      if (!stats.isFile()) throw new FileManagerError('not_found', 'Path is not a file', 404)

      const fileName = path.basename(resolved.path)
      const contentType = renderContentType(fileName) || Bun.file(resolved.path).type || 'application/octet-stream'
      const totalSize = stats.size
      const rangeHeader = c.req.header('range')
      const mtimeHeaders: Record<string, string> = Number.isFinite(stats.mtimeMs)
        ? { 'X-Agentboard-File-Mtime-Ms': String(stats.mtimeMs) }
        : {}

      if (rangeHeader) {
        const parsedRange = parseByteRange(rangeHeader, totalSize)
        if (!parsedRange) {
          return new Response(null, {
            status: 416,
            headers: { 'Content-Range': `bytes */${totalSize}` },
          })
        }
        const { start, end } = parsedRange
        const chunkLength = end - start + 1
        return new Response(fileBody(resolved.path, start, end + 1), {
          status: 206,
          headers: {
            'Content-Type': contentType,
            'Content-Length': String(chunkLength),
            'Content-Range': `bytes ${start}-${end}/${totalSize}`,
            'Accept-Ranges': 'bytes',
            'Content-Disposition': inlineFileNameHeader(fileName),
            'Cache-Control': 'no-store',
            'X-Content-Type-Options': 'nosniff',
            ...mtimeHeaders,
          },
        })
      }

      return new Response(fileBody(resolved.path, 0, totalSize), {
        headers: {
          'Content-Type': contentType,
          'Content-Length': String(totalSize),
          'Accept-Ranges': 'bytes',
          'Content-Disposition': inlineFileNameHeader(fileName),
          'Cache-Control': 'no-store',
          'X-Content-Type-Options': 'nosniff',
          ...mtimeHeaders,
        },
      })
    } catch (error) {
      return respondError(c, error)
    }
  })
}
