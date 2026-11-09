/**
 * soundCatalog.ts - Bundled notification sounds and their loudness correction.
 * Sources: Kenney Interface Sounds (CC0) and SND by Dentsu (snd.dev).
 * `gain` brings each clip to the same peak, since the packs differ widely.
 */
export type SoundRole = 'attention' | 'completion' | 'failure'

export interface SoundOption {
  id: string
  label: string
  file: string
  gain: number
}

export const SOUND_CATALOG: Record<SoundRole, SoundOption[]> = {
  attention: [
    { id: 'kenney-question', label: 'Kenney Question', file: 'attention-kenney-question1.wav', gain: 0.78 },
    { id: 'kenney-bong', label: 'Kenney Bong', file: 'attention-kenney-bong.wav', gain: 0.78 },
    { id: 'snd-industrial', label: 'SND Industrial', file: 'attention-snd-industrial-notification.wav', gain: 1.24 },
    { id: 'snd-piano-caution', label: 'SND Piano', file: 'attention-snd-piano-caution.wav', gain: 1.24 },
  ],
  completion: [
    { id: 'kenney-confirm', label: 'Kenney Confirm', file: 'completion-kenney-confirm1.wav', gain: 0.78 },
    { id: 'kenney-confirm-soft', label: 'Kenney Confirm 2', file: 'completion-kenney-confirm3.wav', gain: 0.78 },
    { id: 'snd-piano-select', label: 'SND Piano', file: 'completion-snd-piano-select.wav', gain: 2.21 },
    { id: 'snd-sine-celebration', label: 'SND Sine', file: 'completion-snd-sine-celebration.wav', gain: 1.24 },
  ],
  failure: [
    { id: 'kenney-error', label: 'Kenney Error', file: 'failure-kenney-error3.wav', gain: 0.74 },
    { id: 'kenney-error-alt', label: 'Kenney Error 2', file: 'failure-kenney-error6.wav', gain: 0.77 },
    { id: 'snd-piano-disabled', label: 'SND Piano', file: 'failure-snd-piano-disabled.wav', gain: 1.24 },
  ],
}

export const DEFAULT_SOUND_CHOICES: Record<SoundRole, string> = {
  attention: 'kenney-question',
  completion: 'kenney-confirm',
  failure: 'kenney-error',
}

export function resolveSound(role: SoundRole, id: string | undefined): SoundOption {
  const options = SOUND_CATALOG[role]
  return options.find((option) => option.id === id) ?? options[0]
}
