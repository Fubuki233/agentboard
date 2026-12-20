export type FilePreviewKind = 'text' | 'image' | 'pdf' | 'unsupported'

export interface FilePreviewDescriptor {
  kind: FilePreviewKind
  contentType: string
}

const TEXT_EXTENSIONS = new Set([
  '.c', '.cc', '.cfg', '.conf', '.cpp', '.cs', '.css', '.csv', '.env', '.go',
  '.h', '.hpp', '.htm', '.html', '.ini', '.java', '.js', '.json', '.jsonl', '.jsx',
  '.kt', '.kts', '.less', '.log', '.lua', '.md', '.mdx', '.mjs', '.php',
  '.properties', '.py', '.rb', '.rs', '.scss', '.sh', '.sql', '.svelte', '.swift',
  '.markdown', '.mdown', '.mkd', '.toml', '.ts', '.tsx', '.txt', '.vue', '.xml',
  '.yaml', '.yml', '.zsh',
])

const MARKDOWN_EXTENSIONS = new Set(['.md', '.mdx', '.markdown', '.mdown', '.mkd'])
const HTML_EXTENSIONS = new Set(['.html', '.htm'])

const TEXT_FILE_NAMES = new Set([
  'dockerfile', 'gemfile', 'license', 'makefile', 'procfile', 'readme',
])

const IMAGE_CONTENT_TYPES: Record<string, string> = {
  '.avif': 'image/avif',
  '.bmp': 'image/bmp',
  '.gif': 'image/gif',
  '.ico': 'image/x-icon',
  '.jpeg': 'image/jpeg',
  '.jpg': 'image/jpeg',
  '.png': 'image/png',
  '.webp': 'image/webp',
}

const RENDER_CONTENT_TYPES: Record<string, string> = {
  ...IMAGE_CONTENT_TYPES,
  '.aac': 'audio/aac',
  '.cjs': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.eot': 'application/vnd.ms-fontobject',
  '.flac': 'audio/flac',
  '.htm': 'text/html; charset=utf-8',
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.m4a': 'audio/mp4',
  '.m4v': 'video/mp4',
  '.map': 'application/json; charset=utf-8',
  '.mjs': 'text/javascript; charset=utf-8',
  '.mov': 'video/quicktime',
  '.mp3': 'audio/mpeg',
  '.mp4': 'video/mp4',
  '.oga': 'audio/ogg',
  '.ogg': 'audio/ogg',
  '.ogv': 'video/ogg',
  '.opus': 'audio/opus',
  '.otf': 'font/otf',
  '.pdf': 'application/pdf',
  '.svg': 'image/svg+xml',
  '.ttf': 'font/ttf',
  '.txt': 'text/plain; charset=utf-8',
  '.vtt': 'text/vtt; charset=utf-8',
  '.wasm': 'application/wasm',
  '.wav': 'audio/wav',
  '.webm': 'video/webm',
  '.webmanifest': 'application/manifest+json; charset=utf-8',
  '.woff': 'font/woff',
  '.woff2': 'font/woff2',
  '.xml': 'application/xml; charset=utf-8',
}

function fileExtension(fileName: string): string {
  const baseName = fileName.split(/[\\/]/).at(-1)?.toLowerCase() ?? ''
  const dot = baseName.lastIndexOf('.')
  return dot > 0 ? baseName.slice(dot) : ''
}

export function isMarkdownFileName(fileName: string): boolean {
  return MARKDOWN_EXTENSIONS.has(fileExtension(fileName))
}

export function isHtmlFileName(fileName: string): boolean {
  return HTML_EXTENSIONS.has(fileExtension(fileName))
}

export function renderContentType(fileName: string): string | null {
  return RENDER_CONTENT_TYPES[fileExtension(fileName)] ?? null
}

export function describeFilePreview(fileName: string): FilePreviewDescriptor {
  const baseName = fileName.split(/[\\/]/).at(-1)?.toLowerCase() ?? ''
  const extension = fileExtension(baseName)
  const imageContentType = IMAGE_CONTENT_TYPES[extension]
  if (imageContentType) return { kind: 'image', contentType: imageContentType }
  if (extension === '.pdf') return { kind: 'pdf', contentType: 'application/pdf' }
  if (TEXT_EXTENSIONS.has(extension) || TEXT_FILE_NAMES.has(baseName)) {
    // Always return text/plain, including for HTML/XML, so previewing source
    // cannot execute active content in Agentboard's origin.
    return { kind: 'text', contentType: 'text/plain; charset=utf-8' }
  }
  return { kind: 'unsupported', contentType: 'application/octet-stream' }
}
