import { afterEach, describe, expect, test } from 'bun:test'
import TestRenderer, { act } from 'react-test-renderer'
import LanguageSelect from '../components/LanguageSelect'
import i18n, {
  changeAppLanguage,
  LANGUAGE_STORAGE_KEY,
  normalizeLanguage,
} from '../i18n'
import { resources } from '../i18n/resources'

const globalWithDom = globalThis as unknown as {
  window?: Window
  document?: Document
}
const originalWindow = globalWithDom.window
const originalDocument = globalWithDom.document

function createStorage(): Storage {
  const values = new Map<string, string>()
  return {
    getItem: (key) => values.get(key) ?? null,
    setItem: (key, value) => values.set(key, value),
    removeItem: (key) => values.delete(key),
    clear: () => values.clear(),
    key: (index) => [...values.keys()][index] ?? null,
    get length() { return values.size },
  } as Storage
}

afterEach(async () => {
  globalWithDom.window = originalWindow
  globalWithDom.document = originalDocument
  await i18n.changeLanguage('en')
})

describe('localization', () => {
  test('normalizes browser locales and keeps both resource trees aligned', () => {
    expect(normalizeLanguage('zh-Hans-CN')).toBe('zh-CN')
    expect(normalizeLanguage('en-US')).toBe('en')
    expect(Object.keys(resources.en.translation)).toEqual(
      Object.keys(resources['zh-CN'].translation)
    )
  })

  test('persists a selection and updates the document language', async () => {
    const localStorage = createStorage()
    const documentElement = { lang: '' }
    globalWithDom.window = { localStorage } as Window
    globalWithDom.document = { documentElement } as unknown as Document

    await changeAppLanguage('zh-CN')

    expect(localStorage.getItem(LANGUAGE_STORAGE_KEY)).toBe('zh-CN')
    expect(documentElement.lang).toBe('zh-CN')
    expect(i18n.language).toBe('zh-CN')
  })

  test('the shared selector changes language immediately', async () => {
    const localStorage = createStorage()
    globalWithDom.window = { localStorage } as Window
    globalWithDom.document = { documentElement: { lang: '' } } as unknown as Document
    let renderer!: TestRenderer.ReactTestRenderer

    await act(async () => {
      renderer = TestRenderer.create(<LanguageSelect />)
    })
    const select = renderer.root.findByType('select')
    await act(async () => {
      await select.props.onChange({ target: { value: 'zh-CN' } })
    })

    expect(i18n.language).toBe('zh-CN')
    expect(renderer.toJSON()).toBeTruthy()
    await act(async () => renderer.unmount())
  })
})
