import { describe, expect, test } from 'bun:test'
import fs from 'node:fs'
import path from 'node:path'
import {
  DEFAULT_SOUND_CHOICES,
  SOUND_CATALOG,
  resolveSound,
  type SoundRole,
} from '../utils/soundCatalog'

const ROLES = Object.keys(SOUND_CATALOG) as SoundRole[]
const SOUNDS_DIR = path.resolve(import.meta.dir, '../../../public/sounds')

describe('sound catalog', () => {
  test('covers attention, completion and failure roles', () => {
    expect(ROLES.sort()).toEqual(['attention', 'completion', 'failure'])
  })

  test.each(ROLES)('role %s has at least one option', (role) => {
    expect(SOUND_CATALOG[role].length).toBeGreaterThanOrEqual(1)
  })

  test.each(ROLES)('option ids are unique within role %s', (role) => {
    const ids = SOUND_CATALOG[role].map((option) => option.id)
    expect(new Set(ids).size).toBe(ids.length)
  })

  test.each(ROLES)('every file in role %s exists under public/sounds', (role) => {
    for (const option of SOUND_CATALOG[role]) {
      expect(fs.existsSync(path.join(SOUNDS_DIR, option.file))).toBe(true)
    }
  })

  test.each(ROLES)('default choice for role %s resolves within that role', (role) => {
    const defaultId = DEFAULT_SOUND_CHOICES[role]
    const ids = SOUND_CATALOG[role].map((option) => option.id)
    expect(ids).toContain(defaultId)
    expect(resolveSound(role, defaultId).id).toBe(defaultId)
  })

  test.each(ROLES)('resolveSound falls back to the first option for an unknown id in role %s', (role) => {
    expect(resolveSound(role, 'no-such-sound-id')).toBe(SOUND_CATALOG[role][0])
  })

  test.each(ROLES)('resolveSound falls back to the first option when id is undefined in role %s', (role) => {
    expect(resolveSound(role, undefined)).toBe(SOUND_CATALOG[role][0])
  })

  test('resolveSound returns the matching option for a known id', () => {
    const last = SOUND_CATALOG.failure[SOUND_CATALOG.failure.length - 1]!
    expect(resolveSound('failure', last.id)).toBe(last)
  })

  test('an id from another role does not resolve, falling back to the first option', () => {
    const attentionId = SOUND_CATALOG.attention[0]!.id
    expect(resolveSound('completion', attentionId)).toBe(SOUND_CATALOG.completion[0])
  })
})
