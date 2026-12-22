import { afterEach, describe, expect, mock, test } from 'bun:test'
import type { AcpChatSummary, AcpConfigOption, ChatAttachment } from '@shared/acp'
import {
  FirstMessageError,
  applyOptionDraft,
  greetingForHour,
  resolveChatFolder,
  startNewChat,
} from '../lib/newChatFlow'

type Deps = Parameters<typeof startNewChat>[1]
type Input = Parameters<typeof startNewChat>[0]

function select(id: string, category: string, currentValue: string, values: string[]): AcpConfigOption {
  return {
    id,
    name: id,
    category,
    type: 'select',
    currentValue,
    options: values.map((value) => ({ value, name: value })),
  }
}

function makeChat(patch: Partial<AcpChatSummary> = {}): AcpChatSummary {
  return {
    id: 'chat-new',
    agentId: 'claude',
    cwd: '/work',
    title: '新对话',
    pinned: false,
    archived: false,
    systemUser: 'zyh',
    slot: 'default',
    liveStatus: 'idle',
    acpSessionId: null,
    modeId: 'default',
    configOptions: [
      select('effort', 'thought_level', 'low', ['low', 'high']),
      select('model', 'model', 'm1', ['m1', 'm2']),
    ],
    modes: {
      current: 'default',
      available: [
        { id: 'default', name: 'Default' },
        { id: 'plan', name: 'Plan' },
      ],
    },
    commands: [],
    lastMessagePreview: null,
    createdAt: '2026-12-18T10:00:00.000Z',
    updatedAt: '2026-12-18T10:00:00.000Z',
    ...patch,
  }
}

const attachment = (path: string): ChatAttachment => ({
  id: path,
  name: path.split('/').pop()!,
  path,
})

const input = (patch: Partial<Input> = {}): Input => ({
  systemUser: 'zyh',
  slot: 'default',
  agentId: 'claude',
  cwd: '/work',
  text: 'hello',
  attachments: [],
  files: new Map(),
  ...patch,
})

/** Deps that record the order of calls; updateChat applies the patch to the chat it returns. */
function makeDeps(chat = makeChat()) {
  const log: string[] = []
  let current = chat
  const deps = {
    createChat: mock(async (_input: Parameters<Deps['createChat']>[0]) => {
      log.push('create')
      return current
    }),
    updateChat: mock(async (_id: string, patch: Parameters<Deps['updateChat']>[1]) => {
      if (patch.configOption) {
        const { id, value } = patch.configOption
        log.push(`option:${id}=${value}`)
        current = {
          ...current,
          configOptions: current.configOptions.map((option) =>
            option.id === id ? ({ ...option, currentValue: value } as AcpConfigOption) : option
          ),
        }
      }
      if (patch.modeId) {
        log.push(`mode:${patch.modeId}`)
        current = { ...current, modeId: patch.modeId }
      }
      return current
    }),
    deleteChat: mock(async (_id: string, _systemUser?: string) => {
      log.push('delete')
    }),
    sendMessage: mock(async (_id: string, _input: Parameters<Deps['sendMessage']>[1]) => {
      log.push('send')
    }),
    uploadFiles: mock(async (_chat: AcpChatSummary, files: File[]) => {
      log.push('upload')
      return files.map((file) => attachment(`/work/user_uploads/${file.name}`))
    }),
  }
  return { deps, log }
}

describe('greetingForHour', () => {
  test('switches at 5, 12 and 18', () => {
    expect([4, 5, 11, 12, 17, 18].map(greetingForHour)).toEqual([
      '晚上好',
      '早上好',
      '早上好',
      '下午好',
      '下午好',
      '晚上好',
    ])
  })
})

describe('applyOptionDraft', () => {
  test('overlays offered values, ignores others and leaves the input untouched', () => {
    const options: AcpConfigOption[] = [
      select('model', 'model', 'm1', ['m1', 'm2']),
      select('effort', 'thought_level', 'low', ['low', 'high']),
      { id: 'fast', name: 'fast', type: 'boolean', currentValue: false },
    ]
    const before = structuredClone(options)

    const result = applyOptionDraft(options, {
      options: { model: 'm2', effort: 'extreme', fast: true },
    })

    expect(result.map((option) => option.currentValue)).toEqual(['m2', 'low', true])
    expect(options).toEqual(before)
  })
})

