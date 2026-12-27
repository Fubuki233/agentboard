/**
 * ChatQuestionCard.tsx - Claude's option questions (AskUserQuestion) inside a reply:
 * single or multiple choice, an own answer per question, submit or skip.
 */
import { useState, type FormEvent } from 'react'
import { CheckCircleIcon } from '@untitledui-icons/react/line'
import type { ChatPart, ChatQuestion, ChatQuestionAnswer, ChatQuestionAnswers } from '@shared/acp'

type QuestionPart = Extract<ChatPart, { type: 'question' }>

export interface ChatQuestionCardProps {
  part: QuestionPart
  /** `null` skips the question. Rejects when the answer did not arrive. */
  onAnswer?: (requestId: string, answers: ChatQuestionAnswers | null) => Promise<void>
}

interface Draft {
  selected: string[]
  custom: string
  customChosen: boolean
}

const EMPTY_DRAFT: Draft = { selected: [], custom: '', customChosen: false }

function draftAnswer(draft: Draft): ChatQuestionAnswer | null {
  const custom = draft.customChosen ? draft.custom.trim() : ''
  if (draft.selected.length === 0 && !custom) return null
  return { selected: draft.selected, ...(custom ? { custom } : {}) }
}

function answerText(question: ChatQuestion, answer: ChatQuestionAnswer | undefined): string {
  const picked = question.options
    .filter((option) => answer?.selected.includes(option.value))
    .map((option) => option.label)
  return [...picked, ...(answer?.custom ? [answer.custom] : [])].join('、') || '未回答'
}

function QuestionFields({
  question,
  name,
  draft,
  onChange,
}: {
  question: ChatQuestion
  name: string
  draft: Draft
  onChange: (draft: Draft) => void
}) {
  const type = question.multiple ? 'checkbox' : 'radio'
  const inputClass = 'mt-1 h-4 w-4 shrink-0 accent-accent md:mt-[3px] md:h-3.5 md:w-3.5'
  const rowClass = (chosen: boolean) =>
    `flex min-h-[42px] cursor-pointer items-start gap-2.5 rounded-md border px-3 py-2 transition-colors md:min-h-0 ${
      chosen ? 'border-accent bg-accent/10' : 'border-border bg-base hover:bg-hover'
    }`

  const toggle = (value: string, checked: boolean) => {
    if (!question.multiple) onChange({ ...draft, selected: [value], customChosen: false })
    else if (checked) onChange({ ...draft, selected: [...draft.selected, value] })
    else onChange({ ...draft, selected: draft.selected.filter((v) => v !== value) })
  }
  const chooseCustom = (chosen: boolean, custom = draft.custom) =>
    onChange({
      selected: chosen && !question.multiple ? [] : draft.selected,
      custom,
      customChosen: chosen,
    })

  return (
    <fieldset className="min-w-0">
      <legend className="mb-2 whitespace-pre-wrap break-words font-medium text-primary">
        {question.text}
      </legend>
      <div className="space-y-1.5">
        {question.options.map((option) => {
          const chosen = draft.selected.includes(option.value)
          return (
            <label key={option.value} className={rowClass(chosen)}>
              <input
                type={type}
                name={name}
                value={option.value}
                checked={chosen}
                onChange={(event) => toggle(option.value, event.target.checked)}
                className={inputClass}
              />
              <span className="min-w-0 flex-1 break-words">
                <span className="block text-primary">{option.label}</span>
                {option.description && (
                  <span className="mt-0.5 block text-[13px] leading-5 text-secondary md:text-xs md:leading-5">
                    {option.description}
                  </span>
                )}
              </span>
            </label>
          )
        })}
        {question.customKey && (
          <div className={rowClass(draft.customChosen)}>
            <input
              type={type}
              name={name}
              aria-label="其他答案"
              checked={draft.customChosen}
              onChange={(event) => chooseCustom(event.target.checked)}
              className={inputClass}
            />
            <textarea
              rows={1}
              value={draft.custom}
              placeholder="其他答案"
              aria-label="填写其他答案"
              onChange={(event) => chooseCustom(event.target.value !== '', event.target.value)}
              className="max-h-40 min-w-0 flex-1 resize-none bg-transparent text-primary [field-sizing:content] placeholder:text-muted focus:outline-none"
            />
          </div>
        )}
      </div>
    </fieldset>
  )
}

