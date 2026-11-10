import { afterEach, describe, expect, test } from 'bun:test'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import type { MonitorHost } from '../../shared/types'
import { REMOTE_SAMPLER_SCRIPT, buildSshArgs } from '../hostMetrics/remoteScript'

const SSH_HOST: MonitorHost = {
  id: 'ssh:zyh@192.168.100.121:2222',
  name: 'gpu-box',
  target: 'zyh@192.168.100.121',
  port: 2222,
  source: 'manual',
}

function hasPair(args: string[], flag: string, value: string): boolean {
  return args.some((arg, index) => arg === flag && args[index + 1] === value)
}

describe('buildSshArgs', () => {
  test('ends exactly with -- target sh -s', () => {
    const args = buildSshArgs(SSH_HOST)
    expect(args.slice(-4)).toEqual(['--', 'zyh@192.168.100.121', 'sh', '-s'])
  })

  test('contains BatchMode, ConnectTimeout (default 5) and ServerAliveInterval', () => {
    const args = buildSshArgs(SSH_HOST)
    expect(hasPair(args, '-o', 'BatchMode=yes')).toBe(true)
    expect(hasPair(args, '-o', 'ConnectTimeout=5')).toBe(true)
    expect(hasPair(args, '-o', 'ServerAliveInterval=15')).toBe(true)
  })

  test('honours an explicit connectTimeoutSec', () => {
    const args = buildSshArgs(SSH_HOST, { connectTimeoutSec: 9 })
    expect(hasPair(args, '-o', 'ConnectTimeout=9')).toBe(true)
    expect(args).not.toContain('ConnectTimeout=5')
  })

  test('passes the host port with -p', () => {
    expect(hasPair(buildSshArgs(SSH_HOST), '-p', '2222')).toBe(true)
    expect(hasPair(buildSshArgs({ ...SSH_HOST, port: 22 }), '-p', '22')).toBe(true)
  })

  test('does not include the ssh binary itself', () => {
    expect(buildSshArgs(SSH_HOST)).not.toContain('ssh')
  })

  test.each(['-oProxyCommand=x', '-oProxyCommand=touch /tmp/pwned', '-v'])(
    'throws for a target that starts with a dash: %s',
    (target) => {
      expect(() => buildSshArgs({ ...SSH_HOST, target })).toThrow()
    }
  )

  test('throws for a target that fails the host rules', () => {
    expect(() => buildSshArgs({ ...SSH_HOST, target: 'zyh@host;rm -rf' })).toThrow()
  })
})

describe('REMOTE_SAMPLER_SCRIPT', () => {
  test('prints an @@END marker after each block', () => {
    expect(REMOTE_SAMPLER_SCRIPT).toContain('@@END')
  })

  test('guards nvidia-smi with command -v', () => {
    expect(REMOTE_SAMPLER_SCRIPT).toMatch(/command -v nvidia-smi/)
  })

  describe('when run with sh', () => {
    const tempDirs: string[] = []

    afterEach(() => {
      for (const dir of tempDirs.splice(0)) fs.rmSync(dir, { recursive: true, force: true })
    })

    function makeBin(withNvidia: boolean): { bin: string; dfLog: string } {
      const root = fs.mkdtempSync(path.join(os.tmpdir(), 'host-sampler-'))
      tempDirs.push(root)
      const bin = path.join(root, 'bin')
      fs.mkdirSync(bin)
      const dfLog = path.join(root, 'df.log')
      // Fake sleep returns quickly so many iterations run in a short test.
      fs.writeFileSync(path.join(bin, 'sleep'), '#!/bin/sh\nexec /bin/sleep 0.01\n', { mode: 0o755 })
      fs.writeFileSync(
        path.join(bin, 'df'),
        `#!/bin/sh\necho x >> '${dfLog}'\necho 'Filesystem Type 1024-blocks Used Available Capacity Mounted on'\necho '/dev/sda1 ext4 100 40 60 40% /'\n`,
        { mode: 0o755 }
      )
      if (withNvidia) {
        fs.writeFileSync(
          path.join(bin, 'nvidia-smi'),
          '#!/bin/sh\necho "0, NVIDIA GeForce RTX 3080, 0, 7080, 10240, 48, 125.13, 320.00, 1710, 2100, 9251, 9501"\n',
          { mode: 0o755 }
        )
      }
      return { bin, dfLog }
    }

    async function runBlocks(bin: string, blocks: number): Promise<string> {
      const proc = Bun.spawn({
        cmd: ['sh', '-s'],
        stdin: 'pipe',
        stdout: 'pipe',
        stderr: 'pipe',
        env: { PATH: `${bin}:/usr/bin:/bin` },
      })
      proc.stdin.write(REMOTE_SAMPLER_SCRIPT)
      proc.stdin.end()
      const reader = proc.stdout.getReader()
      const decoder = new TextDecoder()
      let output = ''
      while ((output.match(/@@END/g) ?? []).length < blocks) {
        const { value, done } = await reader.read()
        if (done) break
        output += decoder.decode(value)
      }
      proc.kill()
      await proc.exited
      return output
    }

    test('runs df only about every 15th iteration', async () => {
      const { bin, dfLog } = makeBin(false)
      const output = await runBlocks(bin, 31)
      expect((output.match(/@@END/g) ?? []).length).toBeGreaterThanOrEqual(31)
      const dfRuns = fs.existsSync(dfLog) ? fs.readFileSync(dfLog, 'utf8').trim().split('\n').length : 0
      // 31 iterations at a 15-iteration cadence: 2 or 3 df runs, never one per block.
      expect(dfRuns).toBeGreaterThanOrEqual(2)
      expect(dfRuns).toBeLessThanOrEqual(3)
    })

    test('prints a gpu section only when nvidia-smi is on PATH', async () => {
      const withGpu = await runBlocks(makeBin(true).bin, 2)
      expect(withGpu).toContain('NVIDIA GeForce RTX 3080')
      const withoutGpu = await runBlocks(makeBin(false).bin, 2)
      expect(withoutGpu).not.toContain('NVIDIA GeForce RTX 3080')
    })
  })
})
