import { afterEach, describe, expect, test } from 'bun:test'
import TestRenderer, { act } from 'react-test-renderer'
import NewSessionModal from '../components/NewSessionModal'
import { clearClientQuotaCache } from '../components/SubscriptionQuotaPreview'
import { DEFAULT_PRESETS } from '../stores/settingsStore'

const globalAny = globalThis as typeof globalThis & {
  window?: Window & typeof globalThis
  document?: Document
}

const originalWindow = globalAny.window
const originalDocument = globalAny.document

afterEach(() => {
  clearClientQuotaCache()
  globalAny.window = originalWindow
  globalAny.document = originalDocument
})

function setupDom() {
  const keyHandlers = new Map<string, EventListener>()
  const textarea = {
    removeAttribute: () => {},
    focus: () => {},
  }

  globalAny.document = {
    querySelector: () => textarea,
  } as unknown as Document

  globalAny.window = {
    addEventListener: (event: string, handler: EventListener) => {
      keyHandlers.set(event, handler)
    },
    removeEventListener: (event: string) => {
      keyHandlers.delete(event)
    },
    setTimeout: (() => 1 as unknown as ReturnType<typeof setTimeout>) as unknown as typeof setTimeout,
  } as unknown as Window & typeof globalThis

  return { keyHandlers }
}

