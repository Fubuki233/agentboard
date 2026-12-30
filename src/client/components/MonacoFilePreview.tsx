import { useEffect, useRef } from 'react'
import * as monaco from 'monaco-editor/editor/editor.api.js'
import EditorWorker from 'monaco-editor/editor/editor.worker.js?worker'
// Core VS Code editor contributions (bare editor.api.js omits these, leaving
// right-click to fall back to the browser's default context menu).
import 'monaco-editor/editor/browser/coreCommands.js'
import 'monaco-editor/editor/contrib/contextmenu/browser/contextmenu.js'
import 'monaco-editor/editor/contrib/clipboard/browser/clipboard.js'
import 'monaco-editor/editor/contrib/find/browser/findController.js'
import 'monaco-editor/editor/contrib/multicursor/browser/multicursor.js'
import 'monaco-editor/editor/contrib/comment/browser/comment.js'
import 'monaco-editor/editor/contrib/linesOperations/browser/linesOperations.js'
import 'monaco-editor/editor/contrib/folding/browser/folding.js'
import 'monaco-editor/editor/contrib/bracketMatching/browser/bracketMatching.js'
import 'monaco-editor/editor/contrib/wordHighlighter/browser/wordHighlighter.js'
import 'monaco-editor/editor/browser/widget/diffEditor/diffEditor.contribution.js'
import 'monaco-editor/editor/standalone/browser/quickAccess/standaloneCommandsQuickAccess.js'
import 'monaco-editor/editor/standalone/browser/quickAccess/standaloneGotoLineQuickAccess.js'
import 'monaco-editor/editor/standalone/browser/quickAccess/standaloneGotoSymbolQuickAccess.js'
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
import type { EditorChatAction } from '../lib/chatPromptInsert'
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

export interface EditorSelectionPayload {
  selectionText: string
  startLine: number
  endLine: number
}

