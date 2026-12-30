/**
 * fileIcons.ts - Curated Material Icon Theme lookup for the docked explorer.
 * Only the icons named here are bundled (see fileIconUrls.ts); everything
 * else falls back to the generic file or folder icon.
 */

export const FILE_ICON_NAMES = [
  'file', 'typescript', 'typescript-def', 'react_ts', 'javascript', 'react', 'test-ts', 'test-js', 'test-jsx',
  'json', 'markdown', 'mdx', 'css', 'sass', 'less', 'html', 'python', 'python-misc', 'jupyter', 'go', 'go-mod',
  'rust', 'java', 'kotlin', 'c', 'h', 'cpp', 'hpp', 'csharp', 'ruby', 'php', 'swift', 'dart', 'lua', 'r',
  'console', 'powershell', 'yaml', 'toml', 'xml', 'svg', 'image', 'video', 'audio', 'font', 'pdf', 'word',
  'table', 'zip', 'document', 'log', 'database', 'lock', 'tune', 'settings', 'key', 'certificate', 'diff', 'git',
  'docker', 'nodejs', 'npm', 'bun', 'yarn', 'pnpm', 'tsconfig', 'readme', 'license', 'changelog', 'makefile',
  'cmake', 'vite', 'vitest', 'playwright', 'tailwindcss', 'postcss', 'prettier', 'eslint',
  'agent', 'claude', 'vue', 'svelte', 'graphql', 'proto', 'webassembly', 'terraform', 'prisma', 'zig',
  'elixir', 'haskell', 'scala', 'vim', 'exe',
] as const

export const FOLDER_ICON_NAMES = [
  'folder', 'folder-src', 'folder-node', 'folder-git', 'folder-github', 'folder-dist', 'folder-test',
  'folder-docs', 'folder-public', 'folder-lib', 'folder-scripts', 'folder-components', 'folder-config',
  'folder-vscode', 'folder-images', 'folder-hook', 'folder-utils', 'folder-server', 'folder-client',
  'folder-shared', 'folder-store', 'folder-i18n', 'folder-api', 'folder-typescript', 'folder-claude',
] as const

export type FileIconName = (typeof FILE_ICON_NAMES)[number]
export type FolderIconName = (typeof FOLDER_ICON_NAMES)[number]
export type IconName = FileIconName | FolderIconName | `${FolderIconName}-open`

// Keys are lower case. Whole file names win over extensions.
const FILE_NAMES: Record<string, FileIconName> = {
  'package.json': 'nodejs', 'package-lock.json': 'nodejs', '.nvmrc': 'nodejs', '.node-version': 'nodejs',
  '.npmrc': 'npm', '.npmignore': 'npm',
  'bun.lock': 'bun', 'bun.lockb': 'bun', 'bunfig.toml': 'bun',
  'yarn.lock': 'yarn', '.yarnrc': 'yarn', '.yarnrc.yml': 'yarn',
  'pnpm-lock.yaml': 'pnpm', 'pnpm-workspace.yaml': 'pnpm',
  'tsconfig.json': 'tsconfig', 'tsconfig.base.json': 'tsconfig', 'tsconfig.build.json': 'tsconfig',
  'tsconfig.app.json': 'tsconfig', 'tsconfig.node.json': 'tsconfig', 'jsconfig.json': 'tsconfig',
  dockerfile: 'docker', '.dockerignore': 'docker', 'docker-compose.yml': 'docker', 'docker-compose.yaml': 'docker',
  'compose.yml': 'docker', 'compose.yaml': 'docker',
  '.gitignore': 'git', '.gitattributes': 'git', '.gitmodules': 'git', '.gitkeep': 'git',
  readme: 'readme', 'readme.md': 'readme', 'readme.txt': 'readme',
  license: 'license', 'license.md': 'license', 'license.txt': 'license', copying: 'license',
  changelog: 'changelog', 'changelog.md': 'changelog',
  makefile: 'makefile', gnumakefile: 'makefile', 'cmakelists.txt': 'cmake',
  'go.mod': 'go-mod', 'go.sum': 'go-mod', 'go.work': 'go-mod',
  'requirements.txt': 'python-misc', 'pyproject.toml': 'python-misc', pipfile: 'python-misc',
  '.python-version': 'python-misc',
  '.env': 'tune', '.editorconfig': 'settings',
  '.prettierrc': 'prettier', '.prettierrc.json': 'prettier', '.prettierignore': 'prettier',
  'prettier.config.js': 'prettier',
  '.eslintrc': 'eslint', '.eslintrc.json': 'eslint', '.eslintrc.js': 'eslint', '.eslintignore': 'eslint',
  'eslint.config.js': 'eslint', 'eslint.config.mjs': 'eslint',
  'vite.config.ts': 'vite', 'vite.config.js': 'vite', 'vite.config.mts': 'vite',
  'vitest.config.ts': 'vitest', 'vitest.config.js': 'vitest',
  'playwright.config.ts': 'playwright', 'playwright.config.js': 'playwright',
  'tailwind.config.js': 'tailwindcss', 'tailwind.config.ts': 'tailwindcss', 'tailwind.config.cjs': 'tailwindcss',
  'tailwind.config.mjs': 'tailwindcss',
  'postcss.config.js': 'postcss', 'postcss.config.cjs': 'postcss', 'postcss.config.mjs': 'postcss',
  'agents.md': 'agent', 'claude.md': 'claude',
}

