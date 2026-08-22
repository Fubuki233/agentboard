import { useAppTranslation } from '../i18n/useAppTranslation'
import {
  changeAppLanguage,
  normalizeLanguage,
} from '../i18n'
import type { AppLanguage } from '../i18n/resources'

interface LanguageSelectProps {
  id?: string
  className?: string
  showLabel?: boolean
}

export default function LanguageSelect({
  id = 'app-language',
  className = '',
  showLabel = true,
}: LanguageSelectProps) {
  const { t, i18n } = useAppTranslation()
  const language = normalizeLanguage(i18n.resolvedLanguage ?? i18n.language)

  return (
    <label className={`block ${className}`} htmlFor={id}>
      {showLabel && (
        <span className="mb-1.5 block text-[11px] font-medium uppercase tracking-[0.1em] text-secondary">
          {t('language.label')}
        </span>
      )}
      <select
        id={id}
        className="input h-[40px]"
        value={language}
        onChange={(event) => changeAppLanguage(event.target.value as AppLanguage)}
        aria-label={t('language.label')}
      >
        <option value="en">{t('language.english')}</option>
        <option value="zh-CN">{t('language.chinese')}</option>
      </select>
    </label>
  )
}
