import { describe, expect, test } from 'bun:test'
import {
  parseDfKpt,
  parseLoadavg,
  parseMeminfo,
  parseNvidiaSmiCsv,
  parseProcNetDev,
  parseProcStatCpu,
  splitSampleSections,
} from '../hostMetrics/parseSample'

const MIB = 1048576

const NVIDIA_LINE = '0, NVIDIA GeForce RTX 3080, 0, 7080, 10240, 48, 125.13, 320.00, 1710, 2100, 9251, 9501'

const NET_DEV = `Inter-|   Receive                                                |  Transmit
 face |bytes    packets errs drop fifo frame compressed multicast|bytes    packets errs drop fifo colls carrier compressed
    lo: 1000000    8000    0    0    0     0          0         0  1000000    8000    0    0    0     0       0          0
  eth0:9876543   12000    0    0    0     0          0         0  4567890    9000    0    0    0     0       0          0
 wlan0: 1000000    1000    0    0    0     0          0         0   500000    1000    0    0    0     0       0          0
docker0: 999999   9999    0    0    0     0          0         0   888888    9999    0    0    0     0       0          0
veth3f2a1b: 777777   7777    0    0    0     0          0         0   666666    7777    0    0    0     0       0          0
br-7c1d2e: 555555   5555    0    0    0     0          0         0   444444    5555    0    0    0     0       0          0
virbr0: 333333   3333    0    0    0     0          0         0   222222    3333    0    0    0     0       0          0
cni0: 111111   1111    0    0    0     0          0         0   121212    1111    0    0    0     0       0          0
flannel.1: 131313   1313    0    0    0     0          0         0   141414    1414    0    0    0     0       0          0
`

const MEMINFO = `MemTotal:       16318464 kB
MemFree:         1234567 kB
MemAvailable:    8123456 kB
Buffers:          345678 kB
Cached:          4567890 kB
SwapCached:        12345 kB
Active:          5000000 kB
SReclaimable:     234567 kB
Shmem:            123456 kB
SwapTotal:       2097148 kB
SwapFree:        2000000 kB
`

const DF = `Filesystem     Type     1024-blocks      Used Available Capacity Mounted on
/dev/sda1      ext4      102687672  41234567  56345678      43% /
tmpfs          tmpfs       8159232         0   8159232       0% /dev/shm
/dev/sdb1      xfs      1000000000 500000000 500000000      50% /data
`

describe('parseNvidiaSmiCsv', () => {
  test('parses the real query line into typed readings', () => {
    expect(parseNvidiaSmiCsv(NVIDIA_LINE)).toEqual([
      {
        index: 0,
        name: 'NVIDIA GeForce RTX 3080',
        utilPercent: 0,
        memUsedBytes: 7080 * MIB,
        memTotalBytes: 10240 * MIB,
        temperatureC: 48,
        powerW: 125.13,
        powerLimitW: 320,
        coreClockMhz: 1710,
        coreClockMaxMhz: 2100,
        memClockMhz: 9251,
        memClockMaxMhz: 9501,
      },
    ])
  })

  test('returns one reading per GPU line in order', () => {
    const text = [NVIDIA_LINE, NVIDIA_LINE.replace(/^0,/, '1,')].join('\n')
    expect(parseNvidiaSmiCsv(text).map((gpu) => gpu.index)).toEqual([0, 1])
  })

  test('maps [N/A], N/A and [Not Supported] fields to null', () => {
    const line = '1, Tesla T4, [N/A], [N/A], 15360, N/A, [Not Supported], N/A, 585, 1590, 5001, 5001'
    const [gpu] = parseNvidiaSmiCsv(line)
    expect(gpu).toBeDefined()
    expect(gpu!.utilPercent).toBeNull()
    expect(gpu!.memUsedBytes).toBeNull()
    expect(gpu!.memTotalBytes).toBe(15360 * MIB)
    expect(gpu!.temperatureC).toBeNull()
    expect(gpu!.powerW).toBeNull()
    expect(gpu!.powerLimitW).toBeNull()
    expect(gpu!.coreClockMhz).toBe(585)
    expect(gpu!.coreClockMaxMhz).toBe(1590)
    expect(gpu!.memClockMhz).toBe(5001)
  })

  test('ignores blank lines and lines with fewer than 12 fields', () => {
    const text = `\n   \n0, NVIDIA GeForce RTX 3080, 0, 7080\n${NVIDIA_LINE}\n\n`
    expect(parseNvidiaSmiCsv(text).map((gpu) => gpu.name)).toEqual(['NVIDIA GeForce RTX 3080'])
  })

  test('returns an empty list for empty or garbage output', () => {
    expect(parseNvidiaSmiCsv('')).toEqual([])
    expect(parseNvidiaSmiCsv('NVIDIA-SMI has failed because it could not communicate')).toEqual([])
  })
})

