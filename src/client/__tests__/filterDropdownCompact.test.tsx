import { beforeAll, describe, expect, test } from 'bun:test'
import TestRenderer, { act, type ReactTestInstance } from 'react-test-renderer'
import FolderIcon from '@untitledui-icons/react/line/esm/FolderIcon'
import Server01Icon from '@untitledui-icons/react/line/esm/Server01Icon'

await import('../i18n/index')
const { default: i18n } = await import('i18next')
const { default: ProjectFilterDropdown } = await import('../components/ProjectFilterDropdown')
const { default: HostFilterDropdown } = await import('../components/HostFilterDropdown')

beforeAll(async () => {
  await i18n.changeLanguage('en')
})

function renderProject(compact: boolean) {
  return TestRenderer.create(
    <ProjectFilterDropdown
      compact={compact}
      projects={['/alpha', '/beta']}
      selectedProjects={[]}
      onSelect={() => {}}
      hasHiddenPermissions={false}
    />
  )
}

function renderHost(compact: boolean) {
  return TestRenderer.create(
    <HostFilterDropdown compact={compact} hosts={['box-a', 'box-b']} selectedHosts={[]} onSelect={() => {}} />
  )
}

/** The open menu, identified by its role. */
function menu(root: ReactTestInstance): ReactTestInstance | undefined {
  return root.findAll((node) => node.props.role === 'menu')[0]
}

function openMenu(renderer: TestRenderer.ReactTestRenderer, label: string) {
  const button = renderer.root.findByProps({ 'aria-label': label })
  act(() => {
    button.props.onClick()
  })
}

describe('ProjectFilterDropdown compact', () => {
  test('the regular button shows the folder icon', () => {
    const renderer = renderProject(false)
    expect(renderer.root.findAllByType(FolderIcon)).toHaveLength(1)
    act(() => renderer.unmount())
  })

  test('the compact button hides the folder icon', () => {
    const renderer = renderProject(true)
    expect(renderer.root.findAllByType(FolderIcon)).toHaveLength(0)
    act(() => renderer.unmount())
  })

  test('the regular menu opens leftward', () => {
    const renderer = renderProject(false)
    openMenu(renderer, 'Filter by project')
    expect(menu(renderer.root)?.props.className).toContain('left-0')
    act(() => renderer.unmount())
  })

  test('the compact menu opens rightward', () => {
    const renderer = renderProject(true)
    openMenu(renderer, 'Filter by project')
    const className = menu(renderer.root)?.props.className as string
    expect(className).toContain('right-0')
    expect(className).not.toContain('left-0')
    act(() => renderer.unmount())
  })
})

describe('HostFilterDropdown compact', () => {
  test('the regular button shows the server icon', () => {
    const renderer = renderHost(false)
    expect(renderer.root.findAllByType(Server01Icon)).toHaveLength(1)
    act(() => renderer.unmount())
  })

  test('the compact menu opens rightward', () => {
    const renderer = renderHost(true)
    openMenu(renderer, 'Filter by host')
    const className = menu(renderer.root)?.props.className as string
    expect(className).toContain('right-0')
    expect(className).not.toContain('left-0')
    act(() => renderer.unmount())
  })

  test('the regular menu opens leftward', () => {
    const renderer = renderHost(false)
    openMenu(renderer, 'Filter by host')
    expect(menu(renderer.root)?.props.className).toContain('left-0')
    act(() => renderer.unmount())
  })
})
