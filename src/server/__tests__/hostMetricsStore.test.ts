import { describe, expect, test } from 'bun:test'
import { createMonitorHostStore, validateHostInput, type MonitorHostStore } from '../hostMetrics/hostStore'

/** The store takes validated input; the routes validate before calling add(). */
function addHost(store: MonitorHostStore, raw: Record<string, unknown>) {
  const result = validateHostInput(raw)
  if (!result.ok) throw new Error(`test fixture is invalid: ${result.error}`)
  return store.add(result.value)
}

function fakeSettings(initial: Record<string, string> = {}) {
  const values = new Map<string, string>(Object.entries(initial))
  return {
    values,
    getAppSetting: (key: string) => values.get(key) ?? null,
    setAppSetting: (key: string, value: string) => {
      values.set(key, value)
    },
  }
}

function makeStore(initial: Record<string, string> = {}, envHosts: string[] = []) {
  const settings = fakeSettings(initial)
  const store = createMonitorHostStore({
    getAppSetting: settings.getAppSetting,
    setAppSetting: settings.setAppSetting,
    envHosts,
    localName: 'this-box',
  })
  return { ...settings, store }
}

describe('validateHostInput', () => {
  test('accepts user@host with the default port 22 and host part as name', () => {
    expect(validateHostInput({ target: 'zyh@192.168.100.121' })).toEqual({
      ok: true,
      value: { name: '192.168.100.121', target: 'zyh@192.168.100.121', port: 22 },
    })
  })

  test('accepts a port given as a string', () => {
    const result = validateHostInput({ target: 'zyh@192.168.100.121', port: '2222' })
    expect(result).toMatchObject({ ok: true, value: { port: 2222 } })
  })

  test('accepts a bare hostname and keeps a trimmed name', () => {
    expect(validateHostInput({ name: '  gpu-box  ', target: 'my-server.local' })).toEqual({
      ok: true,
      value: { name: 'gpu-box', target: 'my-server.local', port: 22 },
    })
  })

  test.each([0, 65536, -1, 2.5, 'abc', 'https'])('rejects port %p', (port) => {
    expect(validateHostInput({ target: 'zyh@192.168.100.121', port }).ok).toBe(false)
  })

  test.each(['-oProxyCommand=x', '-foo', '-zyh@host'])('rejects target %s starting with a dash', (target) => {
    expect(validateHostInput({ target }).ok).toBe(false)
  })

  test('rejects a host that starts with a dash after the user part', () => {
    expect(validateHostInput({ target: 'zyh@-host' }).ok).toBe(false)
  })

  test('rejects a target with shell or ssh-option characters', () => {
    expect(validateHostInput({ target: 'zyh@host;rm' }).ok).toBe(false)
    expect(validateHostInput({ target: 'us er@host' }).ok).toBe(false)
  })

  test('rejects a missing or non-string target', () => {
    expect(validateHostInput({}).ok).toBe(false)
    expect(validateHostInput({ target: 42 }).ok).toBe(false)
    expect(validateHostInput(null).ok).toBe(false)
  })

  test('accepts a 32 character name and rejects 33', () => {
    expect(validateHostInput({ name: 'a'.repeat(32), target: 'host1' }).ok).toBe(true)
    expect(validateHostInput({ name: 'a'.repeat(33), target: 'host1' }).ok).toBe(false)
  })

  test('a whitespace-only name defaults to the host part of target', () => {
    expect(validateHostInput({ name: '   ', target: 'zyh@host1' })).toEqual({
      ok: true,
      value: { name: 'host1', target: 'zyh@host1', port: 22 },
    })
  })

  test('rejects a user part longer than 32 characters', () => {
    expect(validateHostInput({ target: `${'u'.repeat(33)}@host1` }).ok).toBe(false)
  })
})

