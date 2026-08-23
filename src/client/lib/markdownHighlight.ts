import hljs from 'highlight.js/lib/core'
import bash from 'highlight.js/lib/languages/bash'
import cpp from 'highlight.js/lib/languages/cpp'
import csharp from 'highlight.js/lib/languages/csharp'
import css from 'highlight.js/lib/languages/css'
import diff from 'highlight.js/lib/languages/diff'
import go from 'highlight.js/lib/languages/go'
import java from 'highlight.js/lib/languages/java'
import javascript from 'highlight.js/lib/languages/javascript'
import json from 'highlight.js/lib/languages/json'
import kotlin from 'highlight.js/lib/languages/kotlin'
import markdown from 'highlight.js/lib/languages/markdown'
import php from 'highlight.js/lib/languages/php'
import python from 'highlight.js/lib/languages/python'
import ruby from 'highlight.js/lib/languages/ruby'
import rust from 'highlight.js/lib/languages/rust'
import sql from 'highlight.js/lib/languages/sql'
import swift from 'highlight.js/lib/languages/swift'
import typescript from 'highlight.js/lib/languages/typescript'
import xml from 'highlight.js/lib/languages/xml'
import yaml from 'highlight.js/lib/languages/yaml'

hljs.registerLanguage('bash', bash)
hljs.registerLanguage('cpp', cpp)
hljs.registerLanguage('csharp', csharp)
hljs.registerLanguage('css', css)
hljs.registerLanguage('diff', diff)
hljs.registerLanguage('go', go)
hljs.registerLanguage('java', java)
hljs.registerLanguage('javascript', javascript)
hljs.registerLanguage('json', json)
hljs.registerLanguage('kotlin', kotlin)
hljs.registerLanguage('markdown', markdown)
hljs.registerLanguage('php', php)
hljs.registerLanguage('python', python)
hljs.registerLanguage('ruby', ruby)
hljs.registerLanguage('rust', rust)
hljs.registerLanguage('sql', sql)
hljs.registerLanguage('swift', swift)
hljs.registerLanguage('typescript', typescript)
hljs.registerLanguage('xml', xml)
hljs.registerLanguage('yaml', yaml)

const LANGUAGE_ALIASES: Record<string, string> = {
  c: 'cpp',
  cs: 'csharp',
  cxx: 'cpp',
  h: 'cpp',
  hpp: 'cpp',
  html: 'xml',
  js: 'javascript',
  jsx: 'javascript',
  kt: 'kotlin',
  md: 'markdown',
  py: 'python',
  rb: 'ruby',
  rs: 'rust',
  sh: 'bash',
  shell: 'bash',
  ts: 'typescript',
  tsx: 'typescript',
  yml: 'yaml',
}

const AUTO_DETECT_LANGUAGES = [
  'bash',
  'cpp',
  'csharp',
  'css',
  'diff',
  'go',
  'java',
  'javascript',
  'json',
  'kotlin',
  'php',
  'python',
  'ruby',
  'rust',
  'sql',
  'swift',
  'typescript',
  'xml',
  'yaml',
]

export interface HighlightedMarkdownCode {
  html: string
  language: string
}

export function markdownCodeLanguage(className?: string): string | null {
  const requested = className?.match(/(?:^|\s)language-([\w+-]+)/i)?.[1]?.toLowerCase()
  if (!requested) return null
  return LANGUAGE_ALIASES[requested] ?? requested
}

export function highlightMarkdownCode(
  source: string,
  className?: string,
  autoDetect = false
): HighlightedMarkdownCode | null {
  const language = markdownCodeLanguage(className)
  if (language) return highlightSourceCode(source, language)
  if (!autoDetect) return null

  const result = hljs.highlightAuto(source, AUTO_DETECT_LANGUAGES)
  return result.language
    ? { language: result.language, html: result.value }
    : null
}

export function highlightSourceCode(
  source: string,
  requestedLanguage: string
): HighlightedMarkdownCode | null {
  const normalized = requestedLanguage.toLowerCase()
  const language = LANGUAGE_ALIASES[normalized] ?? normalized
  if (!hljs.getLanguage(language)) return null
  return {
    language,
    // highlight.js escapes source text before adding its own span markup.
    html: hljs.highlight(source, { language, ignoreIllegals: true }).value,
  }
}
