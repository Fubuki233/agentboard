import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, mock, test } from 'bun:test'
import TestRenderer, { act } from 'react-test-renderer'

interface MockMonacoProps {
  value: string
  filePath: string
  line?: number
  readOnly?: boolean
}

let latestMonacoProps: MockMonacoProps | null = null

mock.module('../components/MonacoFilePreview', () => ({
  default: (props: MockMonacoProps) => {
    latestMonacoProps = props
    return (
      <pre data-testid="mock-monaco" data-path={props.filePath} data-line={props.line}>
        {props.value}
      </pre>
    )
  },
}))

await import('../i18n/index')
const { default: i18n } = await import('i18next')
const { describeFilePreview } = await import('@shared/filePreview')
const { default: FilePreviewContent } = await import('../components/FilePreviewContent')

const globalAny = globalThis as typeof globalThis & {
  window?: Window & typeof globalThis
  document?: Document
}
const originalWindow = globalAny.window
const originalDocument = globalAny.document
const originalFetch = globalThis.fetch

const windowListeners = new Map<string, Set<(event: unknown) => void>>()
const iframePostMessageCalls: Array<{ message: unknown; targetOrigin: string }> = []
const mounted: TestRenderer.ReactTestRenderer[] = []

function dispatchWindowMessage(data: unknown, origin = 'http://localhost') {
  const listeners = windowListeners.get('message')
  if (!listeners) return
  for (const listener of Array.from(listeners)) {
    listener({ data, origin })
  }
}

function createIframeNodeMock(element: { type?: unknown }) {
  if (element.type === 'iframe') {
    return {
      contentWindow: {
        postMessage: (message: unknown, targetOrigin: string) => {
          iframePostMessageCalls.push({ message, targetOrigin })
        },
      },
    }
  }
  return null
}

function makeActionsSlot() {
  return { nodeType: 1, tagName: 'DIV', children: [] } as unknown as HTMLElement
}

beforeAll(async () => {
  await i18n.changeLanguage('en')
  globalAny.window = {
    innerWidth: 1280,
    innerHeight: 800,
    location: { origin: 'http://localhost', href: 'http://localhost/' },
    addEventListener: (type: string, listener: (event: unknown) => void) => {
      let set = windowListeners.get(type)
      if (!set) {
        set = new Set()
        windowListeners.set(type, set)
      }
      set.add(listener)
    },
    removeEventListener: (type: string, listener: (event: unknown) => void) => {
      windowListeners.get(type)?.delete(listener)
    },
    dispatchEvent: () => true,
    matchMedia: () => ({
      matches: false,
      addEventListener: () => {},
      removeEventListener: () => {},
      addListener: () => {},
      removeListener: () => {},
    }),
  } as unknown as Window & typeof globalThis
  globalAny.document = {
    body: {
      nodeType: 1,
      tagName: 'BODY',
      children: [],
    } as unknown as HTMLElement,
    addEventListener: () => {},
    removeEventListener: () => {},
  } as unknown as Document
})

afterAll(() => {
  globalAny.window = originalWindow
  globalAny.document = originalDocument
})

beforeEach(() => {
  windowListeners.clear()
  iframePostMessageCalls.length = 0
  latestMonacoProps = null
})

afterEach(() => {
  globalThis.fetch = originalFetch
  for (const renderer of mounted.splice(0)) {
    act(() => {
      renderer.unmount()
    })
  }
})

async function flushPromises() {
  await Promise.resolve()
  await Promise.resolve()
  await Promise.resolve()
}

function setupBasicFileFetch(overrides?: {
  previewText?: string
  resolveMtimeMs?: number
  onBinaryPut?: (url: string, init?: RequestInit) => Promise<Response> | Response
}) {
  globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = String(input)
    if (url.includes('/api/files/resolve')) {
      const parsed = new URL(url, 'http://localhost')
      const filePath = parsed.searchParams.get('path') || '/work/file'
      const name = filePath.split('/').at(-1) || 'file'
      const headers: Record<string, string> = { 'Content-Type': 'application/json' }
      if (overrides?.resolveMtimeMs !== undefined) {
        headers['X-Agentboard-File-Mtime-Ms'] = String(overrides.resolveMtimeMs)
      }
      return new Response(JSON.stringify({ path: filePath, name, type: 'file' }), {
        status: 200,
        headers,
      })
    }
    if (url.includes('/api/files/binary') && init?.method === 'PUT' && overrides?.onBinaryPut) {
      return await overrides.onBinaryPut(url, init)
    }
    return new Response(overrides?.previewText ?? 'col1,col2\n1,2\n', {
      status: 200,
      headers: {
        'Content-Type': 'text/plain; charset=utf-8',
        'X-Agentboard-File-Mtime-Ms': '1700000000100',
      },
    })
  }) as unknown as typeof fetch
}