describe('startNewChat', () => {
  test('A2 A4: creates, applies model then other options then mode, uploads, then sends in order', async () => {
    const { deps, log } = makeDeps()
    const first = new File(['a'], 'b.png')
    const second = new File(['b'], 'd.txt')

    const chat = await startNewChat(
      input({
        draft: { options: { effort: 'high', model: 'm2' }, modeId: 'plan' },
        attachments: [
          attachment('/work/a.md'),
          attachment('local:b'),
          attachment('/work/c.md'),
          attachment('local:d'),
        ],
        files: new Map([
          ['local:b', first],
          ['local:d', second],
        ]),
      }),
      deps
    )

    expect(chat.id).toBe('chat-new')
    expect(log).toEqual(['create', 'option:model=m2', 'option:effort=high', 'mode:plan', 'upload', 'send'])
    expect(deps.createChat.mock.calls[0]?.[0]).toMatchObject({
      systemUser: 'zyh',
      slot: 'default',
      agentId: 'claude',
      cwd: '/work',
    })
    expect(deps.uploadFiles.mock.calls[0]?.[0].id).toBe('chat-new')
    expect(deps.uploadFiles.mock.calls[0]?.[1]).toEqual([first, second])
    expect(deps.sendMessage.mock.calls[0]?.[0]).toBe('chat-new')
    expect(deps.sendMessage.mock.calls[0]?.[1]).toMatchObject({ systemUser: 'zyh', text: 'hello' })
    expect(deps.sendMessage.mock.calls[0]?.[1].attachments?.map((a) => a.path)).toEqual([
      '/work/a.md',
      '/work/user_uploads/b.png',
      '/work/c.md',
      '/work/user_uploads/d.txt',
    ])
  })

  test('A2: a drafted value the chat stops offering after the model change is skipped', async () => {
    const { deps, log } = makeDeps()
    deps.updateChat.mockImplementationOnce(async (_id, patch) => {
      log.push(`option:${patch.configOption?.id}=${patch.configOption?.value}`)
      return makeChat({
        configOptions: [
          select('effort', 'thought_level', 'low', ['low']),
          select('model', 'model', 'm2', ['m1', 'm2']),
        ],
      })
    })

    await startNewChat(input({ draft: { options: { model: 'm2', effort: 'high' } } }), deps)

    expect(log).toEqual(['create', 'option:model=m2', 'send'])
  })

  test('A3: a failure before sending deletes the chat and rethrows the original error', async () => {
    const { deps } = makeDeps()
    const failure = new Error('upload failed')
    deps.uploadFiles.mockImplementationOnce(async () => {
      throw failure
    })

    const error = await startNewChat(
      input({
        attachments: [attachment('local:b')],
        files: new Map([['local:b', new File(['a'], 'b.png')]]),
      }),
      deps
    ).catch((err: unknown) => err)

    expect(error).toBe(failure)
    expect(deps.deleteChat.mock.calls[0]?.[0]).toBe('chat-new')
    expect(deps.sendMessage).toHaveBeenCalledTimes(0)
  })

  test('A3: a send failure keeps the chat, and retrying with it does not create another', async () => {
    const { deps } = makeDeps()
    deps.sendMessage.mockImplementationOnce(async () => {
      throw new Error('send failed')
    })

    const error = await startNewChat(input(), deps).catch((err: unknown) => err)

    expect(error).toBeInstanceOf(FirstMessageError)
    const kept = (error as FirstMessageError).chat
    expect(kept.id).toBe('chat-new')
    expect(deps.deleteChat).toHaveBeenCalledTimes(0)

    await startNewChat(input({ reuseChat: kept }), deps)

    expect(deps.createChat).toHaveBeenCalledTimes(1)
    expect(deps.sendMessage).toHaveBeenCalledTimes(2)
    expect(deps.sendMessage.mock.calls[1]?.[0]).toBe('chat-new')
  })
})

describe('resolveChatFolder', () => {
  const originalFetch = globalThis.fetch
  afterEach(() => {
    globalThis.fetch = originalFetch
  })

  test('turns ~ into the real home folder and leaves absolute paths alone', async () => {
    const urls: string[] = []
    globalThis.fetch = mock(async (url: string) => {
      urls.push(url)
      return Response.json({ path: '/home/zyh', parent: '/home', directories: [], truncated: false })
    }) as unknown as typeof fetch
    expect(await resolveChatFolder('~', 'zyh')).toBe('/home/zyh')
    expect(await resolveChatFolder('/work', 'zyh')).toBe('/work')
    expect(urls).toEqual(['/api/directories?path=%7E&systemUser=zyh'])
  })

  test('fails instead of creating a chat in an unreadable folder', async () => {
    globalThis.fetch = mock(async () => new Response('{}', { status: 404 })) as unknown as typeof fetch
    await expect(resolveChatFolder('~/gone')).rejects.toThrow('无法打开文件夹 ~/gone')
  })
})
