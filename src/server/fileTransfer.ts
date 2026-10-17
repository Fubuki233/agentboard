// Copy/move of file manager entries, locally and as a Python helper embedded in
// the remote (SSH) file script. Copies never overwrite: a free "<name> copy N"
// is picked instead. Moves refuse to overwrite and never move a session root.
import path from 'node:path'
import fs from 'node:fs/promises'

export type TransferMode = 'copy' | 'move'

export type TransferErrorCode = 'invalid_request' | 'forbidden' | 'not_found' | 'conflict'

export class TransferError extends Error {
  constructor(readonly code: TransferErrorCode, message: string) {
    super(message)
  }
}

export function copyName(name: string, isDirectory: boolean, attempt: number): string {
  const dot = isDirectory ? -1 : name.lastIndexOf('.')
  const stem = dot > 0 ? name.slice(0, dot) : name
  const ext = dot > 0 ? name.slice(dot) : ''
  return `${stem} copy${attempt > 1 ? ` ${attempt}` : ''}${ext}`
}

function isWithin(parent: string, candidate: string): boolean {
  const relative = path.relative(parent, candidate)
  return relative === '' || (!relative.startsWith('..') && !path.isAbsolute(relative))
}

async function exists(value: string): Promise<boolean> {
  try {
    await fs.lstat(value)
    return true
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return false
    throw error
  }
}

/**
 * Transfers one already-resolved entry. `source` is canonical up to its final
 * component (which may be a symlink); `targetDir` is a canonical directory.
 */
export async function transferLocal(
  mode: TransferMode,
  source: string,
  targetDir: string,
  sessionRoot: string
): Promise<string> {
  if (mode === 'move' && (source === sessionRoot || path.dirname(source) === source)) {
    throw new TransferError('forbidden', 'The session or filesystem root cannot be moved')
  }
  const stats = await fs.lstat(source)
  const isDirectory = stats.isDirectory()
  if (isDirectory && isWithin(source, targetDir)) {
    throw new TransferError('invalid_request', 'A folder cannot be placed inside itself')
  }
  const name = path.basename(source)

  if (mode === 'move') {
    if (path.dirname(source) === targetDir) return source
    const destination = path.join(targetDir, name)
    if (await exists(destination)) {
      throw new TransferError('conflict', 'A file or folder with that name already exists')
    }
    try {
      await fs.rename(source, destination)
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'EXDEV') throw error
      await fs.cp(source, destination, { recursive: true, errorOnExist: true, force: false, verbatimSymlinks: true })
      await fs.rm(source, { recursive: true })
    }
    return destination
  }

  let candidate = name
  for (let attempt = 1; await exists(path.join(targetDir, candidate)); attempt++) {
    candidate = copyName(name, isDirectory, attempt)
  }
  const destination = path.join(targetDir, candidate)
  await fs.cp(source, destination, { recursive: true, errorOnExist: true, force: false, verbatimSymlinks: true })
  return destination
}

// Expects `fail`, `protected` and `root` from the enclosing remote file script.
export const REMOTE_TRANSFER_PY = String.raw`
def copy_name(name, is_dir, attempt):
    dot = -1 if is_dir else name.rfind(".")
    stem, ext = (name[:dot], name[dot:]) if dot > 0 else (name, "")
    return stem + " copy" + ("" if attempt == 1 else " " + str(attempt)) + ext

def within(parent, candidate):
    try:
        return os.path.commonpath([parent, candidate]) == parent
    except ValueError:
        return False

def transfer(mode, source, target_dir):
    if not os.path.isdir(target_dir):
        fail("not_found", "Target is not a folder", 4)
    if mode == "move" and protected(source):
        fail("forbidden", "The session or filesystem root cannot be moved", 3)
    is_dir = os.path.isdir(source) and not os.path.islink(source)
    if is_dir and within(source, target_dir):
        fail("invalid_request", "A folder cannot be placed inside itself", 2)
    name = os.path.basename(source)
    if mode == "move":
        if os.path.dirname(source) == target_dir:
            return source
        destination = os.path.join(target_dir, name)
        if os.path.lexists(destination):
            fail("conflict", "A file or folder with that name already exists", 5)
        shutil.move(source, destination)
        return destination
    candidate, attempt = name, 0
    while os.path.lexists(os.path.join(target_dir, candidate)):
        attempt += 1
        candidate = copy_name(name, is_dir, attempt)
    destination = os.path.join(target_dir, candidate)
    if is_dir:
        shutil.copytree(source, destination, symlinks=True)
    else:
        shutil.copy2(source, destination, follow_symlinks=False)
    return destination
`
