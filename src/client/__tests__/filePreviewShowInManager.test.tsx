import { beforeAll, describe, expect, mock, test } from 'bun:test'
import TestRenderer, { act, type ReactTestInstance } from 'react-test-renderer'

await import('../i18n/index')
const { default: i18n } = await import('i18next')
const { default: FilePreviewModal } = await import('../components/FilePreviewModal')

beforeAll(async () => {
  await i18n.changeLanguage('en')
})

function render(extra: { onShowInFileManager?: (path: string) => void }) {
  let renderer: TestRenderer.ReactTestRenderer | undefined
  act(() => {
    renderer = TestRenderer.create(
      <FilePreviewModal
        sessionId="s1"
        systemUser=""
        path="/work/project/notes.txt"
        onClose={() => {}}
        {...extra}
      />
    )
  })
  return { root: renderer!.root, renderer: renderer! }
}

function showButton(root: ReactTestInstance): ReactTestInstance | undefined {
  return root.findAll((node) => node.type === 'button' && node.props['data-testid'] === 'show-in-file-manager')[0]
}

describe('FilePreviewModal show in file manager', () => {
  test('the button is absent without onShowInFileManager', () => {
    const { root, renderer } = render({})
    expect(showButton(root)).toBeUndefined()
    act(() => {
      renderer.unmount()
    })
  })

  test('the button calls onShowInFileManager with the resolved path', () => {
    const onShowInFileManager = mock((_path: string) => {})
    const { root, renderer } = render({ onShowInFileManager })
    const button = showButton(root)
    expect(button).toBeDefined()
    act(() => {
      button!.props.onClick()
    })
    expect(onShowInFileManager).toHaveBeenCalledTimes(1)
    expect(onShowInFileManager.mock.calls[0]?.[0]).toBe('/work/project/notes.txt')
    act(() => {
      renderer.unmount()
    })
  })
})