describe('NewSessionModal component', () => {
  test('offers a pure terminal session preset', () => {
    setupDom()

    const created: Array<{ command?: string }> = []
    let renderer!: TestRenderer.ReactTestRenderer

    act(() => {
      renderer = TestRenderer.create(
        <NewSessionModal
          isOpen
          onClose={() => {}}
          onCreate={(_path, _name, command) => {
            created.push({ command })
          }}
          defaultProjectDir="/base"
          commandPresets={DEFAULT_PRESETS}
          defaultPresetId="claude"
        />
      )
    })

    const terminalButton = renderer.root.findAllByType('button').find((button) => {
      const children = Array.isArray(button.props.children)
        ? button.props.children
        : [button.props.children]
      return children.includes('Terminal')
    })
    if (!terminalButton) throw new Error('Expected terminal preset button')

    act(() => terminalButton.props.onClick())
    act(() => renderer.root.findByType('form').props.onSubmit({ preventDefault: () => {} }))

    expect(created).toEqual([{ command: 'exec "${SHELL:-/bin/sh}" -i' }])
    act(() => renderer.unmount())
  })

  test('submits resolved values and closes', () => {
    setupDom()

    const created: Array<{ path: string; name?: string; command?: string }> = []
    let closed = 0

    let renderer!: TestRenderer.ReactTestRenderer

    act(() => {
      renderer = TestRenderer.create(
        <NewSessionModal
          isOpen
          onClose={() => {
            closed += 1
          }}
          onCreate={(path, name, command) => {
            created.push({ path, name, command })
          }}
          defaultProjectDir="/base"
          commandPresets={DEFAULT_PRESETS}
          defaultPresetId="claude"
          lastProjectPath="/last"
          activeProjectPath="/active"
        />
      )
    })

    // With new field order: modifiers/command (index 0), project path (index 1), name (index 2)
    const inputs = renderer.root.findAllByType('input')
    const projectInput = inputs[1]
    const nameInput = inputs[2]

    act(() => {
      projectInput.props.onChange({ target: { value: 'repo' } })
      nameInput.props.onChange({ target: { value: ' Alpha ' } })
    })

    const buttons = renderer.root.findAllByType('button')
    const customButton = buttons.find((button) => {
      const children = Array.isArray(button.props.children)
        ? button.props.children
        : [button.props.children]
      return children.some((c: unknown) => c === 'Custom')
    })

    if (!customButton) {
      throw new Error('Expected custom command button')
    }

    act(() => {
      customButton.props.onClick()
    })

    // Custom command input is now at index 0 (first in the form)
    const commandInput = renderer.root.findAllByType('input')[0]

    act(() => {
      commandInput.props.onChange({ target: { value: ' bun run dev ' } })
    })

    const form = renderer.root.findByType('form')

    act(() => {
      form.props.onSubmit({ preventDefault: () => {} })
    })

    expect(created).toEqual([
      { path: 'repo', name: 'Alpha', command: 'bun run dev' },
    ])
    expect(closed).toBe(1)

    act(() => {
      renderer.unmount()
    })
  })

  test('closes on overlay click and escape', () => {
    const { keyHandlers } = setupDom()
    let closed = 0

    let renderer!: TestRenderer.ReactTestRenderer

    act(() => {
      renderer = TestRenderer.create(
        <NewSessionModal
          isOpen
          onClose={() => {
            closed += 1
          }}
          onCreate={() => {}}
          defaultProjectDir="/base"
          commandPresets={DEFAULT_PRESETS}
          defaultPresetId="claude"
        />
      )
    })

    const overlay = renderer.root.findByProps({ role: 'dialog' })

    act(() => {
      overlay.props.onClick({ target: overlay, currentTarget: overlay })
    })

    act(() => {
      keyHandlers.get('keydown')?.({ key: 'Escape' } as KeyboardEvent)
    })

    expect(closed).toBe(2)

    act(() => {
      renderer.unmount()
    })
  })

  test('allows editing full command', () => {
    setupDom()

    const created: Array<{ path: string; name?: string; command?: string }> = []

    let renderer!: TestRenderer.ReactTestRenderer

    act(() => {
      renderer = TestRenderer.create(
        <NewSessionModal
          isOpen
          onClose={() => {}}
          onCreate={(path, name, command) => {
            created.push({ path, name, command })
          }}
          defaultProjectDir="/base"
          commandPresets={DEFAULT_PRESETS}
          defaultPresetId="claude"
          lastProjectPath="/last"
          activeProjectPath="/active"
        />
      )
    })

    // Command input is the first input field
    const inputs = renderer.root.findAllByType('input')
    const commandInput = inputs[0]

    // Edit the full command (preset starts with 'claude')
    act(() => {
      commandInput.props.onChange({ target: { value: 'claude --model opus --dangerously-skip-permissions' } })
    })

    const form = renderer.root.findByType('form')

    act(() => {
      form.props.onSubmit({ preventDefault: () => {} })
    })

    // Command should be the full edited command
    expect(created[0].command).toBe('claude --model opus --dangerously-skip-permissions')

    act(() => {
      renderer.unmount()
    })
  })

  test('offers agy preset and previews claude, codex, and agy subscription quotas', async () => {
    setupDom()
    const originalFetch = globalThis.fetch
    const requestedUrls: string[] = []
    globalThis.fetch = (async (input: string | URL | Request) => {
      const url = typeof input === 'string' ? input : input instanceof URL ? input.toString() : input.url
      requestedUrls.push(url)
      return new Response(
        JSON.stringify({
          systemUser: 'alice',
          fetchedAt: '2026-11-30T12:00:00.000Z',
          providers: {
            claude: {
              provider: 'claude',
              status: 'ok',
              plan: 'Max',
              windows: [
                { id: 'five_hour', label: '5h', usedPercent: 25, remainingPercent: 75, resetsAt: null },
              ],
              fetchedAt: '2026-11-30T12:00:00.000Z',
            },
            codex: {
              provider: 'codex',
              status: 'ok',
              plan: 'Pro',
              windows: [
                { id: 'primary_window', label: '5h', usedPercent: 10, remainingPercent: 90, resetsAt: null },
              ],
              fetchedAt: '2026-11-30T12:00:00.000Z',
            },
            agy: {
              provider: 'agy',
              status: 'ok',
              plan: 'Ultra',
              windows: [
                { id: 'gemini_pro', label: 'Gemini Pro', usedPercent: 40, remainingPercent: 60, resetsAt: null },
              ],
              fetchedAt: '2026-11-30T12:00:00.000Z',
            },
          },
        }),
        { status: 200, headers: { 'Content-Type': 'application/json' } }
      )
    }) as typeof fetch

    try {
      const created: Array<{ command?: string }> = []
      let renderer!: TestRenderer.ReactTestRenderer

      await act(async () => {
        renderer = TestRenderer.create(
          <NewSessionModal
            isOpen
            onClose={() => {}}
            onCreate={(_path, _name, command) => {
              created.push({ command })
            }}
            defaultProjectDir="/base"
            commandPresets={DEFAULT_PRESETS}
            defaultPresetId="claude"
            systemUser="alice"
          />
        )
        await Promise.resolve()
      })

      expect(requestedUrls[0]).toBe('/api/subscription-quotas?systemUser=alice')
      expect(renderer.root.findByProps({ 'data-testid': 'quota-card-claude' })).toBeTruthy()
      expect(renderer.root.findByProps({ 'data-testid': 'quota-card-codex' })).toBeTruthy()
      const agyCard = renderer.root.findByProps({ 'data-testid': 'quota-card-agy' })
      expect(agyCard).toBeTruthy()

      // Clicking the Agy quota card selects the Agy preset
      act(() => {
        agyCard.props.onClick()
      })
      act(() => {
        renderer.root.findByType('form').props.onSubmit({ preventDefault: () => {} })
      })
      expect(created).toEqual([{ command: 'agy' }])

      // Reopening modal within 10 minutes should reuse client cache without fetching again
      await act(async () => {
        renderer.update(
          <NewSessionModal
            isOpen={false}
            onClose={() => {}}
            onCreate={() => {}}
            defaultProjectDir="/base"
            commandPresets={DEFAULT_PRESETS}
            defaultPresetId="claude"
            systemUser="alice"
          />
        )
        renderer.update(
          <NewSessionModal
            isOpen
            onClose={() => {}}
            onCreate={() => {}}
            defaultProjectDir="/base"
            commandPresets={DEFAULT_PRESETS}
            defaultPresetId="claude"
            systemUser="alice"
          />
        )
        await Promise.resolve()
      })
      expect(requestedUrls.length).toBe(1)

      // Refresh button triggers force refresh
      const refreshBtn = renderer.root.findByProps({ 'data-testid': 'quota-refresh-button' })
      await act(async () => {
        refreshBtn.props.onClick()
        await Promise.resolve()
      })
      expect(requestedUrls[1]).toBe('/api/subscription-quotas?systemUser=alice&refresh=1')

      act(() => {
        renderer.unmount()
      })
    } finally {
      globalThis.fetch = originalFetch
    }
  })
})
