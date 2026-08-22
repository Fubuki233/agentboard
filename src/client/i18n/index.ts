import i18n from 'i18next'
import { initReactI18next } from 'react-i18next'
import { resources, type AppLanguage } from './resources'

export const LANGUAGE_STORAGE_KEY = 'agentboard-language'
export const SUPPORTED_LANGUAGES: readonly AppLanguage[] = ['en', 'zh-CN']

export function normalizeLanguage(language: string | null | undefined): AppLanguage {
  return language?.toLowerCase().startsWith('zh') ? 'zh-CN' : 'en'
}

export function getInitialLanguage(): AppLanguage {
  if (typeof window === 'undefined') return 'en'
  try {
    const stored = window.localStorage?.getItem(LANGUAGE_STORAGE_KEY)
    if (stored && SUPPORTED_LANGUAGES.includes(stored as AppLanguage)) {
      return stored as AppLanguage
    }
  } catch {
    // Storage can be unavailable in privacy-restricted browser contexts.
  }
  return normalizeLanguage(window.navigator?.language)
}

function applyDocumentLanguage(language: AppLanguage) {
  if (typeof document !== 'undefined') {
    document.documentElement.lang = language
  }
}

const initialLanguage = getInitialLanguage()

void i18n.use(initReactI18next).init({
  resources,
  lng: initialLanguage,
  fallbackLng: 'en',
  supportedLngs: SUPPORTED_LANGUAGES,
  load: 'currentOnly',
  interpolation: { escapeValue: false },
  returnNull: false,
})

applyDocumentLanguage(initialLanguage)

export async function changeAppLanguage(language: AppLanguage): Promise<void> {
  await i18n.changeLanguage(language)
  try {
    window.localStorage?.setItem(LANGUAGE_STORAGE_KEY, language)
  } catch {
    // The in-memory language still changes when persistence is unavailable.
  }
  applyDocumentLanguage(language)
}

export default i18n
