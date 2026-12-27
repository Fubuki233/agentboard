// The question card in an ACP reply: choosing, own answers, sending, and finished states.
import { describe, expect, test } from 'bun:test'
import TestRenderer, { act } from 'react-test-renderer'
import type { ChatPart, ChatQuestion, ChatQuestionAnswers } from '@shared/acp'
import ChatPartsView from '../components/chat/ChatPartsView'

type QuestionPart = Extract<ChatPart, { type: 'question' }>
type Instance = TestRenderer.ReactTestInstance

const first: ChatQuestion = {
  key: 'question_0',
  text: 'Which database?',
  multiple: false,
  options: [
    { value: 'A', label: 'SQLite', description: 'one file' },
    { value: 'B', label: 'Postgres', description: 'a server' },
  ],
  customKey: 'question_0_custom',
}
const second: ChatQuestion = {
  key: 'question_1',
  text: 'Which features?',
  multiple: true,
  options: [
    { value: 'x', label: 'Search' },
    { value: 'y', label: 'Export' },
    { value: 'z', label: 'Import' },
  ],
  customKey: 'question_1_custom',
}

function part(questions: ChatQuestion[], overrides: Partial<QuestionPart> = {}): QuestionPart {
  return { type: 'question', id: 'question-1', requestId: 'r1', questions, status: 'pending', ...overrides }
}

function text(node: Instance): string {
  return node.children.map((c) => (typeof c === 'string' ? c : text(c))).join('')
}

function render(parts: ChatPart[], onAnswer?: (id: string, answers: ChatQuestionAnswers | null) => Promise<void>) {
  let renderer!: TestRenderer.ReactTestRenderer
  act(() => {
    renderer = TestRenderer.create(<ChatPartsView parts={parts} onAnswerQuestion={onAnswer} />)
  })
  const root = renderer.root
  const host = (type: string) => root.findAll((n) => n.type === type)
  const inputs = (type: 'radio' | 'checkbox') => host('input').filter((n) => n.props.type === type)
  const button = (label: string) => host('button').find((n) => text(n) === label)!
  const pick = (type: 'radio' | 'checkbox', value: string) => {
    const input = inputs(type).find((n) => n.props.value === value)!
    act(() => input.props.onChange({ target: { checked: true, value } }))
  }
  const write = (index: number, value: string) =>
    act(() => host('textarea')[index]!.props.onChange({ target: { value } }))
  const submit = () =>
    act(async () => {
      host('form')[0]!.props.onSubmit({ preventDefault: () => {} })
    })
  const skip = () =>
    act(async () => {
      button('跳过').props.onClick({ preventDefault: () => {} })
    })
  return { renderer, host, inputs, button, pick, write, submit, skip, all: () => text(root as Instance) }
}

/** A missing own answer and an empty one mean the same. */
const tidy = (answers: ChatQuestionAnswers | null) =>
  answers &&
  Object.fromEntries(
    Object.entries(answers).map(([key, a]) => [key, { selected: a.selected, custom: a.custom ?? '' }])
  )

