import { describe, expect, test } from 'bun:test'
import { Database } from 'bun:sqlite'
import { createWorkspaceSlotStore } from '../workspaceSlots'
import { createSeatProfileStore } from '../seatProfiles'
import { createSeatIdentitySync } from '../seatIdentitySync'
import {
  ADD_EMAIL_OPTION,
  PROFILE_SET_OPTIONS,
  encodeIdentityOption,
  renderSeatIdentity,
} from '../seatIdentity'
import { EMPTY_SEAT_PROFILE } from '../../shared/seatProfile'

const helperPath = '/h/seat-identity.sh'
const SYSTEM_USER = 'alice'
const NOTION = '0123abcd-4567-89ab-cdef-0123456789ab'

interface Win {
  session: string
  id: string
  slot?: string
  identity?: string
  sets?: Partial<Record<keyof typeof PROFILE_SET_OPTIONS, string>>
  addEmail?: string
}

function setup(windows: Win[]) {
  const db = new Database(':memory:')
  const slotStore = createWorkspaceSlotStore(db)
  const profileStore = createSeatProfileStore(db)
  const calls: string[][] = []
  const changed: Array<[string, string]> = []
  const runTmux = async (args: string[]) => {
    calls.push(args)
    if (args[0] !== 'list-windows') return ''
    // Build rows from the format the implementation actually sent, token by token.
    const fmt = args[args.indexOf('-F') + 1]
    const tokens = fmt.match(/#\{[^}]+\}/g) as string[]
    const setByOption = new Map(
      Object.entries(PROFILE_SET_OPTIONS).map(([f, o]) => [`#{${o}}`, f])
    )
    return windows
      .map((w) =>
        tokens
          .map((t) => {
            if (t === '#{session_name}') return w.session
            if (t === '#{window_id}') return w.id
            if (t === '#{@agentboard_slot}') return w.slot ?? ''
            if (t === '#{@agentboard_identity}') return w.identity ?? ''
            if (t === `#{${ADD_EMAIL_OPTION}}`) return w.addEmail ?? ''
            const f = setByOption.get(t)
            return f ? ((w.sets as Record<string, string> | undefined)?.[f] ?? '') : ''
          })
          .join('\t')
      )
      .join('\n')
  }
  const sync = createSeatIdentitySync({
    runTmux,
    managedSession: 'agentboard',
    systemUser: SYSTEM_USER,
    slotStore,
    profileStore,
    helperPath,
    onProfileChanged: (u: string, s: string) => changed.push([u, s]),
    logger: undefined,
  } as never)
  const writes = () => calls.filter((c) => c[0] === 'set-option')
  return { db, slotStore, profileStore, sync, calls, writes, changed }
}

function expected(slotName: string, profile: typeof EMPTY_SEAT_PROFILE) {
  return encodeIdentityOption(renderSeatIdentity({ slotName, profile, helperPath }))
}

describe('seatIdentitySync reconcile (A4)', () => {
  test('sets identity on an eligible window lacking it', async () => {
    const wins: Win[] = [{ session: 'agentboard', id: '@1' }]
    const t = setup(wins)
    const slot = (t.slotStore.create(SYSTEM_USER, 'Work') as { slot: { id: string } }).slot
    wins[0].slot = slot.id
    const p = t.profileStore.update(SYSTEM_USER, slot.id, { displayName: 'Ann' })
    await t.sync.reconcile()
    expect(t.writes()).toEqual([
      ['set-option', '-w', '-t', '@1', '@agentboard_identity', expected('Work', p)],
    ])
    t.db.close()
  })

  test('no set-option when identity already equal', async () => {
    const wins: Win[] = [{ session: 'agentboard', id: '@1' }]
    const t = setup(wins)
    const slot = (t.slotStore.create(SYSTEM_USER, 'Work') as { slot: { id: string } }).slot
    const p = t.profileStore.update(SYSTEM_USER, slot.id, { displayName: 'Ann' })
    wins[0].slot = slot.id
    wins[0].identity = expected('Work', p)
    await t.sync.reconcile()
    expect(t.writes()).toEqual([])
    t.db.close()
  })

  test('unsets identity only when the slot tag names an unknown slot', async () => {
    const t = setup([{ session: 'agentboard', id: '@2', slot: 'ghost', identity: '"stale"' }])
    await t.sync.reconcile()
    expect(t.writes()).toEqual([['set-option', '-wu', '-t', '@2', '@agentboard_identity']])
    t.db.close()
  })

  test('ineligible window is never touched', async () => {
    const t = setup([{ session: 'other', id: '@9', identity: '"stale"', slot: '' }])
    await t.sync.reconcile()
    expect(t.writes()).toEqual([])
    t.db.close()
  })

  test('pending notion id updates profile, unsets option, identity includes it', async () => {
    const wins: Win[] = [{ session: 'agentboard', id: '@1', sets: { notionUserId: NOTION.replace(/-/g, '').toUpperCase() } }]
    const t = setup(wins)
    const slot = (t.slotStore.create(SYSTEM_USER, 'Work') as { slot: { id: string } }).slot
    wins[0].slot = slot.id
    await t.sync.reconcile()
    expect(t.profileStore.get(SYSTEM_USER, slot.id).notionUserId).toBe(NOTION)
    expect(t.writes()).toContainEqual([
      'set-option', '-wu', '-t', '@1', PROFILE_SET_OPTIONS.notionUserId,
    ])
    const ident = t.writes().find((c) => c[4] === '@agentboard_identity' && c[1] === '-w')
    expect(ident?.[5]).toContain(NOTION)
    expect(t.changed).toEqual([[SYSTEM_USER, slot.id]])
    t.db.close()
  })

  test('set_emails replaces the list, add_email appends and dedupes', async () => {
    const wins: Win[] = [{ session: 'agentboard', id: '@1', sets: { emails: 'n@x.co m@y.io' } }]
    const t = setup(wins)
    const slot = (t.slotStore.create(SYSTEM_USER, 'Work') as { slot: { id: string } }).slot
    wins[0].slot = slot.id
    t.profileStore.update(SYSTEM_USER, slot.id, { emails: ['old@x.co'] })
    await t.sync.reconcile()
    expect(t.profileStore.get(SYSTEM_USER, slot.id).emails).toEqual(['n@x.co', 'm@y.io'])
    expect(t.writes()).toContainEqual(['set-option', '-wu', '-t', '@1', PROFILE_SET_OPTIONS.emails])

    wins[0].sets = {}
    wins[0].addEmail = 'N@x.co c@z.io'
    t.calls.length = 0
    await t.sync.reconcile()
    expect(t.profileStore.get(SYSTEM_USER, slot.id).emails).toEqual(['n@x.co', 'm@y.io', 'c@z.io'])
    expect(t.writes()).toContainEqual(['set-option', '-wu', '-t', '@1', ADD_EMAIL_OPTION])
    t.db.close()
  })

  test('invalid email leaves profile unchanged but option is still unset', async () => {
    const wins: Win[] = [{ session: 'agentboard', id: '@1', sets: { emails: 'a@x.co not-an-email' } }]
    const t = setup(wins)
    const slot = (t.slotStore.create(SYSTEM_USER, 'Work') as { slot: { id: string } }).slot
    wins[0].slot = slot.id
    t.profileStore.update(SYSTEM_USER, slot.id, { role: 'dev' })
    await t.sync.reconcile()
    expect(t.profileStore.get(SYSTEM_USER, slot.id).emails).toEqual([])
    expect(t.writes()).toContainEqual([
      'set-option', '-wu', '-t', '@1', PROFILE_SET_OPTIONS.emails,
    ])
    t.db.close()
  })
})
