import { afterEach, beforeEach, describe, expect, test } from 'bun:test'
import TestRenderer, { act } from 'react-test-renderer'
import SeatProfileModal from '../components/SeatProfileModal'

const globalAny = globalThis as any
const originalFetch = globalThis.fetch
const originalDocument = globalAny.document
const mounted: TestRenderer.ReactTestRenderer[] = []

const NOTION = '0123abcd-4567-89ab-cdef-0123456789ab'

function slotWith(profile: Record<string, unknown>) {
  return {
    id: 'abc123',
    name: 'Work',
    createdAt: new Date(0).toISOString(),
    sessionCount: 0,
    profile: {
      displayName: '',
      emails: [],
      role: '',
      notionUserId: '',
      notes: '',
      ...profile,
    },
  }
}

interface Call {
  url: string
  method: string
  body: any
}

function mockFetch(slot: ReturnType<typeof slotWith>, patchResponse?: () => Response) {
  const calls: Call[] = []
  globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const method = init?.method ?? 'GET'
    calls.push({
      url: String(input),
      method,
      body: init?.body ? JSON.parse(String(init.body)) : undefined,
    })
    if (method === 'PATCH') {
      if (patchResponse) return patchResponse()
      const body = JSON.parse(String(init!.body))
      return Response.json({ slot: { ...slot, profile: { ...slot.profile, ...body } } })
    }
    return Response.json({ slots: [slot] })
  }) as unknown as typeof fetch
  return calls
}

beforeEach(() => {
  globalAny.document = { addEventListener: () => {}, removeEventListener: () => {} }
})
afterEach(() => {
  globalThis.fetch = originalFetch
  for (const r of mounted.splice(0)) {
    try {
      act(() => r.unmount())
    } catch {
      // already unmounted by the test
    }
  }
  globalAny.document = originalDocument
})

async function render(props: { onClose?: () => void; onSaved?: (s: any) => void } = {}) {
  let renderer!: TestRenderer.ReactTestRenderer
  await act(async () => {
    renderer = TestRenderer.create(
      <SeatProfileModal
        systemUser="alice"
        slotId="abc123"
        onClose={props.onClose ?? (() => {})}
        onSaved={props.onSaved}
      />
    )
  })
  mounted.push(renderer)
  return renderer
}

const emailInputs = (r: TestRenderer.ReactTestRenderer) =>
  r.root.findAll((n) => n.type === 'input' && n.props.type === 'email')
const byId = (r: TestRenderer.ReactTestRenderer, id: string) =>
  r.root.find((n) => (n.type === 'input' || n.type === 'textarea') && n.props.id === id)
const alerts = (r: TestRenderer.ReactTestRenderer) =>
  r.root.findAll((n) => n.type === 'p' && n.props.role === 'alert')
const nodeText = (n: TestRenderer.ReactTestInstance | string): string =>
  typeof n === 'string' ? n : n.children.map(nodeText).join('')
const buttonByText = (r: TestRenderer.ReactTestRenderer, text: string) =>
  r.root.findAllByType('button').find((b) => nodeText(b) === text)
const type = (node: TestRenderer.ReactTestInstance, value: string) =>
  act(() => node.props.onChange({ target: { value } }))
const submit = (r: TestRenderer.ReactTestRenderer) =>
  act(async () => {
    r.root.findByType('form').props.onSubmit({ preventDefault() {} })
    await Promise.resolve()
    await Promise.resolve()
  })
const flush = () => act(async () => { await new Promise((res) => setTimeout(res, 0)) })
const text = (r: TestRenderer.ReactTestRenderer) => JSON.stringify(r.toJSON())

