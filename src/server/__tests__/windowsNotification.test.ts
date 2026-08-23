import { describe, expect, test } from 'bun:test'
import { WindowsNotificationService } from '../windowsNotification'

describe('WindowsNotificationService', () => {
  test('reports unavailable without a Windows PowerShell bridge', () => {
    const service = new WindowsNotificationService({ executable: null, iconBase64: 'aWNvbg==' })
    expect(service.send('session-1', 'Title', 'Body')).toEqual({
      available: false,
      delivered: false,
      deduplicated: false,
    })
  })

  test('spawns a hidden native notification and deduplicates repeated sessions', () => {
    const calls: string[][] = []
    let now = 1_000
    const service = new WindowsNotificationService({
      executable: 'powershell.exe',
      iconBase64: 'aWNvbg==',
      now: () => now,
      spawn: (args) => {
        calls.push(args)
        return { exited: Promise.resolve(0), unref: () => {} }
      },
    })

    expect(service.send('session-1', 'Agent title', 'Finished work')).toMatchObject({
      delivered: true,
      deduplicated: false,
    })
    expect(service.send('session-1', 'Agent title', 'Finished work')).toMatchObject({
      delivered: true,
      deduplicated: true,
    })
    expect(calls).toHaveLength(1)
    expect(calls[0]).toContain('-WindowStyle')
    const encoded = calls[0]?.at(-1) ?? ''
    const script = Buffer.from(encoded, 'base64').toString('utf16le')
    expect(script).toContain('System.Windows.Forms.NotifyIcon')
    expect(script).toContain('ShowBalloonTip')
    expect(script).toContain("FromBase64String('aWNvbg==')")
    expect(script).not.toContain('SystemIcons')
    expect(script).not.toContain('Agent title')

    now += 15_001
    expect(service.send('session-1', 'Agent title', 'Finished again').deduplicated).toBe(false)
    expect(calls).toHaveLength(2)
  })

  test('reports a spawn failure without throwing', () => {
    const service = new WindowsNotificationService({
      executable: 'powershell.exe',
      iconBase64: 'aWNvbg==',
      spawn: () => { throw new Error('cannot spawn') },
    })
    expect(service.send('session-1', 'Title', 'Body')).toMatchObject({
      available: true,
      delivered: false,
    })
  })
})
