import { afterEach, beforeEach, describe, expect, test } from 'bun:test'
import TestRenderer, { act } from 'react-test-renderer'
import SettingsModal from '../components/SettingsModal'
import { Switch } from '../components/Switch'
import {
  DEFAULT_PRESETS,
  DEFAULT_PROJECT_DIR,
  useSettingsStore,
} from '../stores/settingsStore'
import { useThemeStore } from '../stores/themeStore'

const globalAny = globalThis as typeof globalThis & {
  localStorage?: Storage
  Notification?: typeof Notification
}

const originalLocalStorage = globalAny.localStorage
const originalNotification = globalAny.Notification

function createStorage(): Storage {
  const store = new Map<string, string>()
  return {
    getItem: (key: string) => store.get(key) ?? null,
    setItem: (key: string, value: string) => {
      store.set(key, value)
    },
    removeItem: (key: string) => {
      store.delete(key)
    },
    clear: () => {
      store.clear()
    },
    key: (index: number) => Array.from(store.keys())[index] ?? null,
    get length() {
      return store.size
    },
  } as Storage
}

beforeEach(() => {
  globalAny.localStorage = createStorage()
  useSettingsStore.setState({
    selectedSystemUser: null,
    defaultProjectDir: '/projects',
    defaultCommand: 'codex',
    commandPresets: DEFAULT_PRESETS,
    defaultPresetId: 'codex',
    lastProjectPath: null,
    recentPaths: [],
    systemUserPaths: {},
    sessionSortMode: 'created',
    sessionSortDirection: 'desc',
    showProjectName: true,
    showLastUserMessage: true,
    showSessionIdPrefix: false,
    hostFilters: [],
  })
  useThemeStore.setState({ theme: 'dark' })
})

afterEach(() => {
  globalAny.localStorage = originalLocalStorage
  globalAny.Notification = originalNotification
  useSettingsStore.setState({
    selectedSystemUser: null,
    defaultProjectDir: DEFAULT_PROJECT_DIR,
    defaultCommand: 'claude',
    commandPresets: DEFAULT_PRESETS,
    defaultPresetId: 'claude',
    lastProjectPath: null,
    recentPaths: [],
    systemUserPaths: {},
    sessionSortMode: 'created',
    sessionSortDirection: 'desc',
    showProjectName: true,
    showLastUserMessage: true,
    showSessionIdPrefix: false,
    hostFilters: [],
  })
  useThemeStore.setState({ theme: 'dark' })
})

