import { afterEach, beforeEach, describe, expect, test } from 'bun:test'
import TestRenderer, { act } from 'react-test-renderer'
import type { AgentSession, Session } from '@shared/types'
import ProjectFilterDropdown from '../components/ProjectFilterDropdown'
import SessionList from '../components/SessionList'
import { useSettingsStore } from '../stores/settingsStore'
import { useSessionStore } from '../stores/sessionStore'

const globalAny = globalThis as typeof globalThis & {
  window?: Window & typeof globalThis
}

const originalWindow = globalAny.window

beforeEach(() => {
  globalAny.window = {
    matchMedia: () => ({
      matches: false,
      addEventListener: () => {},
      removeEventListener: () => {},
      addListener: () => {},
      removeListener: () => {},
    }),
  } as unknown as Window & typeof globalThis

  useSettingsStore.setState({
    sessionSortMode: 'created',
    sessionSortDirection: 'desc',
    manualSessionOrder: [],
    historySessionsExpanded: false,
    showProjectName: true,
    showLastUserMessage: true,
    showSessionIdPrefix: false,
    projectFilters: [],
    hostFilters: [],
  })

  useSessionStore.setState({
    exitingSessions: new Map(),
  })
})

afterEach(() => {
  globalAny.window = originalWindow
  useSettingsStore.setState({
    sessionSortMode: 'created',
    sessionSortDirection: 'desc',
    manualSessionOrder: [],
    historySessionsExpanded: false,
    showProjectName: true,
    showLastUserMessage: true,
    showSessionIdPrefix: false,
    projectFilters: [],
    hostFilters: [],
  })
  useSessionStore.setState({
    exitingSessions: new Map(),
  })
})

const baseSession: Session = {
  id: 'session-1',
  name: 'alpha',
  tmuxWindow: 'agentboard:1',
  projectPath: '/tmp/alpha',
  status: 'working',
  lastActivity: '2024-01-01T00:00:00.000Z',
  createdAt: '2024-01-01T00:00:00.000Z',
  source: 'managed',
}

function makeAgentSession(
  sessionId: string,
  lastActivityAt: string,
  isActive = false
): AgentSession {
  return {
    sessionId,
    logFilePath: `/tmp/${sessionId}.jsonl`,
    projectPath: '/tmp/alpha',
    agentType: 'claude',
    displayName: sessionId,
    createdAt: '2024-01-01T00:00:00.000Z',
    lastActivityAt,
    isActive,
  }
}

describe('SessionList project filters', () => {
  test('marks hidden permission sessions when filters exclude them', () => {
    useSettingsStore.setState({ projectFilters: ['/tmp/visible'], hostFilters: [] })

    const sessions: Session[] = [
      { ...baseSession, id: 'visible', projectPath: '/tmp/visible', status: 'working' },
      { ...baseSession, id: 'hidden', projectPath: '/tmp/hidden', status: 'permission' },
    ]

    let renderer!: TestRenderer.ReactTestRenderer
    act(() => {
      renderer = TestRenderer.create(
        <SessionList
          sessions={sessions}
          historySessions={[]}
          selectedSessionId={null}
          loading={false}
          error={null}
          onSelect={() => {}}
          onRename={() => {}}
        />
      )
    })

    const dropdown = renderer.root.findByType(ProjectFilterDropdown)
    expect(dropdown.props.selectedProjects).toEqual(['/tmp/visible'])
    expect(dropdown.props.projects).toEqual(
      expect.arrayContaining(['/tmp/visible', '/tmp/hidden'])
    )
    expect(dropdown.props.hasHiddenPermissions).toBe(true)

    act(() => {
      renderer.unmount()
    })
  })

  test('shows ended agent records without hibernating or running sessions', () => {
    useSettingsStore.setState({ historySessionsExpanded: true })

    let renderer!: TestRenderer.ReactTestRenderer
    act(() => {
      renderer = TestRenderer.create(
        <SessionList
          sessions={[]}
          activeAgentSessions={[
            makeAgentSession('active', '2024-01-01T03:00:00.000Z', true),
          ]}
          hibernatingSessions={[
            makeAgentSession('hibernating', '2024-01-01T01:00:00.000Z'),
          ]}
          historySessions={[
            makeAgentSession('history', '2024-01-01T02:00:00.000Z'),
          ]}
          selectedSessionId={null}
          loading={false}
          error={null}
          onSelect={() => {}}
          onRename={() => {}}
          onResume={() => {}}
        />
      )
    })

    const historyRows = renderer.root.findAllByProps({ title: 'Click to preview' })
    const historyNames = historyRows.map((row) => {
      const name = row.findAllByType('span').find(
        (span) => span.props.className?.includes('text-sm font-medium text-primary')
      )
      return name?.children.join('')
    })

    expect(historyNames).toEqual(['history'])
    expect(historyRows[0]?.findAllByProps({ title: 'Wake directly' })).toHaveLength(1)

    act(() => {
      renderer.unmount()
    })
  })

  test('keeps the History header when nothing ended recently', () => {
    let renderer!: TestRenderer.ReactTestRenderer
    act(() => {
      renderer = TestRenderer.create(
        <SessionList
          sessions={[]}
          hibernatingSessions={[makeAgentSession('hibernating', '2024-01-01T01:00:00.000Z')]}
          historySessions={[]}
          selectedSessionId={null}
          loading={false}
          error={null}
          onSelect={() => {}}
          onRename={() => {}}
          onResume={() => {}}
        />
      )
    })

    const headers = renderer.root.findAllByType('button').filter((button) =>
      button.findAll((node) => node.children.includes('History')).length > 0
    )
    expect(headers.length).toBeGreaterThan(0)

    act(() => {
      renderer.unmount()
    })
  })
})
