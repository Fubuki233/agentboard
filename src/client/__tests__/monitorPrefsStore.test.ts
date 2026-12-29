import { afterAll, beforeEach, describe, expect, test } from 'bun:test'

const globalScope = globalThis as unknown as Record<string, unknown>
const HAD_WINDOW = 'window' in globalScope
const HAD_LOCAL_STORAGE = 'localStorage' in globalScope
const originalWindow = globalScope.window
const originalLocalStorage = globalScope.localStorage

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

// zustand persist resolves localStorage when the store is created, so install
// the fake first and restore the globals afterwards (deleting what was absent).
const storage = createStorage()
globalScope.localStorage = storage
globalScope.window = { localStorage: storage }

const { useMonitorPrefsStore } = await import('../stores/monitorPrefsStore')

afterAll(() => {
  if (HAD_WINDOW) globalScope.window = originalWindow
  else delete globalScope.window
  if (HAD_LOCAL_STORAGE) globalScope.localStorage = originalLocalStorage
  else delete globalScope.localStorage
})

// Captured before any test mutates the store, so these are the real defaults.
const INITIAL_STATE = useMonitorPrefsStore.getState()

const DEFAULT_METRICS = ['cpu', 'ram', 'disk'] as const

beforeEach(() => {
  storage.clear()
  useMonitorPrefsStore.setState({
    gpuMode: 'avg',
    layout: 'list',
    chartHostId: null,
    foldedHostIds: [],
    pinnedHostIds: [],
    metricsByHost: {},
    followTerminalHost: true,
    pinsCustomized: false,
  })
})

describe('monitorPrefsStore defaults', () => {
  test('the initial store state uses the documented defaults', () => {
    expect(INITIAL_STATE.layout).toBe('list')
    expect(INITIAL_STATE.chartHostId).toBeNull()
    expect(INITIAL_STATE.foldedHostIds).toEqual([])
    expect(INITIAL_STATE.gpuMode).toBe('avg')
    expect(INITIAL_STATE.followTerminalHost).toBe(true)
    expect(INITIAL_STATE.pinnedHostIds).toEqual([])
    expect(INITIAL_STATE.metricsByHost).toEqual({})
    expect(INITIAL_STATE.pinsCustomized).toBe(false)
  })
})

describe('togglePin', () => {
  test('marks the pins as customized', () => {
    expect(useMonitorPrefsStore.getState().pinsCustomized).toBe(false)
    useMonitorPrefsStore.getState().togglePin('a')
    expect(useMonitorPrefsStore.getState().pinsCustomized).toBe(true)
  })

  test('pins hosts in order', () => {
    const { togglePin } = useMonitorPrefsStore.getState()
    togglePin('a')
    useMonitorPrefsStore.getState().togglePin('b')
    expect(useMonitorPrefsStore.getState().pinnedHostIds).toEqual(['a', 'b'])
  })

  test('pinning a third host drops the oldest pin', () => {
    useMonitorPrefsStore.getState().togglePin('a')
    useMonitorPrefsStore.getState().togglePin('b')
    useMonitorPrefsStore.getState().togglePin('c')
    expect(useMonitorPrefsStore.getState().pinnedHostIds).toEqual(['b', 'c'])
  })

  test('toggling a pinned host unpins it', () => {
    useMonitorPrefsStore.getState().togglePin('a')
    useMonitorPrefsStore.getState().togglePin('b')
    useMonitorPrefsStore.getState().togglePin('a')
    expect(useMonitorPrefsStore.getState().pinnedHostIds).toEqual(['b'])
  })
})

