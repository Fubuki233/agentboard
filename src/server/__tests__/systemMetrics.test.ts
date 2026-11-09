import { describe, expect, test } from 'bun:test'
import { createSystemMetricsSampler, selectDisks } from '../systemMetrics'

type RawFs = { fs: string; type: string; mount: string; size: number; used: number }

const GB = 1024 ** 3

function fs(mount: string, size: number, used: number, type = 'ext4', name = mount): RawFs {
  return { fs: name, type, mount, size, used }
}

describe('selectDisks', () => {
  test('keeps a normal disk as total and used bytes', () => {
    expect(selectDisks([fs('/', 100 * GB, 40 * GB)])).toEqual([
      { mount: '/', totalBytes: 100 * GB, usedBytes: 40 * GB },
    ])
  })

  test('drops zero or negative sizes', () => {
    const disks = selectDisks([fs('/', 0, 0), fs('/data', -1, 0), fs('/home', 10, 5)])
    expect(disks.map((disk) => disk.mount)).toEqual(['/home'])
  })

  test.each(['overlay', 'tmpfs', 'devtmpfs', 'squashfs'])('drops %s filesystems', (type) => {
    expect(selectDisks([fs('/x', 10 * GB, 1 * GB, type), fs('/', 10 * GB, 2 * GB)]).map((d) => d.mount)).toEqual(['/'])
  })

  test.each(['/usr/lib', '/boot/efi', '/snap', '/run', '/sys', '/proc', '/dev'])('drops mounts under %s', (prefix) => {
    const disks = selectDisks([fs(`${prefix}/inner`, 10 * GB, 1 * GB), fs('/', 10 * GB, 2 * GB)])
    expect(disks.map((disk) => disk.mount)).toEqual(['/'])
  })

  test('filesystems with identical size and used are one disk, keeping the shortest mount', () => {
    const disks = selectDisks([
      fs('/mnt/wsl/long/path', 50 * GB, 20 * GB, 'ext4', 'bind'),
      fs('/data', 50 * GB, 20 * GB, 'ext4', 'bind'),
    ])
    expect(disks).toEqual([{ mount: '/data', totalBytes: 50 * GB, usedBytes: 20 * GB }])
  })

  test('root sorts first, then by highest used ratio', () => {
    const disks = selectDisks([
      fs('/a', 100 * GB, 10 * GB),
      fs('/b', 100 * GB, 90 * GB),
      fs('/', 100 * GB, 50 * GB),
    ])
    expect(disks.map((disk) => disk.mount)).toEqual(['/', '/b', '/a'])
  })

  test('is capped at the limit, default 6', () => {
    const raw = Array.from({ length: 9 }, (_, i) => fs(`/m${i}`, (i + 1) * GB, GB))
    expect(selectDisks(raw)).toHaveLength(6)
    expect(selectDisks(raw, 2)).toHaveLength(2)
  })

  test('an empty input gives an empty list', () => {
    expect(selectDisks([])).toEqual([])
  })
})

const MEM = { total: 16 * GB, active: 6 * GB, available: 9 * GB, buffcache: 2 * GB, swaptotal: 4 * GB, swapused: GB }

function makeSource(overrides: Partial<Parameters<typeof createSystemMetricsSampler>[0]> = {}) {
  let fsCalls = 0
  const source = {
    currentLoad: async () => ({ currentLoad: 37.5 }),
    mem: async () => MEM,
    fsSize: async (): Promise<RawFs[]> => {
      fsCalls += 1
      return [fs('/', 100 * GB, 40 * GB)]
    },
    loadavg: () => [1.5, 1.25, 1],
    cores: () => 8,
    ...overrides,
  }
  return { source, fsCalls: () => fsCalls }
}

describe('createSystemMetricsSampler', () => {
  test('reports cpu percent, cores and load averages', async () => {
    const { source } = makeSource()
    const metrics = await createSystemMetricsSampler(source, { now: () => 1000 }).sample()
    expect(metrics.sampledAt).toBe(1000)
    // Rounding of percent is not specified; accept the source value to within a whole point.
    expect(Math.abs((metrics.cpu?.percent ?? NaN) - 37.5)).toBeLessThanOrEqual(1)
    expect(metrics.cpu?.cores).toBe(8)
    expect(metrics.cpu?.load).toEqual([1.5, 1.25, 1])
  })

  test('memory uses active as usedBytes and maps the rest', async () => {
    const { source } = makeSource()
    const metrics = await createSystemMetricsSampler(source).sample()
    expect(metrics.memory).toEqual({
      totalBytes: 16 * GB,
      usedBytes: 6 * GB,
      availableBytes: 9 * GB,
      cacheBytes: 2 * GB,
      swapTotalBytes: 4 * GB,
      swapUsedBytes: GB,
    })
  })

  test('a failing cpu source gives null cpu and still reports memory', async () => {
    const { source } = makeSource({
      currentLoad: async () => {
        throw new Error('no cpu')
      },
    })
    const metrics = await createSystemMetricsSampler(source).sample()
    expect(metrics.cpu).toBeNull()
    expect(metrics.memory).not.toBeNull()
  })

  test('a failing memory source gives null memory and still reports cpu', async () => {
    const { source } = makeSource({
      mem: async () => {
        throw new Error('no mem')
      },
    })
    const metrics = await createSystemMetricsSampler(source).sample()
    expect(metrics.memory).toBeNull()
    expect(metrics.cpu).not.toBeNull()
  })

  test('a source that never resolves times out to null', async () => {
    const { source } = makeSource({ currentLoad: () => new Promise(() => {}) })
    const metrics = await createSystemMetricsSampler(source, { timeoutMs: 20 }).sample()
    expect(metrics.cpu).toBeNull()
    expect(metrics.memory).not.toBeNull()
  })

  test('disks are null before any successful fsSize', async () => {
    const { source } = makeSource({
      fsSize: async () => {
        throw new Error('df failed')
      },
    })
    const metrics = await createSystemMetricsSampler(source).sample()
    expect(metrics.disks).toBeNull()
  })

  test('fsSize is called on the first sample, then only after diskIntervalMs', async () => {
    const { source, fsCalls } = makeSource()
    let clock = 0
    const sampler = createSystemMetricsSampler(source, { diskIntervalMs: 1000, now: () => clock })
    await sampler.sample()
    expect(fsCalls()).toBe(1)
    clock = 500
    await sampler.sample()
    expect(fsCalls()).toBe(1)
    clock = 1000
    await sampler.sample()
    expect(fsCalls()).toBe(2)
  })

  test('a failing fsSize keeps the last good disks', async () => {
    let fail = false
    const { source } = makeSource({
      fsSize: async () => {
        if (fail) throw new Error('df failed')
        return [fs('/', 100 * GB, 40 * GB)]
      },
    })
    let clock = 0
    const sampler = createSystemMetricsSampler(source, { diskIntervalMs: 10, now: () => clock })
    const first = await sampler.sample()
    expect(first.disks).toEqual([{ mount: '/', totalBytes: 100 * GB, usedBytes: 40 * GB }])
    fail = true
    clock = 100
    const second = await sampler.sample()
    expect(second.disks).toEqual(first.disks)
  })

  test('a sample while one is in flight returns the same promise', () => {
    const { source } = makeSource()
    const sampler = createSystemMetricsSampler(source)
    const a = sampler.sample()
    const b = sampler.sample()
    expect(b).toBe(a)
  })
})