describe('describeFilePreview classification', () => {
  test('classifies video, audio, Office/extended formats, and keeps .svg/.csv/.tsv as text/plain', () => {
    expect(describeFilePreview('clip.mp4')).toEqual({ kind: 'video', contentType: 'video/mp4' })
    expect(describeFilePreview('clip.mov')).toEqual({ kind: 'video', contentType: 'video/quicktime' })
    expect(describeFilePreview('clip.webm')).toEqual({ kind: 'video', contentType: 'video/webm' })

    expect(describeFilePreview('song.mp3')).toEqual({ kind: 'audio', contentType: 'audio/mpeg' })
    expect(describeFilePreview('song.wav')).toEqual({ kind: 'audio', contentType: 'audio/wav' })
    expect(describeFilePreview('song.flac')).toEqual({ kind: 'audio', contentType: 'audio/flac' })

    expect(describeFilePreview('doc.docx')).toEqual({
      kind: 'office',
      contentType: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
      officeRoute: 'word',
      officeEditable: true,
    })
    expect(describeFilePreview('sheet.xlsx')).toEqual({
      kind: 'office',
      contentType: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
      officeRoute: 'excel',
      officeEditable: true,
    })
    expect(describeFilePreview('deck.pptx')).toEqual({
      kind: 'office',
      contentType: 'application/vnd.openxmlformats-officedocument.presentationml.presentation',
      officeRoute: 'ppt',
      officeEditable: false,
    })
    expect(describeFilePreview('book.epub')).toEqual({
      kind: 'office',
      contentType: 'application/epub+zip',
      officeRoute: 'epub',
      officeEditable: false,
    })
    expect(describeFilePreview('art.psd')).toEqual({
      kind: 'office',
      contentType: 'image/vnd.adobe.photoshop',
      officeRoute: 'psd',
      officeEditable: false,
    })
    expect(describeFilePreview('map.xmind')).toEqual({
      kind: 'office',
      contentType: 'application/vnd.xmind.workbook',
      officeRoute: 'xmind',
      officeEditable: true,
    })
    expect(describeFilePreview('rows.parquet')).toEqual({
      kind: 'office',
      contentType: 'application/vnd.apache.parquet',
      officeRoute: 'parquet',
      officeEditable: true,
    })
    expect(describeFilePreview('font.ttf')).toEqual({
      kind: 'office',
      contentType: 'font/ttf',
      officeRoute: 'font',
      officeEditable: false,
    })
    expect(describeFilePreview('photo.heic')).toEqual({
      kind: 'office',
      contentType: 'image/heic',
      officeRoute: 'image',
      officeEditable: false,
    })
    expect(describeFilePreview('icon.icns')).toEqual({
      kind: 'office',
      contentType: 'image/icns',
      officeRoute: 'icns',
      officeEditable: false,
    })

    // Executable/text formats stay text/plain at the descriptor level.
    expect(describeFilePreview('icon.svg')).toEqual({ kind: 'text', contentType: 'text/plain; charset=utf-8' })
    expect(describeFilePreview('data.csv')).toEqual({ kind: 'text', contentType: 'text/plain; charset=utf-8' })
    expect(describeFilePreview('data.tsv')).toEqual({ kind: 'text', contentType: 'text/plain; charset=utf-8' })
  })
})

