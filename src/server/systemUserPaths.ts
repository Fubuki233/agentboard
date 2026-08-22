import path from 'node:path'

export interface ResolvedSystemUserPath {
  home: string
  path: string
  withinHome: boolean
}

export const REMOTE_SYSTEM_USER_PATH_RESOLVE_SCRIPT = [
  'import json, os, sys',
  'home = os.path.realpath(os.path.expanduser("~"))',
  'resolved = os.path.realpath(os.path.expanduser(sys.argv[1]))',
  'try:',
  '    within_home = os.path.commonpath([home, resolved]) == home',
  'except ValueError:',
  '    within_home = False',
  'print(json.dumps({"home": home, "path": resolved, "withinHome": within_home}))',
].join('\n')

export function isPathWithinHome(home: string, candidate: string): boolean {
  if (!path.posix.isAbsolute(home) || !path.posix.isAbsolute(candidate)) {
    return false
  }
  const relative = path.posix.relative(home, candidate)
  return relative === '' || (
    relative !== '..' &&
    !relative.startsWith('../') &&
    !path.posix.isAbsolute(relative)
  )
}

export function parseResolvedSystemUserPath(
  output: string
): ResolvedSystemUserPath | null {
  try {
    const parsed = JSON.parse(output) as Partial<ResolvedSystemUserPath>
    if (
      typeof parsed.home !== 'string' ||
      typeof parsed.path !== 'string' ||
      typeof parsed.withinHome !== 'boolean'
    ) {
      return null
    }
    return {
      home: parsed.home,
      path: parsed.path,
      withinHome: parsed.withinHome,
    }
  } catch {
    return null
  }
}

export function buildRemoteDirectoryListScript(maxEntries: number): string {
  return [
    'import json, os, sys',
    'requested = sys.argv[1]',
    'try:',
    '    home = os.path.realpath(os.path.expanduser("~"))',
    '    resolved = os.path.realpath(os.path.expanduser(requested))',
    '    try:',
    '        within_home = os.path.commonpath([home, resolved]) == home',
    '    except ValueError:',
    '        within_home = False',
    '    if not within_home:',
    '        raise PermissionError(resolved)',
    '    if not os.path.isdir(resolved):',
    '        raise NotADirectoryError(resolved)',
    '    names = [name for name in os.listdir(resolved) if os.path.isdir(os.path.join(resolved, name))]',
    '    names.sort(key=lambda name: (not name.startswith("."), name.lower(), name))',
    `    truncated = len(names) > ${maxEntries}`,
    `    names = names[:${maxEntries}]`,
    '    parent = None if resolved == home else os.path.dirname(resolved)',
    '    print(json.dumps({"path": resolved, "parent": parent, "directories": [{"name": name, "path": os.path.join(resolved, name)} for name in names], "truncated": truncated}))',
    'except PermissionError:',
    '    print(json.dumps({"error": "forbidden", "message": "Path must stay within your home directory"}))',
    'except (FileNotFoundError, NotADirectoryError):',
    '    print(json.dumps({"error": "not_found", "message": "Path does not exist"}))',
    'except Exception:',
    '    print(json.dumps({"error": "internal_error", "message": "Unable to list directory"}))',
  ].join('\n')
}
