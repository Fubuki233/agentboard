export type FilePreviewKind = 'text' | 'image' | 'pdf' | 'video' | 'audio' | 'office' | 'unsupported'

export type OfficeViewerRoute =
  | 'pdf'
  | 'word'
  | 'excel'
  | 'ppt'
  | 'epub'
  | 'psd'
  | 'xmind'
  | 'parquet'
  | 'font'
  | 'svg'
  | 'image'
  | 'icns'

export interface FilePreviewDescriptor {
  kind: FilePreviewKind
  contentType: string
  officeRoute?: OfficeViewerRoute
  officeEditable?: boolean
}

const TEXT_EXTENSIONS = new Set([
  '.c', '.cc', '.cfg', '.conf', '.cpp', '.cs', '.css', '.csv', '.env', '.go',
  '.h', '.hpp', '.htm', '.html', '.ini', '.java', '.js', '.json', '.jsonl', '.jsx',
  '.kt', '.kts', '.less', '.log', '.lua', '.md', '.mdx', '.mjs', '.php',
  '.properties', '.py', '.rb', '.rs', '.scss', '.sh', '.sql', '.svelte', '.svg',
  '.swift', '.markdown', '.mdown', '.mkd', '.toml', '.ts', '.tsv', '.tsx', '.txt',
  '.vue', '.xml', '.yaml', '.yml', '.zsh',
])

const MARKDOWN_EXTENSIONS = new Set(['.md', '.mdx', '.markdown', '.mdown', '.mkd'])
const HTML_EXTENSIONS = new Set(['.html', '.htm'])
const SVG_EXTENSIONS = new Set(['.svg'])
const SPREADSHEET_TEXT_EXTENSIONS = new Set(['.csv', '.tsv'])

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

const VIDEO_CONTENT_TYPES: Record<string, string> = {
  '.m4v': 'video/mp4',
  '.mov': 'video/quicktime',
  '.mp4': 'video/mp4',
  '.ogv': 'video/ogg',
  '.webm': 'video/webm',
}

const AUDIO_CONTENT_TYPES: Record<string, string> = {
  '.aac': 'audio/aac',
  '.flac': 'audio/flac',
  '.m4a': 'audio/mp4',
  '.mp3': 'audio/mpeg',
  '.oga': 'audio/ogg',
  '.ogg': 'audio/ogg',
  '.opus': 'audio/opus',
  '.wav': 'audio/wav',
}

interface OfficeFormatSpec {
  contentType: string
  officeRoute: OfficeViewerRoute
  officeEditable: boolean
}

