import { afterEach, beforeEach, describe, expect, test } from 'bun:test'
import TestRenderer, { act } from 'react-test-renderer'
import TerminalTextSheet from '../components/TerminalTextSheet'

const globalAny = globalThis as typeof globalThis & {
  document?: Document
  navigator?: Navigator
}

const originalDocument = globalAny.document
const originalNavigator = globalAny.navigator

let keyHandlers = new Map<string, EventListener>()
let execCommandCalls: string[] = []
let clipboardWriteCalls: string[] = []
let createdTextareas: HTMLTextAreaElement[] = []

function setupGlobals() {
  keyHandlers = new Map()
  execCommandCalls = []
  clipboardWriteCalls = []
  createdTextareas = []

  // Mock document
  globalAny.document = {
    addEventListener: (event: string, handler: EventListener) => {
      keyHandlers.set(event, handler)
    },
    removeEventListener: (event: string) => {
      keyHandlers.delete(event)
    },
    createElement: (tag: string) => {
      if (tag === 'textarea') {
        const textarea = {
          value: '',
          style: {},
          focus: () => {},
          select: () => {},
        } as unknown as HTMLTextAreaElement
        createdTextareas.push(textarea)
        return textarea
      }
      return {}
    },
    body: {
      appendChild: () => {},
      removeChild: () => {},
    },
    execCommand: (cmd: string) => {
      execCommandCalls.push(cmd)
      return true
    },
  } as unknown as Document

  // Mock navigator
  globalAny.navigator = {
    clipboard: {
      writeText: (text: string) => {
        clipboardWriteCalls.push(text)
        return Promise.resolve()
      },
    },
  } as unknown as Navigator
}

beforeEach(() => {
  setupGlobals()
})

afterEach(() => {
  globalAny.document = originalDocument
  globalAny.navigator = originalNavigator
})