// Compound extensions ("test.ts") are listed alongside plain ones and tried first.
const FILE_EXTENSIONS: Record<string, FileIconName> = {
  ts: 'typescript', mts: 'typescript', cts: 'typescript', 'd.ts': 'typescript-def', 'd.mts': 'typescript-def',
  tsx: 'react_ts', js: 'javascript', mjs: 'javascript', cjs: 'javascript', jsx: 'react',
  'test.ts': 'test-ts', 'spec.ts': 'test-ts', 'test.js': 'test-js', 'spec.js': 'test-js', 'test.mjs': 'test-js',
  'test.tsx': 'test-jsx', 'spec.tsx': 'test-jsx', 'test.jsx': 'test-jsx', 'spec.jsx': 'test-jsx',
  json: 'json', jsonc: 'json', json5: 'json', jsonl: 'json',
  md: 'markdown', markdown: 'markdown', rst: 'markdown', mdx: 'mdx',
  css: 'css', scss: 'sass', sass: 'sass', less: 'less', html: 'html', htm: 'html',
  py: 'python', pyi: 'python', pyw: 'python', pyc: 'python-misc', ipynb: 'jupyter',
  go: 'go', rs: 'rust', java: 'java', kt: 'kotlin', kts: 'kotlin',
  c: 'c', h: 'h', cpp: 'cpp', cc: 'cpp', cxx: 'cpp', hpp: 'hpp', hh: 'hpp', cs: 'csharp',
  rb: 'ruby', php: 'php', swift: 'swift', dart: 'dart', lua: 'lua', r: 'r',
  sh: 'console', bash: 'console', zsh: 'console', fish: 'console', bat: 'console', cmd: 'console',
  ps1: 'powershell', psm1: 'powershell',
  yml: 'yaml', yaml: 'yaml', toml: 'toml', xml: 'xml', plist: 'xml', svg: 'svg',
  png: 'image', jpg: 'image', jpeg: 'image', gif: 'image', webp: 'image', ico: 'image', bmp: 'image',
  avif: 'image', tif: 'image', tiff: 'image', heic: 'image', heif: 'image', psd: 'image', icns: 'image',
  mp4: 'video', m4v: 'video', mov: 'video', webm: 'video', ogv: 'video', mkv: 'video', avi: 'video',
  mp3: 'audio', wav: 'audio', flac: 'audio', m4a: 'audio', ogg: 'audio', oga: 'audio', aac: 'audio', opus: 'audio',
  ttf: 'font', otf: 'font', woff: 'font', woff2: 'font', eot: 'font',
  pdf: 'pdf', doc: 'word', docx: 'word', dotx: 'word', rtf: 'word',
  csv: 'table', tsv: 'table', xls: 'table', xlsx: 'table', xlsm: 'table', ods: 'table',
  pptx: 'document', pptm: 'document', epub: 'document', xmind: 'document',
  zip: 'zip', gz: 'zip', tgz: 'zip', tar: 'zip', '7z': 'zip', rar: 'zip', bz2: 'zip', xz: 'zip', zst: 'zip',
  txt: 'document', log: 'log',
  sql: 'database', db: 'database', sqlite: 'database', sqlite3: 'database', parquet: 'database',
  lock: 'lock', env: 'tune', ini: 'settings', conf: 'settings', cfg: 'settings', properties: 'settings',
  pem: 'key', key: 'key', pub: 'key', asc: 'key', gpg: 'key', crt: 'certificate', cer: 'certificate',
  diff: 'diff', patch: 'git', dockerfile: 'docker',
  vue: 'vue', svelte: 'svelte', graphql: 'graphql', gql: 'graphql', proto: 'proto', wasm: 'webassembly',
  tf: 'terraform', prisma: 'prisma', zig: 'zig', ex: 'elixir', exs: 'elixir', hs: 'haskell',
  scala: 'scala', vim: 'vim', exe: 'exe',
}