describe('SettingsModal', () => {
  test('shows an explicit browser notification permission action', async () => {
    let permission: NotificationPermission = 'default'
    let permissionRequests = 0
    class FakeNotification {
      static get permission() {
        return permission
      }

      static async requestPermission(): Promise<NotificationPermission> {
        permissionRequests += 1
        permission = 'granted'
        return permission
      }
    }
    globalAny.Notification = FakeNotification as unknown as typeof Notification
    const originalFetch = globalThis.fetch
    globalThis.fetch = (async () => new Response(JSON.stringify({ enabled: true }), {
      status: 200,
      headers: { 'content-type': 'application/json' },
    })) as unknown as typeof fetch

    let renderer!: TestRenderer.ReactTestRenderer
    try {
      await act(async () => {
        renderer = TestRenderer.create(
          <SettingsModal isOpen onClose={() => {}} />
        )
      })
      const allowButton = renderer.root.findAllByType('button').find(
        (button) => button.children.join('') === 'Allow browser notifications'
      )
      expect(allowButton).toBeDefined()
      expect(permissionRequests).toBe(0)

      await act(async () => {
        allowButton!.props.onClick()
        await Promise.resolve()
      })

      expect(permissionRequests).toBe(1)
      expect(renderer.root.findAll((node) =>
        node.type === 'p' && node.children.join('') === 'Windows system notifications are allowed through this browser.'
      )).toHaveLength(1)
    } finally {
      renderer.unmount()
      globalThis.fetch = originalFetch
    }
  })

  test('offers a recovery action after browser notification permission was denied', async () => {
    let permission: NotificationPermission = 'denied'
    let permissionRequests = 0
    class FakeNotification {
      static get permission() {
        return permission
      }

      static async requestPermission(): Promise<NotificationPermission> {
        permissionRequests += 1
        if (permission === 'denied') return permission
        permission = 'granted'
        return permission
      }
    }
    globalAny.Notification = FakeNotification as unknown as typeof Notification
    const originalFetch = globalThis.fetch
    globalThis.fetch = (async () => new Response(JSON.stringify({ enabled: true }), {
      status: 200,
      headers: { 'content-type': 'application/json' },
    })) as unknown as typeof fetch

    let renderer!: TestRenderer.ReactTestRenderer
    try {
      await act(async () => {
        renderer = TestRenderer.create(
          <SettingsModal isOpen onClose={() => {}} />
        )
      })
      const retryButton = renderer.root.findAllByType('button').find(
        (button) => button.children.join('') === 'Request notification permission again'
      )
      expect(retryButton).toBeDefined()
      expect(renderer.root.findAll((node) =>
        node.type === 'p' && node.children.join('').startsWith('This browser is blocking Windows system notifications.')
      )).toHaveLength(1)

      await act(async () => {
        retryButton!.props.onClick()
        await Promise.resolve()
      })
      expect(permissionRequests).toBe(1)

      permission = 'default'
      await act(async () => {
        retryButton!.props.onClick()
        await Promise.resolve()
      })

      expect(permissionRequests).toBe(2)
      expect(renderer.root.findAll((node) =>
        node.type === 'p' && node.children.join('') === 'Windows system notifications are allowed through this browser.'
      )).toHaveLength(1)
    } finally {
      renderer.unmount()
      globalThis.fetch = originalFetch
    }
  })

  test('switches the cloud-scoped server user only after saving settings', async () => {
    const originalFetch = globalThis.fetch
    globalThis.fetch = (async (input: RequestInfo | URL) => {
      const payload = String(input).includes('history-max-age-hours')
        ? { hours: 24 }
        : { enabled: true }
      return new Response(JSON.stringify(payload), {
        status: 200,
        headers: { 'content-type': 'application/json' },
      })
    }) as typeof fetch
    useSettingsStore.getState().setSelectedSystemUser('zyh')
    useSettingsStore.setState({
      systemUserPaths: {
        zyh: {
          defaultProjectDir: '/home/zyh/code',
          lastProjectPath: '/home/zyh/code/agentboard',
          recentPaths: ['/home/zyh/code/agentboard'],
        },
        sr: {
          defaultProjectDir: '/home/sr/work',
          lastProjectPath: null,
          recentPaths: [],
        },
      },
    })
    const changed: string[] = []

    let renderer!: TestRenderer.ReactTestRenderer
    try {
      await act(async () => {
        renderer = TestRenderer.create(
          <SettingsModal
            isOpen
            onClose={() => {}}
            systemUsers={['zyh', 'sr']}
            systemUser="zyh"
            onSystemUserChange={(username) => changed.push(username)}
          />
        )
        await Promise.resolve()
      })

      const select = renderer.root.findByProps({ 'aria-label': 'Server user' })
      await act(async () => {
        select.props.onChange({ target: { value: 'sr' } })
      })
      expect(useSettingsStore.getState().selectedSystemUser).toBe('zyh')
      expect(renderer.root.findAllByType('input')[0].props.value).toBe('/home/sr/work')

      const form = renderer.root.findByType('form')
      await act(async () => {
        form.props.onSubmit({ preventDefault: () => {} })
      })

      expect(useSettingsStore.getState().selectedSystemUser).toBe('sr')
      expect(useSettingsStore.getState().systemUserPaths.sr.defaultProjectDir).toBe('/home/sr/work')
      expect(useSettingsStore.getState().systemUserPaths.zyh.defaultProjectDir).toBe('/home/zyh/code')
      expect(changed).toEqual(['sr'])
    } finally {
      renderer?.unmount()
      globalThis.fetch = originalFetch
    }
  })

  test('keeps terminal colors disabled until the initial setting loads', async () => {
    const originalFetch = globalThis.fetch
    let resolveTerminalColors!: (response: Response) => void
    const terminalColorsResponse = new Promise<Response>((resolve) => {
      resolveTerminalColors = resolve
    })

    globalThis.fetch = (async (input: RequestInfo | URL) => {
      const url = String(input)
      if (url === '/api/settings/terminal-colors') {
        return terminalColorsResponse
      }
      const payload = url.includes('history-max-age-hours')
        ? { hours: 24 }
        : { enabled: true }
      return new Response(JSON.stringify(payload), {
        status: 200,
        headers: { 'content-type': 'application/json' },
      })
    }) as typeof fetch

    let renderer!: TestRenderer.ReactTestRenderer
    try {
      await act(async () => {
        renderer = TestRenderer.create(
          <SettingsModal isOpen onClose={() => {}} />
        )
        await Promise.resolve()
      })

      const findColorSwitch = () => {
        const colorSwitch = renderer.root
          .findAllByType(Switch)
          .find((component) => component.props.ariaLabel === 'Enable terminal colors')
        if (!colorSwitch) throw new Error('Expected terminal colors switch')
        return colorSwitch
      }

      expect(findColorSwitch().props.disabled).toBe(true)

      await act(async () => {
        resolveTerminalColors(new Response(JSON.stringify({ enabled: false }), {
          status: 200,
          headers: { 'content-type': 'application/json' },
        }))
        await terminalColorsResponse
        await Promise.resolve()
      })

      expect(findColorSwitch().props.checked).toBe(false)
      expect(findColorSwitch().props.disabled).toBe(false)
    } finally {
      renderer?.unmount()
      globalThis.fetch = originalFetch
    }
  })

  test('loads and updates the global terminal colors setting', async () => {
    const originalFetch = globalThis.fetch
    const requests: Array<{ url: string; method: string; body: string | null }> = []
    globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input)
      const method = init?.method ?? 'GET'
      requests.push({
        url,
        method,
        body: typeof init?.body === 'string' ? init.body : null,
      })
      const payload = url.includes('history-max-age-hours')
        ? { hours: 24 }
        : { enabled: true }
      return new Response(JSON.stringify(payload), {
        status: 200,
        headers: { 'content-type': 'application/json' },
      })
    }) as typeof fetch

    let renderer!: TestRenderer.ReactTestRenderer
    try {
      await act(async () => {
        renderer = TestRenderer.create(
          <SettingsModal isOpen onClose={() => {}} />
        )
        await Promise.resolve()
      })

      const colorSwitch = renderer.root
        .findAllByType(Switch)
        .find((component) => component.props.ariaLabel === 'Enable terminal colors')
      if (!colorSwitch) {
        throw new Error('Expected terminal colors switch')
      }
      expect(colorSwitch.props.checked).toBe(true)

      await act(async () => {
        colorSwitch.props.onCheckedChange(false)
        await Promise.resolve()
      })

      expect(requests).toContainEqual({
        url: '/api/settings/terminal-colors',
        method: 'PUT',
        body: JSON.stringify({ enabled: false }),
      })
    } finally {
      renderer?.unmount()
      globalThis.fetch = originalFetch
    }
  })

  test('submits trimmed values and falls back to defaults', () => {
    let closed = 0
    let renderer!: TestRenderer.ReactTestRenderer

    act(() => {
      renderer = TestRenderer.create(
        <SettingsModal isOpen onClose={() => { closed += 1 }} />
      )
    })

    const inputs = renderer.root.findAllByType('input')
    const dirInput = inputs[0]

    act(() => {
      dirInput.props.onChange({ target: { value: '   ' } })
    })

    const statusButton = renderer.root
      .findAllByType('button')
      .find((button) => button.props.children === 'Status')

    if (!statusButton) {
      throw new Error('Expected status button')
    }

    act(() => {
      statusButton.props.onClick()
    })

    const form = renderer.root.findByType('form')

    act(() => {
      form.props.onSubmit({ preventDefault: () => {} })
    })

    const state = useSettingsStore.getState()
    expect(state.defaultProjectDir).toBe(DEFAULT_PROJECT_DIR)
    expect(state.sessionSortMode).toBe('status')
    expect(state.sessionSortDirection).toBe('desc')
    expect(state.commandPresets.length).toBe(DEFAULT_PRESETS.length)
    expect(closed).toBe(1)

    act(() => {
      renderer.unmount()
    })
  })

  test('resets draft values when reopened', () => {
    let renderer!: TestRenderer.ReactTestRenderer
    const onClose = () => {}

    act(() => {
      renderer = TestRenderer.create(
        <SettingsModal isOpen onClose={onClose} />
      )
    })

    let inputs = renderer.root.findAllByType('input')
    const dirInput = inputs[0]

    act(() => {
      dirInput.props.onChange({ target: { value: '/dirty' } })
    })

    act(() => {
      useSettingsStore.setState({
        defaultProjectDir: '/next',
        defaultPresetId: 'claude',
        sessionSortMode: 'status',
        sessionSortDirection: 'asc',
      })
    })

    act(() => {
      renderer.update(<SettingsModal isOpen={false} onClose={onClose} />)
    })

    act(() => {
      renderer.update(<SettingsModal isOpen onClose={onClose} />)
    })

    inputs = renderer.root.findAllByType('input')
    expect(inputs[0].props.value).toBe('/next')

    const statusButton = renderer.root
      .findAllByType('button')
      .find((button) => button.props.children === 'Status')

    if (!statusButton) {
      throw new Error('Expected status button')
    }

    expect(statusButton.props.className).toContain('btn-primary')

    act(() => {
      renderer.unmount()
    })
  })

  test('updates preset command', () => {
    let renderer!: TestRenderer.ReactTestRenderer

    act(() => {
      renderer = TestRenderer.create(
        <SettingsModal isOpen onClose={() => {}} />
      )
    })

    // Find the command input for Claude preset (first preset)
    const inputs = renderer.root.findAllByType('input')
    // Select Claude by its current command so this stays stable as built-in presets grow.
    const claudeCommandInput = inputs.find((input) =>
      input.props.value === 'claude'
    )

    if (!claudeCommandInput) {
      throw new Error('Expected command input')
    }

    act(() => {
      claudeCommandInput.props.onChange({ target: { value: 'claude --model opus' } })
    })

    const form = renderer.root.findByType('form')

    act(() => {
      form.props.onSubmit({ preventDefault: () => {} })
    })

    const state = useSettingsStore.getState()
    const claudePreset = state.commandPresets.find(p => p.id === 'claude')
    expect(claudePreset?.command).toBe('claude --model opus')

    act(() => {
      renderer.unmount()
    })
  })

  test('sends and confirms a native Windows test notification', async () => {
    const originalFetch = globalThis.fetch
    globalThis.fetch = (async (input: RequestInfo | URL) => {
      const url = String(input)
      const payload = url.includes('/api/notifications/windows/test')
        ? { delivered: true }
        : url.includes('/api/notifications/windows/status')
          ? { available: true, reason: null }
          : url.includes('history-max-age-hours')
            ? { hours: 24 }
            : { enabled: true }
      return new Response(JSON.stringify(payload), {
        status: 200,
        headers: { 'content-type': 'application/json' },
      })
    }) as typeof fetch

    let renderer!: TestRenderer.ReactTestRenderer
    try {
      await act(async () => {
        renderer = TestRenderer.create(
          <SettingsModal isOpen onClose={() => {}} />
        )
      })

      const testButton = renderer.root
        .findAllByType('button')
        .find((button) => button.props.children === 'Test')
      if (!testButton) throw new Error('Expected notification test button')

      await act(async () => {
        testButton.props.onClick()
        await Promise.resolve()
      })

      const status = renderer.root
        .findAllByProps({ role: 'status' })
        .find((candidate) => candidate.props.children ===
          'Browser delivery was unavailable; the Windows native fallback sent the notification.'
        )
      if (!status) throw new Error('Expected notification delivery status')
      expect(status.props.children).toBe(
        'Browser delivery was unavailable; the Windows native fallback sent the notification.'
      )
    } finally {
      globalThis.fetch = originalFetch
      if (renderer) {
        act(() => renderer.unmount())
      }
    }
  })

  test('distinguishes allowed permission from a failed notification delivery', async () => {
    class FakeNotification {
      static permission: NotificationPermission = 'granted'

      constructor() {
        throw new Error('Windows rejected the notification')
      }
    }
    globalAny.Notification = FakeNotification as unknown as typeof Notification
    const originalFetch = globalThis.fetch
    globalThis.fetch = (async (input: RequestInfo | URL) => {
      const url = String(input)
      const payload = url.includes('/api/notifications/windows/test')
        ? { available: true, delivered: false, reason: 'process-failed' }
        : url.includes('/api/notifications/windows/status')
          ? { available: false, reason: 'interop-unavailable' }
          : url.includes('history-max-age-hours')
            ? { hours: 24 }
            : { enabled: true }
      return new Response(JSON.stringify(payload), {
        status: 200,
        headers: { 'content-type': 'application/json' },
      })
    }) as typeof fetch

    let renderer!: TestRenderer.ReactTestRenderer
    try {
      await act(async () => {
        renderer = TestRenderer.create(
          <SettingsModal isOpen onClose={() => {}} />
        )
      })

      const testButton = renderer.root
        .findAllByType('button')
        .find((button) => button.props.children === 'Test')
      if (!testButton) throw new Error('Expected notification test button')

      await act(async () => {
        testButton.props.onClick()
        await Promise.resolve()
      })

      expect(renderer.root.findAllByProps({ role: 'status' }).some(
        (candidate) => candidate.props.children ===
          'Notification permission is granted, but delivery failed. Check Windows Focus Assist and browser notification settings.'
      )).toBe(true)
      expect(renderer.root.findAllByProps({ role: 'status' }).some(
        (candidate) => candidate.props.children ===
          'Windows system notifications are allowed through this browser.'
      )).toBe(true)
    } finally {
      globalThis.fetch = originalFetch
      if (renderer) {
        act(() => renderer.unmount())
      }
    }
  })

  test('U6 Edit profile button shows only when onEditSlotProfile is given and calls it', async () => {
    const originalFetch = globalThis.fetch
    globalThis.fetch = (async () => Response.json({ enabled: true, hours: 24 })) as unknown as typeof fetch
    const find = (r: TestRenderer.ReactTestRenderer) =>
      r.root.findAllByType('button').find((b) => b.children.join('') === 'Edit profile')
    let r!: TestRenderer.ReactTestRenderer
    try {
      await act(async () => {
        r = TestRenderer.create(
          <SettingsModal isOpen onClose={() => {}} slotName="Work" onSwitchSlot={() => {}} />
        )
      })
      expect(find(r)).toBeUndefined()
      r.unmount()

      let edits = 0
      await act(async () => {
        r = TestRenderer.create(
          <SettingsModal
            isOpen
            onClose={() => {}}
            slotName="Work"
            onSwitchSlot={() => {}}
            onEditSlotProfile={() => edits++}
          />
        )
      })
      expect(find(r)).toBeDefined()
      act(() => find(r)!.props.onClick())
      expect(edits).toBe(1)
    } finally {
      r.unmount()
      globalThis.fetch = originalFetch
    }
  })
})