function OpenQuestion({ part, onAnswer }: ChatQuestionCardProps) {
  const [drafts, setDrafts] = useState<Record<string, Draft>>({})
  const [sending, setSending] = useState(false)
  const [error, setError] = useState<string | null>(null)

  const answers: ChatQuestionAnswers = {}
  for (const question of part.questions) {
    const answer = draftAnswer(drafts[question.key] ?? EMPTY_DRAFT)
    if (answer) answers[question.key] = answer
  }
  const canSubmit = Object.keys(answers).length > 0

  const send = async (value: ChatQuestionAnswers | null) => {
    if (!onAnswer || sending) return
    setSending(true)
    setError(null)
    try {
      // The card stays locked until the stream brings its answered state.
      await onAnswer(part.requestId, value)
    } catch (err) {
      setError(err instanceof Error && err.message ? err.message : '提交回答失败')
      setSending(false)
    }
  }

  return (
    <form
      onSubmit={(event: FormEvent) => {
        event.preventDefault()
        if (canSubmit) void send(answers)
      }}
    >
      <fieldset disabled={sending} className="min-w-0 space-y-4 disabled:opacity-60">
        {part.questions.map((question) => (
          <QuestionFields
            key={question.key}
            question={question}
            name={`${part.requestId}-${question.key}`}
            draft={drafts[question.key] ?? EMPTY_DRAFT}
            onChange={(draft) => setDrafts((all) => ({ ...all, [question.key]: draft }))}
          />
        ))}
      </fieldset>
      {error && (
        <p role="alert" className="mt-2.5 text-xs text-danger">
          {error}
        </p>
      )}
      <div className="mt-3 flex flex-wrap items-center gap-2">
        <button
          type="submit"
          disabled={!canSubmit || sending}
          className="min-h-[42px] rounded-md bg-accent px-3.5 py-2 text-sm font-medium text-accent-foreground transition-colors hover:bg-accent/90 disabled:opacity-50 md:min-h-0 md:px-2.5 md:py-1 md:text-xs"
        >
          提交
        </button>
        <button
          type="button"
          disabled={sending}
          onClick={() => void send(null)}
          className="min-h-[42px] rounded-md border border-border px-3.5 py-2 text-sm text-secondary hover:bg-hover hover:text-primary disabled:opacity-50 md:min-h-0 md:px-2.5 md:py-1 md:text-xs"
        >
          跳过
        </button>
      </div>
    </form>
  )
}

export default function ChatQuestionCard({ part, onAnswer }: ChatQuestionCardProps) {
  const open = part.status === 'pending'
  return (
    <div
      className={`my-2 rounded-xl border bg-elevated p-3.5 text-[16px] leading-6 md:text-sm md:leading-5 ${
        open ? 'border-approval/60' : 'border-border'
      }`}
      data-testid="chat-question-card"
      data-status={part.status}
    >
      {open ? (
        <OpenQuestion part={part} onAnswer={onAnswer} />
      ) : (
        <div className="space-y-2.5">
          {part.questions.map((question) => (
            <div key={question.key} className="break-words">
              <div className="whitespace-pre-wrap text-secondary">{question.text}</div>
              {part.status === 'answered' && (
                <div className="mt-1 flex items-start gap-1.5 text-primary">
                  <CheckCircleIcon className="mt-0.5 h-4 w-4 shrink-0 text-waiting" />
                  <span className="min-w-0 whitespace-pre-wrap">
                    {answerText(question, part.answers?.[question.key])}
                  </span>
                </div>
              )}
            </div>
          ))}
          {part.status !== 'answered' && (
            <div className="text-xs text-muted">{part.status === 'skipped' ? '已跳过' : '已取消'}</div>
          )}
        </div>
      )}
    </div>
  )
}
