/**
 * Detects a local subprocess whose executable was replaced on disk after it
 * started (e.g. `agy` self-update renames the old binary to `agy.<n>.old` and
 * deletes it). Such a process keeps running from the deleted inode, but any
 * worker it forks from its own exe path fails with ENOENT, so callers recycle it.
 */
import fs from 'node:fs'

const DELETED_SUFFIX = ' (deleted)'

export function isProcessExecutableReplaced(
  pid: number,
  readlink: (path: string) => string = (p) => fs.readlinkSync(p)
): boolean {
  if (!Number.isInteger(pid) || pid <= 0) return false
  try {
    return readlink(`/proc/${pid}/exe`).endsWith(DELETED_SUFFIX)
  } catch {
    return false
  }
}