describe('toggleMetric', () => {
  test('a host without an entry starts from the fallback and toggles one key', () => {
    useMonitorPrefsStore.getState().toggleMetric('h1', 'net', [...DEFAULT_METRICS])
    expect(useMonitorPrefsStore.getState().metricsByHost.h1).toEqual(['cpu', 'ram', 'disk', 'net'])
  })

  test('toggling a selected key removes it, seeded from the fallback', () => {
    useMonitorPrefsStore.getState().toggleMetric('h1', 'cpu', [...DEFAULT_METRICS])
    expect(useMonitorPrefsStore.getState().metricsByHost.h1).toEqual(['ram', 'disk'])
  })

  test('a fifth metric is a no-op (max 4 per host)', () => {
    const { toggleMetric } = useMonitorPrefsStore.getState()
    toggleMetric('h1', 'net', [...DEFAULT_METRICS])
    useMonitorPrefsStore.getState().toggleMetric('h1', 'load', [...DEFAULT_METRICS])
    expect(useMonitorPrefsStore.getState().metricsByHost.h1).toEqual(['cpu', 'ram', 'disk', 'net'])
  })

  test('after removing one, a new metric can be added again', () => {
    useMonitorPrefsStore.getState().toggleMetric('h1', 'net', [...DEFAULT_METRICS])
    useMonitorPrefsStore.getState().toggleMetric('h1', 'load', [...DEFAULT_METRICS])
    useMonitorPrefsStore.getState().toggleMetric('h1', 'cpu', [...DEFAULT_METRICS])
    useMonitorPrefsStore.getState().toggleMetric('h1', 'load', [...DEFAULT_METRICS])
    expect(useMonitorPrefsStore.getState().metricsByHost.h1).toEqual(['ram', 'disk', 'net', 'load'])
  })

  test('toggling one host does not touch another host', () => {
    useMonitorPrefsStore.getState().toggleMetric('h1', 'cpu', [...DEFAULT_METRICS])
    useMonitorPrefsStore.getState().toggleMetric('h2', 'gpu', ['gpu', 'vram', 'gpuTemp'])
    expect(useMonitorPrefsStore.getState().metricsByHost.h1).toEqual(['ram', 'disk'])
    expect(useMonitorPrefsStore.getState().metricsByHost.h2).toEqual(['vram', 'gpuTemp'])
  })
})

describe('moveMetric', () => {
  beforeEach(() => {
    useMonitorPrefsStore.setState({ metricsByHost: { h1: ['cpu', 'ram', 'disk', 'net'] } })
  })

  test('moves a key to a later index', () => {
    useMonitorPrefsStore.getState().moveMetric('h1', 0, 2)
    expect(useMonitorPrefsStore.getState().metricsByHost.h1).toEqual(['ram', 'disk', 'cpu', 'net'])
  })

  test('moves a key to an earlier index', () => {
    useMonitorPrefsStore.getState().moveMetric('h1', 3, 0)
    expect(useMonitorPrefsStore.getState().metricsByHost.h1).toEqual(['net', 'cpu', 'ram', 'disk'])
  })

  test('keeps the list length unchanged', () => {
    useMonitorPrefsStore.getState().moveMetric('h1', 1, 3)
    expect(useMonitorPrefsStore.getState().metricsByHost.h1).toHaveLength(4)
  })
})

describe('machine views', () => {
  test('toggleFold folds and unfolds one machine', () => {
    useMonitorPrefsStore.getState().toggleFold('a')
    useMonitorPrefsStore.getState().toggleFold('b')
    useMonitorPrefsStore.getState().toggleFold('a')
    expect(useMonitorPrefsStore.getState().foldedHostIds).toEqual(['b'])
  })

  test('showChart shows the large charts of one machine', () => {
    useMonitorPrefsStore.getState().showChart('h1')
    expect(useMonitorPrefsStore.getState()).toMatchObject({ layout: 'chart', chartHostId: 'h1' })
  })
})

describe('migration', () => {
  test('an old unversioned state turns cards into avg and keeps pins and metrics', () => {
    const migrate = useMonitorPrefsStore.persist.getOptions().migrate as unknown as (
      persisted: unknown,
      version: number
    ) => Record<string, unknown>
    const migrated = migrate(
      {
        density: 'standard',
        gpuMode: 'cards',
        pinnedHostIds: ['a'],
        pinsCustomized: true,
        metricsByHost: { a: ['cpu', 'net'] },
      },
      0
    )
    expect(migrated).toMatchObject({
      gpuMode: 'avg',
      pinnedHostIds: ['a'],
      pinsCustomized: true,
      metricsByHost: { a: ['cpu', 'net'] },
      layout: 'list',
    })
    expect('density' in migrated).toBe(false)
  })
})

describe('set and persistence', () => {
  test('set() merges partial state', () => {
    useMonitorPrefsStore.getState().set({ gpuMode: 'max', followTerminalHost: false })
    const state = useMonitorPrefsStore.getState()
    expect(state.gpuMode).toBe('max')
    expect(state.followTerminalHost).toBe(false)
    expect(state.layout).toBe('list')
  })

  test('changes are written to localStorage under agentboard-monitor-prefs', async () => {
    // A fresh module instance binds persist to the fake storage installed above,
    // even when another test file already loaded the cached module.
    const freshPath = '../stores/monitorPrefsStore?persist-test'
    const { useMonitorPrefsStore: fresh } = (await import(freshPath)) as typeof import('../stores/monitorPrefsStore')
    storage.clear()
    fresh.getState().set({ gpuMode: 'max' })
    const raw = storage.getItem('agentboard-monitor-prefs')
    expect(raw).not.toBeNull()
    const parsed = JSON.parse(raw!) as { state: { gpuMode: string } }
    expect(parsed.state.gpuMode).toBe('max')
  })
})