describe('parseProcNetDev', () => {
  test('sums receive and transmit bytes over real interfaces only', () => {
    expect(parseProcNetDev(NET_DEV)).toEqual({
      rxBytes: 9876543 + 1000000,
      txBytes: 4567890 + 500000,
    })
  })

  test.each(['lo', 'docker0', 'veth3f2a1b', 'br-7c1d2e', 'virbr0', 'cni0', 'flannel.1'])(
    'excludes the %s interface from the sum',
    (iface) => {
      const text = [
        NET_DEV.split('\n')[0],
        NET_DEV.split('\n')[1],
        `  ${iface}: 999999 1 0 0 0 0 0 0 888888 1 0 0 0 0 0 0`,
        '  eth0:100 1 0 0 0 0 0 0 200 1 0 0 0 0 0 0',
      ].join('\n')
      expect(parseProcNetDev(text)).toEqual({ rxBytes: 100, txBytes: 200 })
    }
  )

  test('returns null when there are no interface lines', () => {
    const headersOnly = NET_DEV.split('\n').slice(0, 2).join('\n')
    expect(parseProcNetDev(headersOnly)).toBeNull()
    expect(parseProcNetDev('')).toBeNull()
  })
})

describe('parseProcStatCpu', () => {
  test('sums the first eight counters and folds iowait into idle', () => {
    // user nice system idle iowait irq softirq steal
    expect(parseProcStatCpu('cpu  4705 150 1120 16250 890 0 20 0 0 0')).toEqual({
      total: 4705 + 150 + 1120 + 16250 + 890 + 0 + 20 + 0,
      idle: 16250 + 890,
    })
  })

  test('returns null for per-core and other lines', () => {
    expect(parseProcStatCpu('cpu0 100 0 100 700 100 0 0 0')).toBeNull()
    expect(parseProcStatCpu('intr 123456 0 0 0')).toBeNull()
    expect(parseProcStatCpu('')).toBeNull()
  })
})

describe('parseMeminfo', () => {
  test('reads the memory and swap totals in kB', () => {
    const parsed = parseMeminfo(MEMINFO)
    expect(parsed).toMatchObject({
      totalKb: 16318464,
      availableKb: 8123456,
      swapTotalKb: 2097148,
      swapFreeKb: 2000000,
    })
  })

  test('cache is Buffers + Cached + SReclaimable - Shmem', () => {
    expect(parseMeminfo(MEMINFO)!.cachedKb).toBe(345678 + 4567890 + 234567 - 123456)
  })

  test('clamps cache at zero when Shmem exceeds the rest', () => {
    const text = 'MemTotal: 1000 kB\nMemAvailable: 500 kB\nBuffers: 0 kB\nCached: 100 kB\nSReclaimable: 0 kB\nShmem: 500 kB\nSwapTotal: 0 kB\nSwapFree: 0 kB\n'
    expect(parseMeminfo(text)!.cachedKb).toBe(0)
  })

  test('returns null without a MemTotal line', () => {
    expect(parseMeminfo('MemAvailable: 500 kB\nCached: 100 kB\n')).toBeNull()
    expect(parseMeminfo('')).toBeNull()
  })
})

