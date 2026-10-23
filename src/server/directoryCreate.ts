// Creates a folder for the new-session directory browser, locally or for a routed system user.
import fs from 'node:fs/promises'
import path from 'node:path'
import type { DirectoryCreateResponse, DirectoryErrorResponse } from '@shared/types'
import { resolveProjectPath } from './paths'

export type DirectoryCreateResult = DirectoryCreateResponse | DirectoryErrorResponse

export function isValidDirectoryName(name: string): boolean {
  return Boolean(name) &&
    name !== '.' &&
    name !== '..' &&
    !name.includes('/') &&
    !name.includes('\\') &&
    !name.includes('\0') &&
    Buffer.byteLength(name, 'utf8') <= 255
}

export function directoryErrorStatus(error: DirectoryErrorResponse['error']): 400 | 403 | 404 | 409 | 500 {
  switch (error) {
    case 'invalid_path':
      return 400
    case 'forbidden':
      return 403
    case 'not_found':
      return 404
    case 'conflict':
      return 409
    default:
      return 500
  }
}

export async function createLocalDirectory(
  parentPath: string,
  name: string
): Promise<DirectoryCreateResult> {
  if (!isValidDirectoryName(name)) {
    return { error: 'invalid_path', message: 'Invalid folder name' }
  }
  const parent = resolveProjectPath(parentPath)
  const destination = path.join(parent, name)
  try {
    const stats = await fs.stat(parent)
    if (!stats.isDirectory()) {
      return { error: 'not_found', message: 'Path is not a directory' }
    }
    await fs.mkdir(destination)
    return { path: destination }
  } catch (error) {
    const code = (error as NodeJS.ErrnoException).code
    if (code === 'EEXIST') {
      return { error: 'conflict', message: 'A file or folder with that name already exists' }
    }
    if (code === 'ENOENT' || code === 'ENOTDIR') {
      return { error: 'not_found', message: 'Path does not exist' }
    }
    if (code === 'EACCES' || code === 'EPERM' || code === 'EROFS') {
      return { error: 'forbidden', message: 'Permission denied' }
    }
    return { error: 'internal_error', message: 'Unable to create folder' }
  }
}

// Runs as the routed system user over SSH; argv is [parent, name]. Like the
// remote listing, the parent must stay inside that user's home directory.
export const REMOTE_DIRECTORY_CREATE_SCRIPT = [
  'import errno, json, os, sys',
  'requested, name = sys.argv[1], sys.argv[2]',
  'try:',
  '    if not name or name in (".", "..") or "/" in name or "\\\\" in name or "\\0" in name or len(name.encode("utf-8")) > 255:',
  '        print(json.dumps({"error": "invalid_path", "message": "Invalid folder name"}))',
  '        sys.exit(0)',
  '    home = os.path.realpath(os.path.expanduser("~"))',
  '    parent = os.path.realpath(os.path.expanduser(requested))',
  '    try:',
  '        within_home = os.path.commonpath([home, parent]) == home',
  '    except ValueError:',
  '        within_home = False',
  '    if not within_home:',
  '        print(json.dumps({"error": "forbidden", "message": "Path must stay within your home directory"}))',
  '        sys.exit(0)',
  '    if not os.path.isdir(parent):',
  '        raise NotADirectoryError(parent)',
  '    destination = os.path.join(parent, name)',
  '    os.mkdir(destination)',
  '    print(json.dumps({"path": destination}))',
  'except FileExistsError:',
  '    print(json.dumps({"error": "conflict", "message": "A file or folder with that name already exists"}))',
  'except (FileNotFoundError, NotADirectoryError):',
  '    print(json.dumps({"error": "not_found", "message": "Path does not exist"}))',
  'except PermissionError:',
  '    print(json.dumps({"error": "forbidden", "message": "Permission denied"}))',
  'except OSError as error:',
  '    if error.errno == errno.EROFS:',
  '        print(json.dumps({"error": "forbidden", "message": "Permission denied"}))',
  '    else:',
  '        print(json.dumps({"error": "internal_error", "message": "Unable to create folder"}))',
].join('\n')
