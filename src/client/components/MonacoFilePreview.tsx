import { useEffect, useRef } from 'react'
import * as monaco from 'monaco-editor/editor/editor.api.js'
import EditorWorker from 'monaco-editor/editor/editor.worker.js?worker'
import 'monaco-editor/languages/definitions/cpp/register.js'
import 'monaco-editor/languages/definitions/csharp/register.js'
import 'monaco-editor/languages/definitions/css/register.js'
import 'monaco-editor/languages/definitions/dockerfile/register.js'
import 'monaco-editor/languages/definitions/go/register.js'
import 'monaco-editor/languages/definitions/html/register.js'
import 'monaco-editor/languages/definitions/ini/register.js'
import 'monaco-editor/languages/definitions/java/register.js'
import 'monaco-editor/languages/definitions/javascript/register.js'
import 'monaco-editor/languages/definitions/kotlin/register.js'
import 'monaco-editor/languages/definitions/less/register.js'
import 'monaco-editor/languages/definitions/lua/register.js'
import 'monaco-editor/languages/definitions/markdown/register.js'
import 'monaco-editor/languages/definitions/php/register.js'
import 'monaco-editor/languages/definitions/python/register.js'
import 'monaco-editor/languages/definitions/ruby/register.js'
import 'monaco-editor/languages/definitions/rust/register.js'
import 'monaco-editor/languages/definitions/scss/register.js'
import 'monaco-editor/languages/definitions/shell/register.js'
import 'monaco-editor/languages/definitions/sql/register.js'
import 'monaco-editor/languages/definitions/swift/register.js'
import 'monaco-editor/languages/definitions/typescript/register.js'
import 'monaco-editor/languages/definitions/xml/register.js'
import 'monaco-editor/languages/definitions/yaml/register.js'
import { terminalThemes, useThemeStore } from '../stores/themeStore'

type MonacoWorkerScope = typeof self & {
  MonacoEnvironment?: {
    getWorker: (workerId: string, label: string) => Worker
  }
}

;(self as MonacoWorkerScope).MonacoEnvironment = {
  getWorker() {
    return new EditorWorker()
  },
}

interface MonacoFilePreviewProps {
  value: string
  filePath: string
  line?: number
  column?: number
  ariaLabel: string
}

function languageForPath(filePath: string): string | undefined {
  const normalized = filePath.toLowerCase()
  if (/\.jsonl?$/.test(normalized)) return 'javascript'
  const fileName = normalized.split('/').at(-1) ?? normalized
  return monaco.languages.getLanguages().find((language) =>
    language.filenames?.some((name) => name.toLowerCase() === fileName) ||
    language.extensions?.some((extension) => normalized.endsWith(extension.toLowerCase()))
  )?.id
}

// The same file can be open in a tab and a floating preview at once; Monaco
// allows one model per URI, so each preview gets its own instance query.
let previewInstances = 0

// Dark code sits on the workspace's background; Monaco's light theme is white like it already.
monaco.editor.defineTheme('agentboard-dark', {
  base: 'vs-dark',
  inherit: true,
  rules: [],
  colors: { 'editor.background': terminalThemes.dark.background },
})

export default function MonacoFilePreview({
  value,
  filePath,
  line,
  column,
  ariaLabel,
}: MonacoFilePreviewProps) {
  const containerRef = useRef<HTMLDivElement>(null)
  const editorRef = useRef<monaco.editor.IStandaloneCodeEditor | null>(null)
  const theme = useThemeStore((state) => state.theme)

  useEffect(() => {
    const container = containerRef.current
    if (!container) return

    const model = monaco.editor.createModel(
      value,
      languageForPath(filePath),
      monaco.Uri.file(filePath).with({ query: `preview=${++previewInstances}` })
    )
    const editor = monaco.editor.create(container, {
      model,
      readOnly: true,
      domReadOnly: true,
      ariaLabel,
      automaticLayout: true,
      wordWrap: 'on',
      scrollBeyondLastLine: false,
      minimap: { enabled: false },
      fontFamily: 'JetBrains Mono Variable, JetBrains Mono, monospace',
      fontSize: 13,
      lineHeight: 21,
      lineNumbersMinChars: 3,
      renderWhitespace: 'selection',
      renderLineHighlight: line ? 'all' : 'none',
      padding: { top: 14, bottom: 14 },
    })
    editorRef.current = editor

    if (line) {
      const position = {
        lineNumber: Math.min(line, model.getLineCount()),
        column: column ?? 1,
      }
      const validated = model.validatePosition(position)
      editor.setPosition(validated)
      editor.setSelection(new monaco.Selection(
        validated.lineNumber,
        validated.column,
        validated.lineNumber,
        validated.column
      ))
      editor.revealPositionNearTop(validated, monaco.editor.ScrollType.Immediate)
    }

    return () => {
      editorRef.current = null
      editor.dispose()
      model.dispose()
    }
  }, [ariaLabel, column, filePath, line, value])

  useEffect(() => {
    monaco.editor.setTheme(theme === 'dark' ? 'agentboard-dark' : 'vs')
  }, [theme])

  return (
    <div
      ref={containerRef}
      className="h-full min-h-0 w-full"
      data-testid="monaco-file-preview"
      role="region"
      aria-label={ariaLabel}
    />
  )
}