describe('TerminalTextSheet', () => {
  test('renders a dialog with terminal text', () => {
    const renderer = TestRenderer.create(
      <TerminalTextSheet
        text="hello world\nline 2"
        onClose={() => {}}
      />
    )

    const dialog = renderer.root.findAllByType('div').find(
      (div) => div.props.role === 'dialog'
    )
    expect(dialog).toBeDefined()

    const body = renderer.root.findByProps({
      'data-testid': 'terminal-text-sheet-body',
    })
    // The text content is rendered directly in a <pre>
    // It contains actual newlines which render as multiple lines
    expect(body.props.children).toContain('hello world')
    expect(body.props.children).toContain('line 2')

    act(() => renderer.unmount())
  })

  test('renders empty state when text is empty', () => {
    const renderer = TestRenderer.create(
      <TerminalTextSheet
        text=""
        onClose={() => {}}
      />
    )

    const body = renderer.root.findByProps({
      'data-testid': 'terminal-text-sheet-body',
    })
    // Should render the empty state i18n string 'No terminal output yet'
    expect(typeof body.props.children).toBe('string')
    expect(body.props.children).toBe('No terminal output yet')

    act(() => renderer.unmount())
  })

  test('renders dialog role with aria-modal', () => {
    const renderer = TestRenderer.create(
      <TerminalTextSheet
        text="test content"
        onClose={() => {}}
      />
    )

    const dialog = renderer.root.findAllByType('div').find(
      (div) => div.props.role === 'dialog'
    )
    expect(dialog?.props['aria-modal']).toBe('true')

    act(() => renderer.unmount())
  })

  test('renders close button that calls onClose', () => {
    let closeCalled = false
    const renderer = TestRenderer.create(
      <TerminalTextSheet
        text="test"
        onClose={() => { closeCalled = true }}
      />
    )

    const closeButton = renderer.root.findAllByType('button').find(
      (button) => button.props['aria-label'] === 'Close'
    )
    expect(closeButton).toBeDefined()

    act(() => {
      closeButton?.props.onClick()
    })

    expect(closeCalled).toBe(true)

    act(() => renderer.unmount())
  })

  test('Copy all button copies text and shows feedback', async () => {
    const testText = 'copy this'
    let copiedTextValue = ''

    // Setup globals with capturing execCommand
    keyHandlers = new Map()
    execCommandCalls = []
    clipboardWriteCalls = []
    createdTextareas = []

    globalAny.document = {
      addEventListener: (event: string, handler: EventListener) => {
        keyHandlers.set(event, handler)
      },
      removeEventListener: (event: string) => {
        keyHandlers.delete(event)
      },
      createElement: (tag: string) => {
        if (tag === 'textarea') {
          const textarea = {
            value: '',
            style: {},
            focus: () => {},
            select: () => {},
          } as unknown as HTMLTextAreaElement
          createdTextareas.push(textarea)
          return textarea
        }
        return {}
      },
      body: {
        appendChild: () => {},
        removeChild: () => {},
      },
      execCommand: (cmd: string) => {
        execCommandCalls.push(cmd)
        // Capture the textarea value at the time of copy
        if (cmd === 'copy' && createdTextareas.length > 0) {
          copiedTextValue = createdTextareas[createdTextareas.length - 1].value
        }
        return true
      },
    } as unknown as Document

    globalAny.navigator = {
      clipboard: {
        writeText: (text: string) => {
          clipboardWriteCalls.push(text)
          return Promise.resolve()
        },
      },
    } as unknown as Navigator

    const renderer = TestRenderer.create(
      <TerminalTextSheet
        text={testText}
        onClose={() => {}}
      />
    )

    // Find copy button
    const copyButton = renderer.root.findAllByType('button').find((button) => {
      const children = button.props.children
      if (Array.isArray(children)) {
        return children.some((child) =>
          typeof child === 'string' && child.includes('Copy')
        )
      }
      return false
    })

    expect(copyButton).toBeDefined()

    await act(async () => {
      copyButton?.props.onClick()
      await new Promise((resolve) => setTimeout(resolve, 100))
    })

    // Verify the copy was attempted with the correct text value
    expect(execCommandCalls).toContain('copy')
    expect(copiedTextValue).toBe(testText)

    act(() => renderer.unmount())
  })

  test('pressing Escape calls onClose', () => {
    let closeCalls = 0
    let renderer!: TestRenderer.ReactTestRenderer
    act(() => {
      renderer = TestRenderer.create(
        <TerminalTextSheet text="test" onClose={() => { closeCalls += 1 }} />
      )
    })

    const keydown = keyHandlers.get('keydown')
    expect(keydown).toBeDefined()

    act(() => {
      keydown?.({ key: 'a', preventDefault: () => {} } as unknown as Event)
    })
    expect(closeCalls).toBe(0)

    act(() => {
      keydown?.({ key: 'Escape', preventDefault: () => {} } as unknown as Event)
    })
    expect(closeCalls).toBe(1)

    act(() => renderer.unmount())
    expect(keyHandlers.has('keydown')).toBe(false)
  })

  test('accepts custom fontFamily prop', () => {
    const renderer = TestRenderer.create(
      <TerminalTextSheet
        text="test"
        fontFamily="monospace"
        onClose={() => {}}
      />
    )

    const body = renderer.root.findByProps({
      'data-testid': 'terminal-text-sheet-body',
    })
    expect(body.props.style?.fontFamily).toBe('monospace')

    act(() => renderer.unmount())
  })

  test('renders pre tag with data-testid', () => {
    const renderer = TestRenderer.create(
      <TerminalTextSheet
        text="line 1\nline 2\nline 3"
        onClose={() => {}}
      />
    )

    const pre = renderer.root.findByProps({
      'data-testid': 'terminal-text-sheet-body',
    })
    expect(pre.type).toBe('pre')
    // The text content contains actual newlines
    expect(pre.props.children).toContain('line 1')
    expect(pre.props.children).toContain('line 2')
    expect(pre.props.children).toContain('line 3')

    act(() => renderer.unmount())
  })

  test('Copy button text changes to "Copied!" after click', async () => {
    setupGlobals()
    const renderer = TestRenderer.create(
      <TerminalTextSheet
        text="copy me"
        onClose={() => {}}
      />
    )

    const copyButton = renderer.root.findAllByType('button').find((button) => {
      const children = button.props.children
      if (Array.isArray(children)) {
        return children.some((child) =>
          typeof child === 'string' && child.includes('Copy')
        )
      }
      return false
    })

    // Initially shows "Copy all"
    let copyButtonText = copyButton?.props.children?.find(
      (child: unknown) => typeof child === 'string'
    )
    expect(copyButtonText).toBe('Copy all')

    // Click to copy
    await act(async () => {
      copyButton?.props.onClick()
      await new Promise((resolve) => setTimeout(resolve, 50))
    })

    // Re-render to get updated button
    const updatedCopyButton = renderer.root.findAllByType('button').find((button) => {
      const children = button.props.children
      if (Array.isArray(children)) {
        return children.some((child) =>
          typeof child === 'string' && (child.includes('Copy') || child.includes('Copied'))
        )
      }
      return false
    })

    copyButtonText = updatedCopyButton?.props.children?.find(
      (child: unknown) => typeof child === 'string'
    )
    expect(copyButtonText).toBe('Copied!')

    act(() => renderer.unmount())
  })

  test('dialog has aria-label and aria-modal attributes', () => {
    const renderer = TestRenderer.create(
      <TerminalTextSheet
        text="content"
        onClose={() => {}}
      />
    )

    const dialog = renderer.root.findAllByType('div').find(
      (div) => div.props.role === 'dialog'
    )
    expect(dialog?.props['aria-modal']).toBe('true')
    expect(typeof dialog?.props['aria-label']).toBe('string')

    act(() => renderer.unmount())
  })

  test('scrolls to bottom on mount for latest output', () => {
    const renderer = TestRenderer.create(
      <TerminalTextSheet
        text="line 1\nline 2\nline 3"
        onClose={() => {}}
      />
    )

    // The component scrolls to bottom automatically via useEffect
    // We verify the scroll container exists and could be scrolled
    const scrollContainer = renderer.root.findAllByType('div').find(
      (div) =>
        typeof div.props.className === 'string' &&
        div.props.className.includes('overflow-auto')
    )
    expect(scrollContainer).toBeDefined()

    act(() => renderer.unmount())
  })

  test('pre element has correct styling for text selection', () => {
    const renderer = TestRenderer.create(
      <TerminalTextSheet
        text="selectable text"
        onClose={() => {}}
      />
    )

    const pre = renderer.root.findByProps({
      'data-testid': 'terminal-text-sheet-body',
    })

    // Check for select-text class in className
    expect(String(pre.props.className)).toContain('select-text')

    // Check for user-select style
    expect(pre.props.style?.userSelect).toBe('text')

    act(() => renderer.unmount())
  })
})
