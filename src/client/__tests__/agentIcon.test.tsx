import { describe, expect, test, mock } from 'bun:test'
import TestRenderer from 'react-test-renderer'

const iconStub =
  (testId: string) =>
  ({ className }: { className?: string }) => (
    <svg data-testid={testId} className={className} />
  )

mock.module('@untitledui-icons/react/line', () => ({
  HandIcon: iconStub('hand-icon'),
  PlusIcon: iconStub('plus-icon'),
  FolderIcon: iconStub('folder-icon'),
  MoveIcon: iconStub('move-icon'),
  TerminalIcon: iconStub('terminal-icon'),
  CornerDownLeftIcon: iconStub('corner-down-left-icon'),
  XCloseIcon: iconStub('x-close-icon'),
  DotsVerticalIcon: iconStub('dots-vertical-icon'),
  Menu01Icon: iconStub('menu-01-icon'),
}))

const { default: AgentIcon } = await import('../components/AgentIcon')

describe('AgentIcon', () => {
  test('renders Anthropic icon for claude sessions', () => {
    const renderer = TestRenderer.create(
      <AgentIcon agentType="claude" className="icon" />
    )

    const icon = renderer.root.findByProps({ 'aria-label': 'Anthropic' })
    expect(icon.props.className).toBe('icon')
  })

  test('renders Anthropic icon for claude-prefixed agents', () => {
    const renderer = TestRenderer.create(
      <AgentIcon agentType="claude-rp" className="icon" />
    )

    const icon = renderer.root.findByProps({ 'aria-label': 'Anthropic' })
    expect(icon.props.className).toBe('icon')
  })

  test('renders OpenAI icon based on command', () => {
    const renderer = TestRenderer.create(
      <AgentIcon command="Codex --help" />
    )

    expect(renderer.root.findByProps({ 'aria-label': 'OpenAI' })).toBeTruthy()
  })

  test('renders Antigravity icon for agy agentType and command', () => {
    const byType = TestRenderer.create(
      <AgentIcon agentType="agy" className="agy-icon" />
    )
    const monoSvg = byType.root.findByProps({ 'aria-label': 'Antigravity' })
    expect(monoSvg.props.className).toBe('agy-icon')
    expect(monoSvg.props['data-colorful']).toBeUndefined()

    const byCommand = TestRenderer.create(
      <AgentIcon command="agy --model gemini" />
    )
    expect(byCommand.root.findByProps({ 'aria-label': 'Antigravity' })).toBeTruthy()
  })

  test('renders colorful multi-stop gradient logos when colorful is enabled', () => {
    const agy = TestRenderer.create(
      <AgentIcon agentType="agy" colorful className="h-12 w-12" />
    )
    const agySvg = agy.root.findByProps({ 'aria-label': 'Antigravity' })
    expect(agySvg.props['data-colorful']).toBe('true')
    expect(agy.root.findAllByType('radialGradient').length).toBeGreaterThanOrEqual(4)

    const claude = TestRenderer.create(<AgentIcon agentType="claude" colorful />)
    expect(claude.root.findByProps({ 'aria-label': 'Anthropic' }).props['data-colorful']).toBe('true')

    const codex = TestRenderer.create(<AgentIcon agentType="codex" colorful />)
    expect(codex.root.findByProps({ 'aria-label': 'OpenAI' }).props['data-colorful']).toBe('true')
  })

  test('falls back to terminal icon for unknown agent', () => {
    const renderer = TestRenderer.create(
      <AgentIcon command="bash" className="fallback" />
    )

    const fallback = renderer.root.findByProps({ 'data-testid': 'terminal-icon' })
    expect(fallback.props.className).toBe('fallback')
  })
})
