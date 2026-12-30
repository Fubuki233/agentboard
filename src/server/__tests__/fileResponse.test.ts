// Sending local files over a real server. Bun 1.3.14 crashes at random while a response
// streams a file; what tells a stream apart every time is that a large one has no length
// and that a copied response forgets the part the file was cut to.
import { afterAll, beforeAll, describe, expect, test } from 'bun:test'
import fs from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { Hono } from 'hono'
import type { Session } from '../../shared/types'
import { registerFileManagerRoutes } from '../fileManager'
import { fileBody, setResponseHeaders } from '../fileResponse'

const BIG = 900_000
let root: string
let server: ReturnType<typeof Bun.serve>
const get = (url: string, init?: RequestInit) => fetch(`http://127.0.0.1:${server.port}${url}`, init)
const files = (action: string, name: string) =>
  `/api/files/${action}?${new URLSearchParams({ sessionId: 's1', systemUser: 'me', path: path.join(root, name) })}`

beforeAll(async () => {
  root = await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(), 'agentboard-file-response-')))
  await fs.writeFile(path.join(root, 'big.txt'), 'x'.repeat(BIG))
  await fs.writeFile(path.join(root, 'page.html'), 'hello world')
  await fs.writeFile(path.join(root, 'empty.html'), '')
  const app = new Hono()
  app.use('*', async (c, next) => {
    await next()
    setResponseHeaders(c, { 'X-Frame-Options': 'DENY', 'Cache-Control': 'no-store' })
  })
  app.get('/cut', () => new Response(fileBody(path.join(root, 'page.html'), 0, 5)))
  registerFileManagerRoutes(app, {
    getSession: (id) => (id === 's1' ? ({ id, projectPath: root } as Session) : undefined),
    getSessionSystemUser: () => 'me',
    getSshTarget: () => null,
    getSshOptions: () => [],
  })
  server = Bun.serve({ port: 0, hostname: '127.0.0.1', fetch: app.fetch })
})

afterAll(async () => {
  await server.stop(true)
  await fs.rm(root, { recursive: true, force: true })
})

describe('local files in responses', () => {
  test('are sent as files with their length, also after headers were added', async () => {
    const render = `/api/files/render/session=s1/user=me${root}/big.txt`
    for (const url of [files('preview', 'big.txt'), files('download', 'big.txt'), render]) {
      const response = await get(url)
      expect(response.status).toBe(200)
      expect(response.headers.get('content-length')).toBe(String(BIG))
      expect(response.headers.get('x-frame-options')).toBe('DENY')
      expect((await response.text()).length).toBe(BIG)
    }
  })

  test('keep to the part that was asked for', async () => {
    expect(await (await get('/cut')).text()).toBe('hello')
    const part = await get(`/api/files/render/session=s1/user=me${root}/page.html`, { headers: { Range: 'bytes=2-5' } })
    expect(part.status).toBe(206)
    expect(part.headers.get('content-range')).toBe('bytes 2-5/11')
    expect(await part.text()).toBe('llo ')
  })

  test('are a normal answer when empty, which browsers would drop as a 204', async () => {
    for (const url of [files('download', 'empty.html'), `/api/files/render/session=s1/user=me${root}/empty.html`]) {
      const response = await get(url)
      expect(response.status).toBe(200)
      expect(await response.text()).toBe('')
    }
  })
})
