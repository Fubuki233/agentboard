import { afterEach, beforeEach, describe, expect, test } from 'bun:test'

interface PendingXhr {
  progress: (loaded: number, total: number) => void
  finish: (status: number, body?: string) => void
}
let pending: PendingXhr | null = null
const realXhr = (globalThis as { XMLHttpRequest?: unknown }).XMLHttpRequest

// Direct (small file) uploads go through XHR, which the test drives by hand.
class FakeXhr {
  status = 0
  responseText = ''
  upload: { onprogress: ((e: { lengthComputable: boolean; loaded: number; total: number }) => void) | null } = { onprogress: null }
  onload: (() => void) | null = null
  onerror: (() => void) | null = null
  open() {}
  setRequestHeader() {}
  send() {
    pending = {
      progress: (loaded, total) => this.upload.onprogress?.({ lengthComputable: true, loaded, total }),
      finish: (status, body = '') => { this.status = status; this.responseText = body; this.onload?.() },
    }
  }
}

const { startUpload, subscribeUploadSettled, useUploadStore } = await import('../stores/uploadStore')

const ctx = { sessionId: 's1', systemUser: 'zyh' }
const file = new File(['x'], 'doc.txt')
let unsubscribe: () => void = () => {}
let settled: { name: string; error?: string; unknownError?: unknown }[] = []

beforeEach(() => {
  pending = null
  ;(globalThis as { XMLHttpRequest: unknown }).XMLHttpRequest = FakeXhr
  settled = []
  useUploadStore.setState({ uploads: [], managerViews: 0 })
  unsubscribe = subscribeUploadSettled((item, error) => settled.push({ name: item.name, error: item.error, unknownError: error }))
})

afterEach(() => {
  unsubscribe()
  ;(globalThis as { XMLHttpRequest?: unknown }).XMLHttpRequest = realXhr
})

describe('uploadStore', () => {
  test('A7: upload runs with no manager open, shows progress, then clears and notifies', async () => {
    expect(useUploadStore.getState().managerViews).toBe(0)
    const done = startUpload(ctx, '/proj', file)
    expect(useUploadStore.getState().uploads).toHaveLength(1)

    pending?.progress(5, 10)
    const [item] = useUploadStore.getState().uploads
    expect(item).toMatchObject({ name: 'doc.txt', sessionId: 's1', parent: '/proj', loaded: 5, total: 10, phase: 'sending' })
    expect(settled).toEqual([])

    pending?.finish(201)
    await done
    expect(useUploadStore.getState().uploads).toEqual([])
    expect(settled).toEqual([{ name: 'doc.txt', error: undefined, unknownError: undefined }])
  })

  test('A8: failed upload stays with its error until dismissed', async () => {
    const done = startUpload(ctx, '/proj', file)
    pending?.finish(409, JSON.stringify({ message: 'Upload was interrupted' }))
    await expect(done).rejects.toThrow('Upload was interrupted')

    const [item] = useUploadStore.getState().uploads
    expect(item.error).toBe('Upload was interrupted')
    expect(settled).toHaveLength(1)
    expect(settled[0].error).toBe('Upload was interrupted')
    expect(settled[0].unknownError).toBeInstanceOf(Error)

    useUploadStore.getState().dismissUpload(item.id)
    expect(useUploadStore.getState().uploads).toEqual([])
  })
})