describe('createMonitorHostStore', () => {
  test('lists only the local host when nothing is configured', () => {
    const { store } = makeStore()
    expect(store.list()).toEqual([
      { id: 'local', name: 'this-box', target: 'localhost', port: 0, source: 'local' },
    ])
  })

  test('orders local first, then env hosts, then manual hosts', () => {
    const { store } = makeStore(
      { monitor_hosts: JSON.stringify([{ id: 'ssh:zyh@10.0.0.2:22', name: 'manual', target: 'zyh@10.0.0.2', port: 22, source: 'manual' }]) },
      ['zyh@10.0.0.1']
    )
    const list = store.list()
    expect(list.map((host) => host.source)).toEqual(['local', 'env', 'manual'])
    expect(list[1]).toMatchObject({ id: 'env:zyh@10.0.0.1', target: 'zyh@10.0.0.1', port: 22, source: 'env' })
  })

  test('add() returns a manual host with an ssh:<target>:<port> id and default name', () => {
    const { store } = makeStore()
    const host = addHost(store, { target: 'zyh@192.168.100.121' })
    expect(host).toEqual({
      id: 'ssh:zyh@192.168.100.121:22',
      name: '192.168.100.121',
      target: 'zyh@192.168.100.121',
      port: 22,
      source: 'manual',
    })
    expect(store.list().map((h) => h.id)).toContain('ssh:zyh@192.168.100.121:22')
  })

  test('add() persists manual hosts under the monitor_hosts key', () => {
    const { store, values } = makeStore()
    addHost(store, { name: 'gpu', target: 'zyh@192.168.100.121', port: 2222 })
    const stored = JSON.parse(values.get('monitor_hosts') ?? 'null')
    expect(stored).toEqual([
      expect.objectContaining({ name: 'gpu', target: 'zyh@192.168.100.121', port: 2222 }),
    ])
  })

  test('manual hosts survive a new store over the same settings', () => {
    const first = makeStore()
    addHost(first.store, { target: 'zyh@192.168.100.121' })
    const second = createMonitorHostStore({
      getAppSetting: first.getAppSetting,
      setAppSetting: first.setAppSetting,
      envHosts: [],
      localName: 'this-box',
    })
    expect(second.list().map((h) => h.id)).toEqual(['local', 'ssh:zyh@192.168.100.121:22'])
  })

  test('add() of a duplicate id throws Error("duplicate")', () => {
    const { store } = makeStore()
    addHost(store, { target: 'zyh@192.168.100.121' })
    expect(() => addHost(store, { target: 'zyh@192.168.100.121' })).toThrow('duplicate')
    expect(store.list().filter((h) => h.source === 'manual')).toHaveLength(1)
  })

  test('different ports for the same target are different hosts', () => {
    const { store } = makeStore()
    addHost(store, { target: 'zyh@192.168.100.121', port: 22 })
    addHost(store, { target: 'zyh@192.168.100.121', port: 2222 })
    expect(store.list().filter((h) => h.source === 'manual').map((h) => h.id)).toEqual([
      'ssh:zyh@192.168.100.121:22',
      'ssh:zyh@192.168.100.121:2222',
    ])
  })

  test('remove() deletes a manual host and returns true', () => {
    const { store } = makeStore()
    const host = addHost(store, { target: 'zyh@192.168.100.121' })
    expect(store.remove(host.id)).toBe(true)
    expect(store.list().map((h) => h.id)).toEqual(['local'])
  })

  test('remove() refuses local and env hosts and returns false', () => {
    const { store } = makeStore({}, ['zyh@10.0.0.1'])
    expect(store.remove('local')).toBe(false)
    expect(store.remove('env:zyh@10.0.0.1')).toBe(false)
    expect(store.list().map((h) => h.id)).toEqual(['local', 'env:zyh@10.0.0.1'])
  })

  test('remove() of an unknown id returns false', () => {
    const { store } = makeStore()
    expect(store.remove('ssh:nobody@nowhere:22')).toBe(false)
  })

  test('corrupt stored JSON is treated as no manual hosts', () => {
    const { store } = makeStore({ monitor_hosts: '{not json' }, ['zyh@10.0.0.1'])
    expect(store.list().map((h) => h.source)).toEqual(['local', 'env'])
  })

  test('a corrupt store can still accept a new manual host', () => {
    const { store } = makeStore({ monitor_hosts: '{not json' })
    addHost(store, { target: 'zyh@192.168.100.121' })
    expect(store.list().map((h) => h.id)).toEqual(['local', 'ssh:zyh@192.168.100.121:22'])
  })
})
