import { afterEach, describe, expect, test } from 'bun:test'
import TestRenderer, { act } from 'react-test-renderer'
import type { AgentType } from '@shared/types'
import TerminalComposer from '../components/TerminalComposer'

const originalFetch = globalThis.fetch

afterEach(() => {
  globalThis.fetch = originalFetch
})

function renderComposer(
  onSendMessage: (message: string) => void = () => {},
  onSendKey: (key: string) => void = () => {},
  metadata: { command?: string; model?: string; agentType?: AgentType } = {}
) {
  return TestRenderer.create(
    <TerminalComposer
      sessionId="session-1"
      projectPath="/workspace/project"
      systemUser="tester"
      agentType={metadata.agentType ?? 'claude'}
      command={metadata.command ?? 'claude --model opus'}
      model={metadata.model}
      shortcutsOpen={false}
      onShortcutsToggle={() => {}}
      onSendKey={onSendKey}
      onSendMessage={onSendMessage}
    />
  )
}

describe('TerminalComposer', () => {
  test('shows the active agent and command model', () => {
    const renderer = renderComposer()
    const model = renderer.root.findByProps({ 'data-testid': 'terminal-model' })
    expect(model.props.title).toBe('Claude · opus')
  })

  test('prefers the model reported by the session over a command flag', () => {
    const renderer = renderComposer(
      () => {},
      () => {},
      {
        command: 'codex --model command-fallback --search',
        model: 'gpt-5.6-codex',
      }
    )

    const model = renderer.root.findByProps({ 'data-testid': 'terminal-model' })
    expect(model.props.title).toBe('Claude · gpt-5.6-codex')
  })

  test('shows explicit unavailable metadata instead of claiming a default model', () => {
    const renderer = renderComposer(
      () => {},
      () => {},
      { command: '' }
    )

    expect(
      renderer.root.findByProps({ 'data-testid': 'terminal-model' }).props.title
    ).toBe('Claude · model unavailable')
  })

  test('opens agent-aware slash suggestions and completes the selected command', () => {
    const sent: string[] = []
    const renderer = renderComposer(
      (message) => sent.push(message),
      () => {},
      { agentType: 'codex' }
    )
    let textarea = renderer.root.findByProps({ 'aria-label': 'Message to agent' })

    act(() => {
      textarea.props.onChange({
        target: { value: '/mo', style: {}, scrollHeight: 40 },
      })
    })

    const menu = renderer.root.findByProps({
      'data-testid': 'terminal-command-suggestions',
    })
    const options = menu.findAllByProps({ role: 'option' })
    expect(options.map((option) => option.props.id)).toEqual(['terminal-command-model'])
    expect(String(menu.props.className)).toContain('bg-elevated')
    expect(String(menu.props.className)).not.toContain('bg-elevated/98')
    expect(String(options[0]?.props.className)).toContain('bg-hover')

    textarea = renderer.root.findByProps({ 'aria-label': 'Message to agent' })
    act(() => {
      textarea.props.onKeyDown({
        key: 'Tab',
        shiftKey: false,
        nativeEvent: { isComposing: false },
        preventDefault: () => {},
      })
    })

    textarea = renderer.root.findByProps({ 'aria-label': 'Message to agent' })
    expect(textarea.props.value).toBe('/model')
    expect(sent).toEqual([])
    expect(renderer.root.findAllByProps({
      'data-testid': 'terminal-command-suggestions',
    })).toHaveLength(0)
  })

  test('does not submit Android IME intermediate composition text', () => {
    const sent: string[] = []
    const renderer = renderComposer((message) => sent.push(message))
    const textarea = renderer.root.findByProps({ 'aria-label': 'Message to agent' })

    act(() => {
      textarea.props.onCompositionStart()
      textarea.props.onChange({
        target: { value: '(正在输入)', style: {}, scrollHeight: 40 },
      })
      textarea.props.onKeyDown({
        key: 'Enter',
        shiftKey: false,
        nativeEvent: { isComposing: true },
        preventDefault: () => {},
      })
    })
    expect(sent).toEqual([])

    act(() => {
      textarea.props.onCompositionEnd({ currentTarget: { value: '(正在输入)' } })
      textarea.props.onKeyDown({
        key: 'Enter',
        shiftKey: false,
        nativeEvent: { isComposing: false },
        preventDefault: () => {},
      })
    })
    expect(sent).toEqual(['(正在输入)'])
  })

  test('forwards terminal interrupt keys while the composer has focus', () => {
    const keys: string[] = []
    const renderer = renderComposer(() => {}, (key) => keys.push(key))
    const textarea = renderer.root.findByProps({ 'aria-label': 'Message to agent' })
    let prevented = 0

    act(() => {
      textarea.props.onKeyDown({
        key: 'Escape',
        ctrlKey: false,
        metaKey: false,
        altKey: false,
        shiftKey: false,
        nativeEvent: { isComposing: false },
        currentTarget: { selectionStart: 0, selectionEnd: 0 },
        preventDefault: () => { prevented += 1 },
        stopPropagation: () => {},
      })
      textarea.props.onKeyDown({
        key: 'c',
        ctrlKey: true,
        metaKey: false,
        altKey: false,
        shiftKey: false,
        nativeEvent: { isComposing: false },
        currentTarget: { selectionStart: 0, selectionEnd: 0 },
        preventDefault: () => { prevented += 1 },
        stopPropagation: () => {},
      })
      // Keep native copy behavior when draft text is selected.
      textarea.props.onKeyDown({
        key: 'c',
        ctrlKey: true,
        metaKey: false,
        altKey: false,
        shiftKey: false,
        nativeEvent: { isComposing: false },
        currentTarget: { selectionStart: 0, selectionEnd: 4 },
        preventDefault: () => { prevented += 1 },
        stopPropagation: () => {},
      })
    })

    expect(keys).toEqual(['\x1b', '\x03'])
    expect(prevented).toBe(2)
  })

  test('uploads files into the project and includes their paths in the message', async () => {
    const sent: string[] = []
    const uploadedForms: FormData[] = []
    globalThis.fetch = (async (_input: RequestInfo | URL, init?: RequestInit) => {
      uploadedForms.push(init?.body as FormData)
      return new Response(JSON.stringify({ ok: true, name: 'notes.md' }), {
        status: 201,
        headers: { 'content-type': 'application/json' },
      })
    }) as typeof fetch

    const renderer = renderComposer((message) => sent.push(message))
    const fileInput = renderer.root.findByProps({ 'data-testid': 'terminal-file-input' })
    const file = new File(['hello'], 'notes.md', { type: 'text/markdown' })
    const target = { files: [file], value: 'selected' }

    await act(async () => {
      fileInput.props.onChange({ target })
      await Promise.resolve()
      await Promise.resolve()
    })

    expect(uploadedForms[0]?.get('sessionId')).toBe('session-1')
    expect(uploadedForms[0]?.get('systemUser')).toBe('tester')
    expect(uploadedForms[0]?.get('path')).toBe('/workspace/project')
    expect((uploadedForms[0]?.get('file') as File)?.name).toBe('notes.md')

    const textarea = renderer.root.findByProps({ 'aria-label': 'Message to agent' })
    act(() => {
      textarea.props.onChange({
        target: { value: 'Review this file', style: {}, scrollHeight: 40 },
      })
    })
    const send = renderer.root.findByProps({ 'aria-label': 'Send message' })
    act(() => send.props.onClick())

    expect(sent).toEqual([
      'Review this file\n\n[Attachment: /workspace/project/notes.md]',
    ])
  })

  test('uses a compact plus menu on phones and larger direct controls on desktop', () => {
    const renderer = renderComposer()
    const plus = renderer.root.findByProps({ 'aria-label': 'More input actions' })
    expect(String(plus.props.className)).toContain('sm:hidden')

    act(() => plus.props.onClick())
    expect(renderer.root.findByProps({ 'data-testid': 'terminal-mobile-actions' })).toBeDefined()

    const textarea = renderer.root.findByProps({ 'aria-label': 'Message to agent' })
    expect(String(textarea.props.className)).toContain('sm:min-h-[56px]')
    expect(String(textarea.props.className)).toContain('md:min-h-[64px]')
    const composer = renderer.root.findAllByType('div').find((element) =>
      String(element.props.className ?? '').includes('terminal-composer')
    )
    expect(composer).toBeDefined()
    expect(String(composer?.props.className)).toContain('w-full')
    expect(String(composer?.props.className)).not.toContain('max-w-5xl')
    const desktopUpload = renderer.root.findByProps({ 'aria-label': 'Upload file' })
    expect(String(desktopUpload.props.className)).toContain('hidden')
    expect(String(desktopUpload.props.className)).toContain('sm:flex')
  })
})