describe('FilePreviewContent media playback preview', () => {
  test('renders video/audio players targeting /api/files/render and shows fallback error + download link on error', async () => {
    setupBasicFileFetch()

    // Video (.mp4)
    let videoRenderer!: TestRenderer.ReactTestRenderer
    await act(async () => {
      videoRenderer = TestRenderer.create(
        <FilePreviewContent sessionId="s1" systemUser="zyh" path="/work/clip.mp4" />
      )
      await flushPromises()
    })
    mounted.push(videoRenderer)

    const videoEl = videoRenderer.root.findByProps({ 'data-testid': 'video-preview-player' })
    expect(videoEl.type).toBe('video')
    expect(videoEl.props.src).toBe('/api/files/render/session=s1/user=zyh/work/clip.mp4')

    await act(async () => {
      videoEl.props.onError()
    })
    const videoErr = videoRenderer.root.findByProps({ 'data-testid': 'media-preview-error' })
    const videoDownload = videoErr.findByType('a')
    expect(videoDownload.props.href).toBe('/api/files/download?sessionId=s1&systemUser=zyh&path=%2Fwork%2Fclip.mp4')

    // Audio (.mp3)
    let audioRenderer!: TestRenderer.ReactTestRenderer
    await act(async () => {
      audioRenderer = TestRenderer.create(
        <FilePreviewContent sessionId="s1" systemUser="zyh" path="/work/track.mp3" />
      )
      await flushPromises()
    })
    mounted.push(audioRenderer)

    const audioEl = audioRenderer.root.findByProps({ 'data-testid': 'audio-preview-player' })
    expect(audioEl.type).toBe('audio')
    expect(audioEl.props.src).toBe('/api/files/render/session=s1/user=zyh/work/track.mp3')

    await act(async () => {
      audioEl.props.onError()
    })
    const audioErr = audioRenderer.root.findByProps({ 'data-testid': 'media-preview-error' })
    expect(audioErr.findByType('a').props.href).toBe('/api/files/download?sessionId=s1&systemUser=zyh&path=%2Fwork%2Ftrack.mp3')
  })
})