describe('SeatProfileModal (U1-U4)', () => {
  test('U1 loads the profile into the fields, emails become rows', async () => {
    mockFetch(slotWith({ displayName: 'Ann', emails: ['a@x.co', 'b@y.io'], role: 'Dev', notes: 'hi' }))
    const r = await render()
    expect(byId(r, 'seat-profile-name').props.value).toBe('Ann')
    expect(byId(r, 'seat-profile-role').props.value).toBe('Dev')
    expect(byId(r, 'seat-profile-notes').props.value).toBe('hi')
    expect(emailInputs(r).map((n) => n.props.value)).toEqual(['a@x.co', 'b@y.io'])
    r.unmount()

    mockFetch(slotWith({}))
    const empty = await render()
    expect(emailInputs(empty).map((n) => n.props.value)).toEqual([''])
    empty.unmount()
  })

  test('U2 add/remove rows, save sends trimmed non-empty emails and calls onSaved/onClose', async () => {
    const calls = mockFetch(slotWith({ displayName: 'Ann', emails: ['a@x.co', 'b@y.io'], role: 'Dev' }))
    let closed = 0
    const saved: any[] = []
    const r = await render({ onClose: () => closed++, onSaved: (s) => saved.push(s) })

    const remove = r.root.findAllByType('button').find((b) => b.props['aria-label'] === 'Remove a@x.co')!
    act(() => remove.props.onClick())
    expect(emailInputs(r).map((n) => n.props.value)).toEqual(['b@y.io'])
    act(() => buttonByText(r, 'Add email')!.props.onClick())
    expect(emailInputs(r)).toHaveLength(2)
    await type(emailInputs(r)[1], '  c@z.io ')
    act(() => buttonByText(r, 'Add email')!.props.onClick())
    expect(emailInputs(r)).toHaveLength(3) // third row stays empty

    await submit(r)
    const patch = calls.find((c) => c.method === 'PATCH')!
    expect(patch.url).toContain('/api/slots/abc123/profile')
    expect(patch.body).toMatchObject({
      systemUser: 'alice',
      displayName: 'Ann',
      role: 'Dev',
      emails: ['b@y.io', 'c@z.io'],
    })
    expect(saved).toHaveLength(1)
    expect(closed).toBe(1)
    r.unmount()
  })

  test('U3 invalid email blocks the request; server invalid_profile shows that field', async () => {
    const calls = mockFetch(slotWith({ emails: ['a@x.co'] }))
    const r = await render()
    await type(emailInputs(r)[0], 'bad')
    await submit(r)
    expect(alerts(r)).toHaveLength(1)
    expect(calls.some((c) => c.method === 'PATCH')).toBe(false)
    r.unmount()

    const calls2 = mockFetch(slotWith({ emails: ['a@x.co'] }), () =>
      Response.json({ error: 'invalid_profile', field: 'role' }, { status: 400 })
    )
    let closed = 0
    const r2 = await render({ onClose: () => closed++ })
    await submit(r2)
    await flush()
    expect(calls2.some((c) => c.method === 'PATCH')).toBe(true)
    const [alert] = alerts(r2)
    expect(alert).toBeDefined()
    // The error sits in the same cell as the role input.
    expect(alert.parent!.findAll((n) => n.props.id === 'seat-profile-role').length).toBeGreaterThan(0)
    expect(closed).toBe(0)
    r2.unmount()
  })

  test('U4 unlink sends notionUserId empty; UUID never rendered; Not linked when empty', async () => {
    const calls = mockFetch(slotWith({ emails: ['a@x.co'], notionUserId: NOTION }))
    const r = await render()
    expect(text(r)).not.toContain(NOTION)
    expect(text(r)).toContain('Linked')
    act(() => buttonByText(r, 'Unlink')!.props.onClick())
    expect(text(r)).toContain('Not linked')
    expect(buttonByText(r, 'Unlink')).toBeUndefined()
    await submit(r)
    expect(calls.find((c) => c.method === 'PATCH')!.body.notionUserId).toBe('')
    r.unmount()

    mockFetch(slotWith({}))
    const r2 = await render()
    expect(text(r2)).toContain('Not linked')
    expect(buttonByText(r2, 'Unlink')).toBeUndefined()
    r2.unmount()
  })
})
