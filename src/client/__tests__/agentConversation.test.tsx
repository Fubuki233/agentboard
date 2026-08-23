import { describe, expect, test } from 'bun:test'
import { createElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import type { AgentConversationSnapshot } from '../../shared/types'
import AgentConversation from '../components/AgentConversation'

const snapshot: AgentConversationSnapshot = {
  sessionId: 'app-server-session',
  threadId: 'thread-1',
  status: 'ready',
  models: [],
  pendingRequests: [],
  items: [
    {
      id: 'assistant',
      kind: 'assistant',
      content: 'Use `bun test` to verify the change.',
    },
    {
      id: 'reasoning',
      kind: 'reasoning',
      content: 'Inspect the relevant code path.',
    },
    {
      id: 'plan',
      kind: 'plan',
      content: '1. Patch\n2. Verify',
    },
    {
      id: 'command',
      kind: 'command',
      title: 'bun run test',
      content: '12 pass',
      status: 'completed',
    },
    {
      id: 'queued-user',
      kind: 'user',
      content: 'Run the extended checks too.',
      status: 'queued',
    },
    {
      id: 'file-change',
      kind: 'file-change',
      title: 'File changes',
      content: '@@ -1 +1 @@\n-old\n+new',
      status: 'completed',
    },
    {
      id: 'tool',
      kind: 'tool',
      title: 'read_file',
      content: '{"ok":true}',
      status: 'completed',
    },
  ],
}

describe('AgentConversation', () => {
  test('renders TUI-like semantic treatments for structured app-server items', () => {
    const html = renderToStaticMarkup(createElement(AgentConversation, {
      snapshot,
      onRespond: () => {},
    }))

    expect(html).toContain('agent-message-assistant')
    expect(html).toContain('agent-reasoning')
    expect(html).toContain('agent-plan')
    expect(html).toContain('agent-command')
    expect(html).toContain('agent-command-output')
    expect(html).toContain('agent-file-change')
    expect(html).toContain('agent-tool')
    expect(html.match(/mobile-scroll-code/g)?.length).toBe(3)
    expect(html).not.toContain('max-h-[32rem]')
    expect(html).toContain('agent-message-queued')
    expect(html).toContain('data-delivery-status="queued"')
    expect(html).toContain('Queued')
    expect(html).toContain('text-working')
    expect(html).not.toContain('<details open=""')
  })
})