describe('FilePreviewContent Office/HEIC postMessage bridge and binary save', () => {
  test('renders Office/HEIC iframes with route params, readOnly rules, and replies to init & images', async () => {
    setupBasicFileFetch()

    const renderAndHandshake = async (
      filePath: string,
      variant: 'tab' | 'dialog',
      expectedRoute: string,
      expectedReadOnly: boolean
    ) => {
      iframePostMessageCalls.length = 0
      let renderer!: TestRenderer.ReactTestRenderer
      await act(async () => {
        renderer = TestRenderer.create(
          <FilePreviewContent
            sessionId="s1"
            systemUser="zyh"
            path={filePath}
            variant={variant}
            actionsSlot={variant === 'tab' ? makeActionsSlot() : undefined}
          />,
          { createNodeMock: createIframeNodeMock }
        )
        await flushPromises()
      })
      mounted.push(renderer)

      const iframe = renderer.root.findByProps({ 'data-testid': 'office-preview-frame' })
      const srcUrl = new URL(iframe.props.src, 'http://localhost')
      expect(srcUrl.pathname).toBe('/office-viewer/index.html')
      expect(srcUrl.searchParams.get('route')).toBe(expectedRoute)
      const channel = srcUrl.searchParams.get('channel')!
      expect(channel).toBeTruthy()

      await act(async () => {
        dispatchWindowMessage({ __agentboardOfficeViewer: true, channel, message: { type: 'init' } })
        await flushPromises()
      })

      const openCall = iframePostMessageCalls.find(
        (call) => (call.message as { type?: string }).type === 'open'
      )
      expect(openCall).toBeDefined()
      const fileName = filePath.split('/').at(-1)!
      const ext = `.${fileName.split('.').at(-1)}`
      expect(openCall!.message).toMatchObject({
        __agentboardOfficeHost: true,
        channel,
        type: 'open',
        content: {
          ext,
          fileName,
          path: `/api/files/preview?sessionId=s1&systemUser=zyh&path=${encodeURIComponent(filePath)}`,
          readOnly: expectedReadOnly,
        },
      })

      return { renderer, channel }
    }

    await renderAndHandshake('/work/doc.docx', 'tab', 'word', false)
    await renderAndHandshake('/work/doc.docx', 'dialog', 'word', true)
    await renderAndHandshake('/work/sheet.xlsx', 'tab', 'excel', false)
    await renderAndHandshake('/work/sheet.xlsx', 'dialog', 'excel', true)
    await renderAndHandshake('/work/slides.pptx', 'tab', 'ppt', true)

    const heic = await renderAndHandshake('/work/photo.heic', 'tab', 'image', true)
    await act(async () => {
      dispatchWindowMessage({ __agentboardOfficeViewer: true, channel: heic.channel, message: { type: 'images' } })
      await flushPromises()
    })
    const imagesCall = iframePostMessageCalls.find(
      (call) => (call.message as { type?: string }).type === 'images'
    )
    expect(imagesCall).toBeDefined()
    expect(imagesCall!.message).toMatchObject({
      __agentboardOfficeHost: true,
      channel: heic.channel,
      type: 'images',
      content: {
        current: 0,
        images: [
          {
            src: '/api/files/preview?sessionId=s1&systemUser=zyh&path=%2Fwork%2Fphoto.heic',
            title: 'photo.heic',
            ext: '.heic',
            mime: 'image/heic',
          },
        ],
      },
    })
  })

  test('bridges change/save to PUT /api/files/binary, handles 409 conflict banner, and overwrites with force=1', async () => {
    const putRequests: Array<{ url: string; bytes: number[] }> = []
    let shouldConflict = false

    setupBasicFileFetch({
      resolveMtimeMs: 1700000000100,
      onBinaryPut: async (url, init) => {
        const bodyBytes = init?.body instanceof Uint8Array
          ? Array.from(init.body)
          : Array.from(new Uint8Array(await new Response(init?.body).arrayBuffer()))
        putRequests.push({ url, bytes: bodyBytes })
        const parsed = new URL(url, 'http://localhost')
        if (shouldConflict && parsed.searchParams.get('force') !== '1') {
          return new Response(JSON.stringify({ error: 'conflict', diskMtimeMs: 1700000000900 }), {
            status: 409,
            headers: { 'Content-Type': 'application/json' },
          })
        }
        return new Response(JSON.stringify({ ok: true, mtimeMs: 1700000000500, size: bodyBytes.length }), {
          status: 200,
          headers: { 'Content-Type': 'application/json' },
        })
      },
    })

    const dirtyStates: boolean[] = []
    let renderer!: TestRenderer.ReactTestRenderer
    await act(async () => {
      renderer = TestRenderer.create(
        <FilePreviewContent
          sessionId="s1"
          systemUser="zyh"
          path="/work/report.docx"
          variant="tab"
          actionsSlot={makeActionsSlot()}
          onDirtyChange={(dirty) => dirtyStates.push(dirty)}
        />,
        { createNodeMock: createIframeNodeMock }
      )
      await flushPromises()
    })
    mounted.push(renderer)

    const iframe = renderer.root.findByProps({ 'data-testid': 'office-preview-frame' })
    const channel = new URL(iframe.props.src, 'http://localhost').searchParams.get('channel')!

    // change -> dirty true
    await act(async () => {
      dispatchWindowMessage({ __agentboardOfficeViewer: true, channel, message: { type: 'change' } })
    })
    expect(dirtyStates.at(-1)).toBe(true)

    // save -> PUT /api/files/binary -> saveDone + dirty false
    await act(async () => {
      dispatchWindowMessage({
        __agentboardOfficeViewer: true,
        channel,
        message: { type: 'save', content: [1, 2, 3, 4] },
      })
      await flushPromises()
    })

    expect(putRequests).toHaveLength(1)
    const firstPutUrl = new URL(putRequests[0]!.url, 'http://localhost')
    expect(firstPutUrl.pathname).toBe('/api/files/binary')
    expect(firstPutUrl.searchParams.get('expectedMtimeMs')).toBe('1700000000100')
    expect(putRequests[0]!.bytes).toEqual([1, 2, 3, 4])
    expect(
      iframePostMessageCalls.some(
        (call) => (call.message as { type?: string }).type === 'saveDone'
      )
    ).toBe(true)
    expect(dirtyStates.at(-1)).toBe(false)

    // 409 conflict -> binary-conflict-banner -> overwrite sends force=1
    shouldConflict = true
    iframePostMessageCalls.length = 0
    await act(async () => {
      dispatchWindowMessage({ __agentboardOfficeViewer: true, channel, message: { type: 'change' } })
      dispatchWindowMessage({
        __agentboardOfficeViewer: true,
        channel,
        message: { type: 'save', content: [5, 6, 7] },
      })
      await flushPromises()
    })

    expect(renderer.root.findAllByProps({ 'data-testid': 'binary-conflict-banner' })).toHaveLength(1)
    expect(
      iframePostMessageCalls.some((call) => (call.message as { type?: string }).type === 'saveDone')
    ).toBe(false)

    const overwriteBtn = renderer.root.findByProps({ 'data-testid': 'binary-conflict-overwrite' })
    await act(async () => {
      overwriteBtn.props.onClick()
      await flushPromises()
    })

    expect(putRequests).toHaveLength(3)
    const forcedUrl = new URL(putRequests[2]!.url, 'http://localhost')
    expect(forcedUrl.searchParams.get('force')).toBe('1')
    expect(putRequests[2]!.bytes).toEqual([5, 6, 7])
    expect(renderer.root.findAllByProps({ 'data-testid': 'binary-conflict-banner' })).toHaveLength(0)
    expect(dirtyStates.at(-1)).toBe(false)
  })
})