describe('question card', () => {
  test('shows the options and submits the picks', async () => {
    const calls: Array<[string, ChatQuestionAnswers | null]> = []
    const { customKey: _, ...noOwnAnswer } = second
    const view = render([part([first, noOwnAnswer])], async (id, a) => {
      calls.push([id, a])
    })
    for (const shown of ['Which database?', 'SQLite', 'one file', 'Postgres', 'a server', 'Which features?', 'Export']) {
      expect(view.all()).toContain(shown)
    }
    // Only the question with a customKey offers an own answer.
    expect(view.host('textarea').map((n) => n.props.placeholder)).toEqual(['其他答案'])
    expect(view.button('提交').props.disabled).toBe(true)

    view.pick('radio', 'B')
    view.pick('checkbox', 'x')
    view.pick('checkbox', 'z')
    expect(view.button('提交').props.disabled).toBe(false)
    await view.submit()

    expect(calls.map(([id, a]) => [id, tidy(a)])).toEqual([
      ['r1', { question_0: { selected: ['B'], custom: '' }, question_1: { selected: ['x', 'z'], custom: '' } }],
    ])
    act(() => view.renderer.unmount())
  })

  test('an own answer replaces a single pick and adds to multiple picks', async () => {
    const calls: Array<ChatQuestionAnswers | null> = []
    const view = render([part([first, second])], async (_id, a) => {
      calls.push(a)
    })
    view.pick('radio', 'A')
    view.write(0, 'DuckDB')
    view.pick('checkbox', 'y')
    view.write(1, 'Sync')
    expect(view.inputs('radio').filter((n) => n.props.checked)).toHaveLength(1)
    expect(view.inputs('radio').find((n) => n.props.value === 'A')!.props.checked).toBe(false)
    await view.submit()

    expect(calls).toEqual([
      { question_0: { selected: [], custom: 'DuckDB' }, question_1: { selected: ['y'], custom: 'Sync' } },
    ])
    act(() => view.renderer.unmount())
  })

  test('keeps the choices after a failure, sends again and can skip', async () => {
    const calls: Array<ChatQuestionAnswers | null> = []
    let fail!: (error: Error) => void
    let reject = true
    const view = render([part([first])], (_id, a) => {
      calls.push(a)
      if (!reject) return Promise.resolve()
      return new Promise<void>((_resolve, r) => {
        fail = r
      })
    })
    view.pick('radio', 'B')
    await view.submit()
    expect(view.button('提交').props.disabled).toBe(true)
    expect(view.button('跳过').props.disabled).toBe(true)

    await act(async () => fail(new Error('网络断开')))
    const alert = view.renderer.root.find((n) => n.props.role === 'alert')
    expect(text(alert)).toContain('网络断开')
    expect(view.inputs('radio').find((n) => n.props.value === 'B')!.props.checked).toBe(true)
    expect(view.button('提交').props.disabled).toBe(false)
    expect(view.button('跳过').props.disabled).toBe(false)

    reject = false
    await view.submit()
    expect(calls).toHaveLength(2)
    expect(calls[1]).toEqual(calls[0]!)
    act(() => view.renderer.unmount())

    const skipped = render([part([first])], async (_id, a) => {
      calls.push(a)
    })
    await skipped.skip()
    expect(calls.at(-1)).toBeNull()
    act(() => skipped.renderer.unmount())
  })

  test('finished questions are read only and hide the tool call that asked', () => {
    const tool = (id: string, title: string): ChatPart => ({ type: 'tool', id, title, status: 'completed' })
    const view = render([
      tool('tool-ask', 'AskUserQuestionCall'),
      tool('tool-other', 'ReadFileCall'),
      part([first, second], {
        status: 'answered',
        toolCallId: 'tool-ask',
        answers: { question_0: { selected: ['B'] } },
      }),
      part([first], { id: 'question-2', requestId: 'r2', status: 'skipped' }),
      part([first], { id: 'question-3', requestId: 'r3', status: 'expired' }),
    ])
    const cards = view.renderer.root.findAll(
      (n) => typeof n.type === 'string' && n.props['data-testid'] === 'chat-question-card'
    )
    expect(cards).toHaveLength(3)
    expect(text(cards[0]!)).toContain('Which database?')
    expect(text(cards[0]!)).toContain('Postgres')
    expect(text(cards[0]!)).not.toContain('SQLite')
    expect(text(cards[0]!)).toContain('未回答')
    expect(text(cards[1]!)).toContain('已跳过')
    expect(text(cards[2]!)).toContain('已取消')
    for (const tag of ['input', 'textarea']) expect(view.host(tag)).toHaveLength(0)
    expect(view.host('button').filter((n) => ['提交', '跳过'].includes(text(n)))).toHaveLength(0)
    expect(view.all()).toContain('ReadFileCall')
    expect(view.all()).not.toContain('AskUserQuestionCall')
    act(() => view.renderer.unmount())
  })
})
