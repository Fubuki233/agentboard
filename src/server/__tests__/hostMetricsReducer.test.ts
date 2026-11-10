import { describe, expect, test } from 'bun:test'
import { createSampleReducer } from '../hostMetrics/sampleReducer'

const MIB = 1048576
const T0 = 1_000_000
const T1 = T0 + 2000

const STAT_1 = 'cpu  100 0 100 700 100 0 0 0' // total 1000, idle 800
const STAT_2 = 'cpu  300 0 100 900 100 0 0 0' // total 1400, idle 1000 => 50% busy
const MEM = `MemTotal: 16318464 kB
MemFree: 1234567 kB
MemAvailable: 8123456 kB
Buffers: 345678 kB
Cached: 4567890 kB
SReclaimable: 234567 kB
Shmem: 123456 kB
SwapTotal: 2097148 kB
SwapFree: 2000000 kB
`
const DF = `Filesystem     Type     1024-blocks      Used Available Capacity Mounted on
/dev/sda1      ext4      102687672  41234567  56345678      43% /
tmpfs          tmpfs       8159232         0   8159232       0% /dev/shm
`
const GPU = '0, NVIDIA GeForce RTX 3080, 40, 7080, 10240, 48, 125.13, 320.00, 1710, 2100, 9251, 9501'
const NET_1 = '  eth0:1000000 1 0 0 0 0 0 0 500000 1 0 0 0 0 0 0\n'
const NET_2 = '  eth0:3000000 1 0 0 0 0 0 0 1500000 1 0 0 0 0 0 0\n'

function sections(overrides: Record<string, string | undefined> = {}): Record<string, string> {
  const base: Record<string, string | undefined> = {
    stat: STAT_1,
    mem: MEM,
    load: '0.50 0.40 0.30 1/200 12345',
    cores: '4',
    net: NET_1,
    df: DF,
    gpu: GPU,
    os: 'Linux',
    ...overrides,
  }
  const out: Record<string, string> = {}
  for (const [key, value] of Object.entries(base)) {
    if (value !== undefined) out[key] = value
  }
  return out
}

describe('createSampleReducer', () => {
  test('first sample has null cpu and network', () => {
    const metrics = createSampleReducer().reduce(sections(), T0)
    expect(metrics.cpu).toBeNull()
    expect(metrics.network).toBeNull()
    expect(metrics.sampledAt).toBe(T0)
  })

  test('first sample reports memory, load, cores and disks', () => {
    const metrics = createSampleReducer().reduce(sections(), T0)
    expect(metrics.memory).toEqual({
      totalBytes: 16318464 * 1024,
      usedBytes: (16318464 - 8123456) * 1024,
      availableBytes: 8123456 * 1024,
      cacheBytes: (345678 + 4567890 + 234567 - 123456) * 1024,
      swapTotalBytes: 2097148 * 1024,
      swapUsedBytes: (2097148 - 2000000) * 1024,
    })
    expect(metrics.disks).toEqual([{ mount: '/', totalBytes: 102687672 * 1024, usedBytes: 41234567 * 1024 }])
  })

  test('reads cores and load averages from their sections', () => {
    const reducer = createSampleReducer()
    reducer.reduce(sections(), T0)
    const metrics = reducer.reduce(sections({ stat: STAT_2 }), T1)
    expect(metrics.cpu?.cores).toBe(4)
    expect(metrics.cpu?.load).toEqual([0.5, 0.4, 0.3])
  })

  test('second sample reports cpu percent from the idle and total deltas', () => {
    const reducer = createSampleReducer()
    reducer.reduce(sections(), T0)
    const metrics = reducer.reduce(sections({ stat: STAT_2 }), T1)
    // Δtotal = 400, Δidle = 200 => 50% busy
    expect(metrics.cpu?.percent).toBe(50)
  })

  test('cpu percent is clamped to 100 when idle moves backwards', () => {
    const reducer = createSampleReducer()
    reducer.reduce(sections(), T0)
    // total 1400, idle 700 => Δidle = -100 => raw 125%
    const metrics = reducer.reduce(sections({ stat: 'cpu  400 0 100 600 100 0 0 0' }), T1)
    expect(metrics.cpu?.percent).toBe(100)
  })

  test('keeps the previous cpu value when the total did not advance', () => {
    const reducer = createSampleReducer()
    reducer.reduce(sections(), T0)
    reducer.reduce(sections({ stat: STAT_2 }), T1)
    const metrics = reducer.reduce(sections({ stat: STAT_2 }), T1 + 2000)
    expect(metrics.cpu?.percent).toBe(50)
  })

  test('second sample reports network bytes per second from the delta', () => {
    const reducer = createSampleReducer()
    reducer.reduce(sections({ net: NET_1 }), T0)
    const metrics = reducer.reduce(sections({ net: NET_2 }), T1)
    // rx: 2,000,000 bytes over 2 s; tx: 1,000,000 bytes over 2 s
    expect(metrics.network).toEqual({ rxBytesPerSec: 1000000, txBytesPerSec: 500000 })
  })

  test('negative network deltas (counter reset) report zero', () => {
    const reducer = createSampleReducer()
    reducer.reduce(sections({ net: NET_2 }), T0)
    const metrics = reducer.reduce(sections({ net: NET_1 }), T1)
    expect(metrics.network?.rxBytesPerSec).toBe(0)
    expect(metrics.network?.txBytesPerSec).toBe(0)
  })

  test('disks are kept between samples that have no df section', () => {
    const reducer = createSampleReducer()
    const first = reducer.reduce(sections(), T0)
    const second = reducer.reduce(sections({ df: undefined }), T1)
    expect(second.disks).toEqual(first.disks)
  })

  test('disks are null before the first df sample', () => {
    const reducer = createSampleReducer()
    expect(reducer.reduce(sections({ df: undefined }), T0).disks).toBeNull()
  })

  test('disks are replaced when a later df sample arrives', () => {
    const reducer = createSampleReducer()
    reducer.reduce(sections(), T0)
    const later = DF.replace('41234567', '50000000')
    const metrics = reducer.reduce(sections({ df: later }), T1)
    expect(metrics.disks).toEqual([{ mount: '/', totalBytes: 102687672 * 1024, usedBytes: 50000000 * 1024 }])
  })

  test('gpus come from the gpu section', () => {
    const [gpu] = createSampleReducer().reduce(sections(), T0).gpus ?? []
    expect(gpu).toBeDefined()
    expect(gpu!.utilPercent).toBe(40)
    expect(gpu!.memUsedBytes).toBe(7080 * MIB)
  })

  test('gpus are null when the sample has no gpu section', () => {
    expect(createSampleReducer().reduce(sections({ gpu: undefined }), T0).gpus).toBeNull()
  })

  test('each reducer keeps its own state', () => {
    const a = createSampleReducer()
    const b = createSampleReducer()
    a.reduce(sections(), T0)
    expect(b.reduce(sections({ stat: STAT_2 }), T1).cpu).toBeNull()
  })
})