const FOLDER_NAMES: Record<string, FolderIconName> = {
  src: 'folder-src', source: 'folder-src', sources: 'folder-src',
  node_modules: 'folder-node', '.git': 'folder-git', '.github': 'folder-github',
  dist: 'folder-dist', build: 'folder-dist', out: 'folder-dist', bin: 'folder-dist', release: 'folder-dist',
  test: 'folder-test', tests: 'folder-test', __tests__: 'folder-test', spec: 'folder-test', specs: 'folder-test',
  e2e: 'folder-test',
  docs: 'folder-docs', doc: 'folder-docs', public: 'folder-public', static: 'folder-public', www: 'folder-public',
  lib: 'folder-lib', libs: 'folder-lib', vendor: 'folder-lib', scripts: 'folder-scripts', script: 'folder-scripts',
  components: 'folder-components', config: 'folder-config', configs: 'folder-config', '.config': 'folder-config',
  '.vscode': 'folder-vscode',
  images: 'folder-images', image: 'folder-images', img: 'folder-images', icons: 'folder-images',
  assets: 'folder-images',
  hooks: 'folder-hook', utils: 'folder-utils', util: 'folder-utils', helpers: 'folder-utils',
  server: 'folder-server', backend: 'folder-server', client: 'folder-client', frontend: 'folder-client',
  shared: 'folder-shared', common: 'folder-shared', store: 'folder-store', stores: 'folder-store',
  i18n: 'folder-i18n', locales: 'folder-i18n', locale: 'folder-i18n', lang: 'folder-i18n', api: 'folder-api',
  types: 'folder-typescript', typings: 'folder-typescript', '@types': 'folder-typescript', '.claude': 'folder-claude',
}

function fileIconFor(name: string): FileIconName {
  const lower = name.toLowerCase()
  const byName = FILE_NAMES[lower]
  if (byName) return byName
  // "a.test.ts" tries "test.ts" before "ts"; a leading dot counts as a separator (".env" -> "env").
  const parts = lower.split('.')
  for (let start = 1; start < parts.length; start++) {
    const icon = FILE_EXTENSIONS[parts.slice(start).join('.')]
    if (icon) return icon
  }
  return 'file'
}

/** The Material icon for an entry; folders pick the open variant while expanded. */
export function iconFor(name: string, kind: 'file' | 'directory', open = false): IconName {
  if (kind === 'file') return fileIconFor(name)
  const folder = FOLDER_NAMES[name.toLowerCase()] ?? 'folder'
  return open ? `${folder}-open` : folder
}
