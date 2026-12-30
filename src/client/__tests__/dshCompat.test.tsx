import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, mock, test } from 'bun:test'
import TestRenderer, { act, type ReactTestInstance } from 'react-test-renderer'
import AgentIcon from '../components/AgentIcon'
import NewSessionPage from '../components/chat/NewSessionPage'
import { buildTmuxCommandForAcpChat, mapTmuxAgentToAcpId } from '../lib/sessionModeSwitch'
import { isValidPreset, reconcileCommandPresets, useSettingsStore } from '../stores/settingsStore'
import { useChatStore } from '../stores/chatStore'
import { getAgentLabel } from '../utils/sessionModel'

const globalAny = globalThis as typeof globalThis & {
  window?: Window & typeof globalThis
  document?: Document
}

const originalWindow = globalAny.window
const originalDocument = globalAny.document
const originalChat = useChatStore.getState()
const originalSettings = useSettingsStore.getState()
const mounted: TestRenderer.ReactTestRenderer[] = []

beforeAll(() => {
  globalAny.window = {
    innerWidth: 1280,
    innerHeight: 800,
    addEventListener: () => {},
    removeEventListener: () => {},
    matchMedia: () => ({
      matches: false,
      addEventListener: () => {},
      removeEventListener: () => {},
      addListener: () => {},
      removeListener: () => {},
    }),
  } as unknown as Window & typeof globalThis

  globalAny.document = {
    addEventListener: () => {},
    removeEventListener: () => {},
  } as unknown as Document
})

afterAll(() => {
  globalAny.window = originalWindow
  globalAny.document = originalDocument
})

beforeEach(() => {
  useChatStore.setState({
    agents: [],
    agentsLoaded: false,
    chats: [],
    chatsLoaded: true,
    loadAgents: mock(async () => {}),
    loadChats: mock(async () => {}),
  })
  useSettingsStore.setState({ systemUserPaths: {} })
})

afterEach(() => {
  for (const renderer of mounted.splice(0)) {
    act(() => {
      renderer.unmount()
    })
  }
  useChatStore.setState(originalChat, true)
  useSettingsStore.setState(originalSettings, true)
})

describe('AgentIcon dsh support', () => {
  test('renders DeepSeek SVG for agentType="dsh" in monochrome and colorful modes and for dsh command', () => {
    const mono = TestRenderer.create(<AgentIcon agentType="dsh" className="dsh-mono" />)
    const monoSvg = mono.root.findByProps({ 'aria-label': 'DeepSeek' })
    expect(monoSvg.props.className).toBe('dsh-mono')
    expect(monoSvg.props['data-colorful']).toBeUndefined()

    const colorful = TestRenderer.create(<AgentIcon agentType="dsh" colorful className="h-8 w-8" />)
    const colorfulSvg = colorful.root.findByProps({ 'aria-label': 'DeepSeek' })
    expect(colorfulSvg.props['data-colorful']).toBe('true')
    expect(colorful.root.findAllByType('linearGradient').length).toBeGreaterThanOrEqual(1)

    const byCmd = TestRenderer.create(<AgentIcon command="dsh --profile acp" />)
    expect(byCmd.root.findByProps({ 'aria-label': 'DeepSeek' })).toBeTruthy()
  })
})

describe('NewSessionPage DEFAULT_AGENTS includes dsh', () => {
  test('includes dsh (DeepSeek Harness) in default agent picker choices when store agents are empty', async () => {
    let renderer!: TestRenderer.ReactTestRenderer
    await act(async () => {
      renderer = TestRenderer.create(
        <NewSessionPage
          systemUser="zyh"
          initialCwd="/shared/agentboard"
          onCreated={() => {}}
          onOpenChat={() => {}}
          onCreateTerminal={() => {}}
          onOpenAdvancedTerminal={() => {}}
        />,
        {
          createNodeMock: () => ({
            focus: () => {},
            setSelectionRange: () => {},
            addEventListener: () => {},
            removeEventListener: () => {},
            style: {},
            scrollHeight: 24,
            value: '',
          }),
        }
      )
    })
    mounted.push(renderer)

    const pickers = renderer.root.findAll(
      (node: ReactTestInstance) => typeof node.type === 'function' && node.props.label === 'Agent'
    )
    expect(pickers).toHaveLength(1)
    const groups = pickers[0]!.props.groups as Array<{
      choices: Array<{ value: string; name: string; description?: string }>
    }>
    const choices = groups.flatMap((g) => g.choices)
    expect(choices).toContainEqual({
      value: 'dsh',
      name: 'DeepSeek Harness',
      description: undefined,
    })
  })
})

describe('sessionModel, sessionModeSwitch, and settingsStore dsh helpers', () => {
  test('maps dsh labels, tmux-to-ACP ids, and ACP-to-tmux commands', () => {
    expect(getAgentLabel('dsh')).toBe('DSH')
    expect(mapTmuxAgentToAcpId('dsh')).toBe('dsh')
    expect(mapTmuxAgentToAcpId(undefined, '/home/zyh/.local/bin/dsh --profile acp')).toBe('dsh')
    expect(buildTmuxCommandForAcpChat({ agentId: 'dsh', acpSessionId: 'abc' })).toBe('dsh')
  })

  test('validates and preserves presets with agentType "dsh"', () => {
    const dshPreset = {
      id: 'custom-dsh',
      label: 'DeepSeek',
      command: 'dsh',
      isBuiltIn: false,
      agentType: 'dsh' as const,
    }
    expect(isValidPreset(dshPreset)).toBe(true)
    const reconciled = reconcileCommandPresets([dshPreset])
    expect(reconciled.find((p) => p.id === 'custom-dsh')?.agentType).toBe('dsh')
  })
})
