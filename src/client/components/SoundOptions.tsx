/**
 * SoundOptions.tsx - Volume and clip choice for each notification sound.
 * Applies immediately, so the preview always plays what is selected.
 */
import { useSettingsStore } from '../stores/settingsStore'
import { DEFAULT_SOUND_CHOICES, SOUND_CATALOG, type SoundRole } from '../utils/soundCatalog'
import { previewSound, primeAudio } from '../utils/sound'
import { useAppTranslation } from '../i18n/useAppTranslation'
import { Switch } from './Switch'

const ROLES: SoundRole[] = ['attention', 'completion', 'failure']

export default function SoundOptions() {
  const { t } = useAppTranslation()
  const volume = useSettingsStore((state) => state.soundVolume)
  const setVolume = useSettingsStore((state) => state.setSoundVolume)
  const choices = useSettingsStore((state) => state.soundChoices)
  const setChoice = useSettingsStore((state) => state.setSoundChoice)
  const soundOnFailure = useSettingsStore((state) => state.soundOnFailure)
  const setSoundOnFailure = useSettingsStore((state) => state.setSoundOnFailure)

  return (
    <>
      <div className="flex items-center justify-between gap-3">
        <label htmlFor="sound-volume" className="flex-1 text-sm text-primary">{t('sounds.volume')}</label>
        <input
          id="sound-volume"
          type="range"
          min={0}
          max={1}
          step={0.05}
          value={volume}
          onChange={(event) => setVolume(Number(event.target.value))}
          className="w-32 accent-accent"
        />
      </div>
      {ROLES.map((role) => {
        const selected = choices?.[role] ?? DEFAULT_SOUND_CHOICES[role]
        return (
          <div key={role} className="flex items-center justify-between gap-2">
            <div className="flex-1 text-sm text-primary">{t(`sounds.${role}`)}</div>
            {SOUND_CATALOG[role].length > 1 && (
              <select
                aria-label={t(`sounds.${role}`)}
                value={selected}
                onChange={(event) => {
                  setChoice(role, event.target.value)
                  void primeAudio()
                  void previewSound(role, event.target.value)
                }}
                className="rounded border border-border bg-surface px-2 py-1 text-xs text-primary"
              >
                {SOUND_CATALOG[role].map((option) => (
                  <option key={option.id} value={option.id}>{option.label}</option>
                ))}
              </select>
            )}
            <button
              type="button"
              className="btn px-2 py-1 text-xs"
              onClick={() => {
                void primeAudio()
                void previewSound(role, selected)
              }}
            >
              {t('settings.test')}
            </button>
          </div>
        )
      })}
      <div className="flex items-center justify-between">
        <div className="flex-1 text-sm text-primary">{t('sounds.failureToggle')}</div>
        <Switch checked={soundOnFailure} onCheckedChange={setSoundOnFailure} />
      </div>
    </>
  )
}
