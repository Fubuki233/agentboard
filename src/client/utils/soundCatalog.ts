/**
 * soundCatalog.ts - Bundled notification sounds and their loudness correction.
 * Sources: Superset (ping) and Vibe Kanban (abstract sounds).
 * `gain` brings each clip to the same peak, since the clips differ in loudness.
 */
export type SoundRole = 'attention' | 'completion' | 'failure'

export interface SoundOption {
  id: string
  label: string
  file: string
  gain: number
}

export const SOUND_CATALOG: Record<SoundRole, SoundOption[]> = {
  attention: [{ id: 'superset-ping', label: 'Ping', file: 'attention-superset-ping.mp3', gain: 1.24 }],
  completion: [{ id: 'vk-abstract3', label: 'Abstract 3', file: 'completion-vk-abstract3.wav', gain: 1.26 }],
  failure: [{ id: 'vk-abstract4', label: 'Abstract 4', file: 'failure-vk-abstract4.wav', gain: 0.97 }],
}

export const DEFAULT_SOUND_CHOICES: Record<SoundRole, string> = {
  attention: 'superset-ping',
  completion: 'vk-abstract3',
  failure: 'vk-abstract4',
}

export function resolveSound(role: SoundRole, id: string | undefined): SoundOption {
  const options = SOUND_CATALOG[role]
  return options.find((option) => option.id === id) ?? options[0]
}
