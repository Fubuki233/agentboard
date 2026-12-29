import { afterAll, afterEach, describe, expect, mock, test } from 'bun:test'
import TestRenderer, { act } from 'react-test-renderer'
import type { AgentSession, Session } from '@shared/types'
import type { PhoneTerminals } from '../components/phone/usePhoneTerminals'

await import('../i18n/index')
const { default: PhoneTerminalBar } = await import('../components/phone/PhoneTerminalBar')
const { usePhoneTerminals } = await import('../components/phone/usePhoneTerminals')
const { useWorkspaceStore } = await import('../stores/workspaceStore')

const session = (id: string): Session => ({
  id,
  name: id,
  tmuxWindow: `agentboard:${id}`,
  projectPath: '/tmp/project',
  status: 'working',
  lastActivity: '2026-11-09T10:00:00.000Z',
  createdAt: '2026-11-09T09:00:00.000Z',
  source: 'managed',
})
const sessions = [session('s1'), session('s2'), session('s3')]

const mounted: TestRenderer.ReactTestRenderer[] = []
const reset = () =>
  useWorkspaceStore.setState({ bottomTerminalIds: [], activeBottomTerminalId: null, bottomTerminalOpen: false })
afterEach(() => {
  for (const renderer of mounted.splice(0)) act(() => renderer.unmount())
  reset()
})
afterAll(reset)

function read(input: Partial<Parameters<typeof usePhoneTerminals>[0]>): PhoneTerminals {
  let result!: PhoneTerminals
  function Probe() {
    result = usePhoneTerminals({
      sessions,
      selectedSession: null,
      selectedHibernatingSession: null,
      hasChat: false,
      ...input,
    })
    return null
  }
  act(() => {
    mounted.push(TestRenderer.create(<Probe />))
  })
  return result
}
const tabIds = (result: PhoneTerminals) => result.tabs.map((tab) => tab.id)

describe('usePhoneTerminals', () => {
  test('over a chat it shows the active docked terminal, and only while open', () => {
    useWorkspaceStore.setState({ bottomTerminalIds: ['s1', 's2'], activeBottomTerminalId: 's1' })
    const closed = read({ hasChat: true, selectedSession: sessions[2] })
    expect(closed.isShown).toBe(false)
    expect(closed.session?.id).toBe('s1')
    expect(tabIds(closed)).toEqual(['s1', 's2'])

    useWorkspaceStore.setState({ bottomTerminalOpen: true })
    expect(read({ hasChat: true }).isShown).toBe(true)
  })

  test('without a chat it shows the selected session, giving an undocked one its own tab', () => {
    useWorkspaceStore.setState({ bottomTerminalIds: ['s1'], activeBottomTerminalId: 's1' })
    const result = read({ selectedSession: sessions[2] })
    expect(result.isShown).toBe(true)
    expect(result.session?.id).toBe('s3')
    expect(tabIds(result)).toEqual(['s1', 's3'])

    const hibernating = { sessionId: 'h1', displayName: 'asleep', projectPath: '/tmp/p' } as AgentSession
    const asleep = read({ selectedHibernatingSession: hibernating })
    expect(asleep.hibernatingSession?.sessionId).toBe('h1')
    expect(tabIds(asleep)).toEqual(['s1', 'h1'])
  })
})

describe('PhoneTerminalBar', () => {
  const tabs = [
    { id: 's1', name: 'one', column: 'running' as const },
    { id: 's2', name: 'two', column: 'idle' as const },
  ]
  const element = (props: Partial<Parameters<typeof PhoneTerminalBar>[0]>) => (
    <PhoneTerminalBar menuButton={null} tabs={tabs} activeId="s1" onSelectTab={() => {}} onNewTerminal={() => {}} {...props} />
  )
  function render(props: Partial<Parameters<typeof PhoneTerminalBar>[0]>) {
    let renderer!: TestRenderer.ReactTestRenderer
    act(() => {
      renderer = TestRenderer.create(element(props))
    })
    mounted.push(renderer)
    return (testId: string) =>
      renderer.root.findAll((node) => typeof node.type === 'string' && node.props['data-testid'] === testId)
  }

  test('tabs and new terminal report back; the way back to the chat needs a chat', () => {
    const onSelectTab = mock((_id: string) => {})
    const onNewTerminal = mock(() => {})
    const onBackToChat = mock(() => {})
    const find = render({ onSelectTab, onNewTerminal, onBackToChat })
    act(() => find('phone-terminal-tab-s2')[0]!.props.onClick())
    act(() => find('phone-terminal-new')[0]!.props.onClick())
    act(() => find('phone-terminal-back')[0]!.props.onClick())
    expect(onSelectTab).toHaveBeenCalledWith('s2')
    expect(onNewTerminal).toHaveBeenCalledTimes(1)
    expect(onBackToChat).toHaveBeenCalledTimes(1)
    expect(render({})('phone-terminal-back')).toHaveLength(0)
  })

  test("a rename input takes the active tab's place", () => {
    const find = render({ renameInput: <input data-testid="rename" /> })
    expect(find('rename')).toHaveLength(1)
    expect(find('phone-terminal-tab-s1')).toHaveLength(0)
    expect(find('phone-terminal-tab-s2')).toHaveLength(1)
  })
})