export interface MonacoFilePreviewProps {
  value: string
  filePath: string
  line?: number
  column?: number
  ariaLabel: string
  /** Defaults to true for floating previews; tab editors pass false. */
  readOnly?: boolean
  onChange?: (nextValue: string) => void
  onSave?: () => void
  /**
   * When set (VS Code 409 save-conflict Compare mode), renders a side-by-side
   * Monaco Diff Editor: left = read-only disk version, right = editable draft.
   */
  diffOriginalValue?: string | null
  onEditorChatAction?: (action: EditorChatAction, selection: EditorSelectionPayload) => void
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

function readSelectionInfo(editor: monaco.editor.ICodeEditor): EditorSelectionPayload {
  const model = editor.getModel()
  const sel = editor.getSelection()
  if (!model || !sel) {
    return { selectionText: '', startLine: 1, endLine: 1 }
  }
  const hasSelection = !sel.isEmpty()
  return {
    selectionText: hasSelection ? model.getValueInRange(sel) : '',
    startLine: sel.startLineNumber,
    endLine: sel.endLineNumber,
  }
}

function attachEditorActions(
  editor: monaco.editor.IStandaloneCodeEditor,
  readOnly: boolean,
  refs: {
    onSaveRef: { current: (() => void) | undefined }
    onChatActionRef: { current: MonacoFilePreviewProps['onEditorChatAction'] }
  }
): void {
  if (!readOnly) {
    editor.addAction({
      id: 'agentboard.saveFile',
      label: '保存文件',
      keybindings: [monaco.KeyMod.CtrlCmd | monaco.KeyCode.KeyS],
      contextMenuGroupId: 'navigation',
      contextMenuOrder: 0.5,
      run: () => {
        refs.onSaveRef.current?.()
      },
    })
  }

  const addChatAction = (
    id: string,
    label: string,
    action: EditorChatAction,
    order: number,
    precondition?: string
  ) => {
    editor.addAction({
      id,
      label,
      precondition,
      contextMenuGroupId: '1_agentboard_chat',
      contextMenuOrder: order,
      run: (ed) => {
        refs.onChatActionRef.current?.(action, readSelectionInfo(ed))
      },
    })
  }

  addChatAction('agentboard.addFileToChat', '添加到当前聊天', 'add', 1)
  addChatAction('agentboard.explainSelection', '解释选中代码', 'explain', 2, 'editorHasSelection')
  addChatAction('agentboard.reviewSelection', '审查选中代码', 'review', 3, 'editorHasSelection')
  addChatAction('agentboard.copyPathAndLine', '复制路径与行号', 'copy_location', 4)
}

export default function MonacoFilePreview({
  value,
  filePath,
  line,
  column,
  ariaLabel,
  readOnly = true,
  onChange,
  onSave,
  diffOriginalValue = null,
  onEditorChatAction,
}: MonacoFilePreviewProps) {
  const containerRef = useRef<HTMLDivElement>(null)
  const modifiedModelRef = useRef<monaco.editor.ITextModel | null>(null)
  const onChangeRef = useRef(onChange)
  const onSaveRef = useRef(onSave)
  const onChatActionRef = useRef(onEditorChatAction)
  const latestValueRef = useRef(value)
  onChangeRef.current = onChange
  onSaveRef.current = onSave
  onChatActionRef.current = onEditorChatAction
  latestValueRef.current = value

  const theme = useThemeStore((state) => state.theme)
  const isDiffMode = diffOriginalValue !== null

  useEffect(() => {
    const container = containerRef.current
    if (!container) return

    const lang = languageForPath(filePath)
    const baseOptions: monaco.editor.IStandaloneEditorConstructionOptions = {
      readOnly,
      domReadOnly: readOnly,
      ariaLabel,
      automaticLayout: true,
      contextmenu: true,
      fixedOverflowWidgets: true,
      wordWrap: 'on',
      scrollBeyondLastLine: false,
      minimap: { enabled: false },
      fontFamily: 'JetBrains Mono Variable, JetBrains Mono, monospace',
      fontSize: 13,
      lineHeight: 21,
      lineNumbersMinChars: 3,
      renderWhitespace: 'selection',
      renderLineHighlight: line ? 'all' : 'line',
      padding: { top: 14, bottom: 14 },
    }

    if (isDiffMode) {
      const originalModel = monaco.editor.createModel(
        diffOriginalValue,
        lang,
        monaco.Uri.file(filePath).with({ query: `disk=${++previewInstances}` })
      )
      const modifiedModel = monaco.editor.createModel(
        latestValueRef.current,
        lang,
        monaco.Uri.file(filePath).with({ query: `draft=${++previewInstances}` })
      )
      modifiedModelRef.current = modifiedModel

      const diffEditor = monaco.editor.createDiffEditor(container, {
        ...baseOptions,
        originalEditable: false,
        renderSideBySide: true,
        enableSplitViewResizing: true,
      })
      diffEditor.setModel({ original: originalModel, modified: modifiedModel })

      const modifiedEditor = diffEditor.getModifiedEditor()
      attachEditorActions(modifiedEditor, readOnly, { onSaveRef, onChatActionRef })
      const changeSub = modifiedModel.onDidChangeContent(() => {
        onChangeRef.current?.(modifiedModel.getValue())
      })

      return () => {
        changeSub.dispose()
        modifiedModelRef.current = null
        diffEditor.dispose()
        originalModel.dispose()
        modifiedModel.dispose()
      }
    }

    const model = monaco.editor.createModel(
      latestValueRef.current,
      lang,
      monaco.Uri.file(filePath).with({ query: `preview=${++previewInstances}` })
    )
    modifiedModelRef.current = model

    const editor = monaco.editor.create(container, {
      ...baseOptions,
      model,
    })

    attachEditorActions(editor, readOnly, { onSaveRef, onChatActionRef })
    const changeSub = model.onDidChangeContent(() => {
      onChangeRef.current?.(model.getValue())
    })

    if (line) {
      const position = {
        lineNumber: Math.min(line, model.getLineCount()),
        column: column ?? 1,
      }
      const validated = model.validatePosition(position)
      editor.setPosition(validated)
      editor.setSelection(
        new monaco.Selection(
          validated.lineNumber,
          validated.column,
          validated.lineNumber,
          validated.column
        )
      )
      editor.revealPositionNearTop(validated, monaco.editor.ScrollType.Immediate)
    }

    return () => {
      changeSub.dispose()
      modifiedModelRef.current = null
      editor.dispose()
      model.dispose()
    }
  }, [ariaLabel, column, diffOriginalValue, filePath, isDiffMode, line, readOnly])

  // Sync external reloads/reverts into the existing Monaco model without resetting cursor on user typing.
  useEffect(() => {
    const model = modifiedModelRef.current
    if (!model) return
    if (model.getValue() !== value) {
      model.setValue(value)
    }
  }, [value])

  useEffect(() => {
    monaco.editor.setTheme(theme === 'dark' ? 'agentboard-dark' : 'vs')
  }, [theme])

  return (
    <div
      ref={containerRef}
      className="h-full min-h-0 w-full"
      data-testid={isDiffMode ? 'monaco-file-diff' : 'monaco-file-preview'}
      data-readonly={readOnly ? 'true' : 'false'}
      role="region"
      aria-label={ariaLabel}
    />
  )
}