describe('FilePreviewContent dual-mode .csv and .svg', () => {
  test('renders Office iframe by default, toggles to Monaco on Source click, and defaults to source when line is given', async () => {
    setupBasicFileFetch({ previewText: '<svg xmlns="http://www.w3.org/2000/svg"></svg>' })

    for (const [filePath, expectedRoute] of [
      ['/work/data.csv', 'excel'],
      ['/work/icon.svg', 'svg'],
    ] as const) {
      let renderer!: TestRenderer.ReactTestRenderer
      await act(async () => {
        renderer = TestRenderer.create(
          <FilePreviewContent
            sessionId="s1"
            systemUser="zyh"
            path={filePath}
            variant="tab"
            actionsSlot={makeActionsSlot()}
          />,
          { createNodeMock: createIframeNodeMock }
        )
        await flushPromises()
      })
      mounted.push(renderer)

      const iframe = renderer.root.findByProps({ 'data-testid': 'office-preview-frame' })
      expect(iframe.props['data-office-route']).toBe(expectedRoute)
      expect(renderer.root.findAllByProps({ 'data-testid': 'mock-monaco' })).toHaveLength(0)

      const toggleBtn = renderer.root.findByProps({ 'data-testid': 'file-view-switch' })
      await act(async () => {
        toggleBtn.props.onClick()
        await flushPromises()
      })

      expect(renderer.root.findAllByProps({ 'data-testid': 'office-preview-frame' })).toHaveLength(0)
      expect(renderer.root.findAllByProps({ 'data-testid': 'mock-monaco' })).toHaveLength(1)

      // Providing `line` defaults straight to Monaco source view.
      let lineRenderer!: TestRenderer.ReactTestRenderer
      await act(async () => {
        lineRenderer = TestRenderer.create(
          <FilePreviewContent
            sessionId="s1"
            systemUser="zyh"
            path={filePath}
            line={7}
          />
        )
        await flushPromises()
      })
      mounted.push(lineRenderer)

      expect(lineRenderer.root.findAllByProps({ 'data-testid': 'office-preview-frame' })).toHaveLength(0)
      expect(lineRenderer.root.findAllByProps({ 'data-testid': 'mock-monaco' })).toHaveLength(1)
      expect(latestMonacoProps?.line).toBe(7)
    }
  })
})

describe('FilePreviewContent PDF.js viewer', () => {
  test('renders PDF files via /office-viewer/pdf/viewer.html and sends render URL on init', async () => {
    setupBasicFileFetch()
    let renderer!: TestRenderer.ReactTestRenderer
    await act(async () => {
      renderer = TestRenderer.create(
        <FilePreviewContent sessionId="s1" systemUser="zyh" path="/work/manual.pdf" variant="tab" />,
        { createNodeMock: createIframeNodeMock }
      )
      await flushPromises()
    })
    mounted.push(renderer)

    const iframe = renderer.root.findByProps({ 'data-testid': 'office-preview-frame' })
    expect(iframe.props['data-office-route']).toBe('pdf')
    const iframeUrl = new URL(iframe.props.src, 'http://localhost')
    expect(iframeUrl.pathname).toBe('/office-viewer/pdf/viewer.html')
    const channel = iframeUrl.searchParams.get('channel')!
    expect(channel).toBeTruthy()

    await act(async () => {
      dispatchWindowMessage({
        __agentboardOfficeViewer: true,
        channel,
        message: { type: 'init' },
      })
      await flushPromises()
    })

    const openCall = iframePostMessageCalls.find((call) => {
      const msg = call.message as { channel?: string; type?: string }
      return msg.channel === channel && msg.type === 'open'
    })
    expect(openCall).toBeDefined()
    expect((openCall!.message as { content?: unknown }).content).toMatchObject({
      ext: '.pdf',
      fileName: 'manual.pdf',
      path: '/api/files/render/session=s1/user=zyh/work/manual.pdf',
      readOnly: true,
    })
  })
})