describe('parseLoadavg', () => {
  test('reads the three load averages', () => {
    expect(parseLoadavg('0.52 0.58 0.59 1/1234 56789\n')).toEqual([0.52, 0.58, 0.59])
  })

  test('returns null for garbage or empty input', () => {
    expect(parseLoadavg('')).toBeNull()
    expect(parseLoadavg('not a load line')).toBeNull()
  })
})

describe('parseDfKpt', () => {
  test('skips the header and converts kB columns to bytes', () => {
    expect(parseDfKpt(DF)).toEqual([
      {
        fs: '/dev/sda1',
        type: 'ext4',
        mount: '/',
        size: 102687672 * 1024,
        used: 41234567 * 1024,
      },
      {
        fs: 'tmpfs',
        type: 'tmpfs',
        mount: '/dev/shm',
        size: 8159232 * 1024,
        used: 0,
      },
      {
        fs: '/dev/sdb1',
        type: 'xfs',
        mount: '/data',
        size: 1000000000 * 1024,
        used: 500000000 * 1024,
      },
    ])
  })

  test('joins mount columns from the 7th onward with a space', () => {
    const text = `${DF.split('\n')[0]}\n/dev/sdc1 ext4 1000 500 500 50% /mnt/my data\n`
    expect(parseDfKpt(text).map((disk) => disk.mount)).toEqual(['/mnt/my data'])
  })

  test('skips lines with fewer than seven columns', () => {
    const text = `${DF.split('\n')[0]}\n/dev/sda1 ext4 100 50\ngarbage\n/dev/sdb1 ext4 1000 100 900 10% /data\n`
    expect(parseDfKpt(text).map((disk) => disk.mount)).toEqual(['/data'])
  })

  test('returns an empty list for a header-only or empty output', () => {
    expect(parseDfKpt(DF.split('\n')[0] ?? '')).toEqual([])
    expect(parseDfKpt('')).toEqual([])
  })
})

describe('splitSampleSections', () => {
  test('splits a sampler block on @section markers', () => {
    const block = [
      '@stat',
      'cpu  100 0 100 700 100 0 0 0',
      '@mem',
      'MemTotal: 1000 kB',
      '@load',
      '0.10 0.20 0.30 1/2 3',
      '@cores',
      '4',
      '@net',
      '  eth0:1000 1 0 0 0 0 0 0 2000 1 0 0 0 0 0 0',
      '@df',
      DF.trimEnd(),
      '@gpu',
      NVIDIA_LINE,
      '@os',
      'Linux',
    ].join('\n')

    const sections = splitSampleSections(block)
    expect(Object.keys(sections).sort()).toEqual(['cores', 'df', 'gpu', 'load', 'mem', 'net', 'os', 'stat'])
    expect(sections.stat!.trim()).toBe('cpu  100 0 100 700 100 0 0 0')
    expect(sections.mem!.trim()).toBe('MemTotal: 1000 kB')
    expect(sections.load!.trim()).toBe('0.10 0.20 0.30 1/2 3')
    expect(sections.cores!.trim()).toBe('4')
    expect(sections.gpu!.trim()).toBe(NVIDIA_LINE)
    expect(sections.os!.trim()).toBe('Linux')
  })

  test('keeps multi-line section text up to the next marker', () => {
    const sections = splitSampleSections('@df\n/dev/sda1 a b c d e /\n/dev/sdb1 a b c d e /data\n@gpu\n')
    expect(sections.df!.trim().split('\n')).toHaveLength(2)
  })

  test('omits sections that are not in the block', () => {
    const sections = splitSampleSections('@cores\n8\n')
    expect(sections.gpu).toBeUndefined()
    expect(sections.cores!.trim()).toBe('8')
  })

  test('returns an empty record for an empty block', () => {
    expect(splitSampleSections('')).toEqual({})
  })
})