const OFFICE_FORMATS: Record<string, OfficeFormatSpec> = {
  '.docx': {
    contentType: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
    officeRoute: 'word',
    officeEditable: true,
  },
  '.dotx': {
    contentType: 'application/vnd.openxmlformats-officedocument.wordprocessingml.template',
    officeRoute: 'word',
    officeEditable: true,
  },
  '.xlsx': {
    contentType: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
    officeRoute: 'excel',
    officeEditable: true,
  },
  '.xlsm': {
    contentType: 'application/vnd.ms-excel.sheet.macroEnabled.12',
    officeRoute: 'excel',
    officeEditable: true,
  },
  '.xls': {
    contentType: 'application/vnd.ms-excel',
    officeRoute: 'excel',
    officeEditable: true,
  },
  '.ods': {
    contentType: 'application/vnd.oasis.opendocument.spreadsheet',
    officeRoute: 'excel',
    officeEditable: true,
  },
  '.pptx': {
    contentType: 'application/vnd.openxmlformats-officedocument.presentationml.presentation',
    officeRoute: 'ppt',
    officeEditable: false,
  },
  '.pptm': {
    contentType: 'application/vnd.ms-powerpoint.presentation.macroEnabled.12',
    officeRoute: 'ppt',
    officeEditable: false,
  },
  '.epub': {
    contentType: 'application/epub+zip',
    officeRoute: 'epub',
    officeEditable: false,
  },
  '.psd': {
    contentType: 'image/vnd.adobe.photoshop',
    officeRoute: 'psd',
    officeEditable: false,
  },
  '.xmind': {
    contentType: 'application/vnd.xmind.workbook',
    officeRoute: 'xmind',
    officeEditable: true,
  },
  '.parquet': {
    contentType: 'application/vnd.apache.parquet',
    officeRoute: 'parquet',
    officeEditable: true,
  },
  '.ttf': {
    contentType: 'font/ttf',
    officeRoute: 'font',
    officeEditable: false,
  },
  '.otf': {
    contentType: 'font/otf',
    officeRoute: 'font',
    officeEditable: false,
  },
  '.woff': {
    contentType: 'font/woff',
    officeRoute: 'font',
    officeEditable: false,
  },
  '.woff2': {
    contentType: 'font/woff2',
    officeRoute: 'font',
    officeEditable: false,
  },
  '.heic': {
    contentType: 'image/heic',
    officeRoute: 'image',
    officeEditable: false,
  },
  '.heif': {
    contentType: 'image/heif',
    officeRoute: 'image',
    officeEditable: false,
  },
  '.tif': {
    contentType: 'image/tiff',
    officeRoute: 'image',
    officeEditable: false,
  },
  '.tiff': {
    contentType: 'image/tiff',
    officeRoute: 'image',
    officeEditable: false,
  },
  '.icns': {
    contentType: 'image/icns',
    officeRoute: 'icns',
    officeEditable: false,
  },
}

const RENDER_CONTENT_TYPES: Record<string, string> = {
  ...IMAGE_CONTENT_TYPES,
  ...VIDEO_CONTENT_TYPES,
  ...AUDIO_CONTENT_TYPES,
  '.cjs': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.csv': 'text/csv; charset=utf-8',
  '.eot': 'application/vnd.ms-fontobject',
  '.htm': 'text/html; charset=utf-8',
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.map': 'application/json; charset=utf-8',
  '.mjs': 'text/javascript; charset=utf-8',
  '.otf': 'font/otf',
  '.pdf': 'application/pdf',
  '.svg': 'image/svg+xml',
  '.tsv': 'text/tab-separated-values; charset=utf-8',
  '.ttf': 'font/ttf',
  '.txt': 'text/plain; charset=utf-8',
  '.vtt': 'text/vtt; charset=utf-8',
  '.wasm': 'application/wasm',
  '.webmanifest': 'application/manifest+json; charset=utf-8',
  '.woff': 'font/woff',
  '.woff2': 'font/woff2',
  '.xml': 'application/xml; charset=utf-8',
}

export function fileExtension(fileName: string): string {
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

export function isSvgFileName(fileName: string): boolean {
  return SVG_EXTENSIONS.has(fileExtension(fileName))
}

export function isSpreadsheetTextFileName(fileName: string): boolean {
  return SPREADSHEET_TEXT_EXTENSIONS.has(fileExtension(fileName))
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
  const videoContentType = VIDEO_CONTENT_TYPES[extension]
  if (videoContentType) return { kind: 'video', contentType: videoContentType }
  const audioContentType = AUDIO_CONTENT_TYPES[extension]
  if (audioContentType) return { kind: 'audio', contentType: audioContentType }
  const officeSpec = OFFICE_FORMATS[extension]
  if (officeSpec) {
    return {
      kind: 'office',
      contentType: officeSpec.contentType,
      officeRoute: officeSpec.officeRoute,
      officeEditable: officeSpec.officeEditable,
    }
  }
  if (TEXT_EXTENSIONS.has(extension) || TEXT_FILE_NAMES.has(baseName)) {
    // Always return text/plain, including for HTML/XML/SVG, so previewing source
    // cannot execute active content in Agentboard's origin.
    return { kind: 'text', contentType: 'text/plain; charset=utf-8' }
  }
  return { kind: 'unsupported', contentType: 'application/octet-stream' }
}
