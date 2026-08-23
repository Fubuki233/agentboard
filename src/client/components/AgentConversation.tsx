import { useEffect, useRef, useState } from 'react'
import type {
  AgentApprovalRequest,
  AgentConversationSnapshot,
} from '@shared/types'
import type { HighlightedMarkdownCode } from '../lib/markdownHighlight'
import MarkdownContent from './MarkdownContent'
import { useAppTranslation } from '../i18n/useAppTranslation'

interface AgentConversationProps {
  snapshot: AgentConversationSnapshot | null
  onRespond: (
    requestId: string,
    response: {
      decision?: 'accept' | 'acceptForSession' | 'decline' | 'cancel'
      answers?: Record<string, string[]>
    }
  ) => void
}

export default function AgentConversation({
  snapshot,
  onRespond,
}: AgentConversationProps) {
  const { t } = useAppTranslation()
  const scrollRef = useRef<HTMLDivElement>(null)
  const shouldFollowRef = useRef(true)

  useEffect(() => {
    const container = scrollRef.current
    if (!container || !shouldFollowRef.current) return
    container.scrollTop = container.scrollHeight
  }, [snapshot?.items, snapshot?.pendingRequests])

  if (!snapshot) {
    return (
      <div className="flex h-full items-center justify-center text-sm text-muted" role="status">
        {t('agent.connecting')}
      </div>
    )
  }

  return (
    <div
      ref={scrollRef}
      className="agent-conversation mobile-scroll-y h-full overflow-y-auto overscroll-contain bg-base"
      data-testid="agent-conversation"
      onScroll={(event) => {
        const target = event.currentTarget
        shouldFollowRef.current =
          target.scrollHeight - target.scrollTop - target.clientHeight < 96
      }}
    >
      <div className="mx-auto flex min-h-full w-full max-w-5xl flex-col gap-3 px-3 py-4 pb-8 sm:px-5 md:gap-4 md:px-8">
        {snapshot.error && (
          <div className="rounded-lg border border-danger/40 bg-danger/10 px-3 py-2 text-sm text-danger" role="alert">
            {snapshot.error}
          </div>
        )}

        {snapshot.items.length === 0 && !snapshot.error && (
          <div className="flex flex-1 items-center justify-center text-sm text-muted">
            {snapshot.status === 'connecting'
              ? t('agent.connecting')
              : t('agent.empty')}
          </div>
        )}

        {snapshot.items.map((item) => {
          if (item.kind === 'user') {
            const deliveryStatus = item.status === 'queued' ||
              item.status === 'sending' || item.status === 'failed'
              ? item.status
              : undefined
            return (
              <div key={item.id} className="flex justify-end">
                <div
                  className={`agent-message-user max-w-[88%] whitespace-pre-wrap break-words rounded-2xl rounded-br-md border px-3.5 py-2.5 text-sm leading-6 text-white sm:max-w-[78%] ${deliveryStatus === 'queued' ? 'agent-message-queued border-waiting/55 bg-accent/70' : deliveryStatus === 'failed' ? 'agent-message-failed border-danger/60 bg-danger/45' : 'border-transparent bg-accent'}`}
                  data-delivery-status={deliveryStatus}
                >
                  <div>{item.content}</div>
                  {deliveryStatus && (
                    <div className={`mt-1 text-right text-[10px] font-medium leading-4 ${deliveryStatus === 'queued' ? 'text-waiting' : deliveryStatus === 'failed' ? 'text-red-100' : 'text-blue-100'}`}>
                      {deliveryStatus === 'queued'
                        ? t('agent.queued')
                        : deliveryStatus === 'failed'
                          ? t('agent.sendFailed')
                          : t('agent.sending')}
                    </div>
                  )}
                </div>
              </div>
            )
          }

          if (item.kind === 'assistant') {
            return (
              <article
                key={item.id}
                className="agent-message-assistant min-w-0 rounded-r-xl border border-border border-l-2 border-l-accent bg-surface/70 px-3.5 py-3 text-sm text-primary sm:px-4"
              >
                <MarkdownContent content={item.content || '…'} />
              </article>
            )
          }

          if (item.kind === 'command') {
            return (
              <details
                key={item.id}
                className="agent-command group min-w-0 rounded-lg border border-working/30 bg-elevated"
              >
                <summary className="cursor-pointer break-all px-3 py-2 font-mono text-xs text-primary marker:text-working">
                  <span className="mr-2 select-none font-semibold text-working" aria-hidden="true">$</span>
                  <SyntaxHighlightedCode content={item.title || t('agent.command')} language="bash" />
                  <ItemStatus status={item.status} />
                </summary>
                {item.content && (
                  <pre className="agent-command-output mobile-scroll-code overflow-x-auto border-t border-working/20 bg-black/25 p-3 text-xs leading-5 text-secondary">
                    <code>{item.content}</code>
                  </pre>
                )}
              </details>
            )
          }

          if (item.kind === 'file-change') {
            return (
              <details key={item.id} className="agent-file-change min-w-0 rounded-lg border border-[color:var(--syntax-title)]/30 bg-elevated">
                <summary className="cursor-pointer px-3 py-2 text-xs font-medium text-[var(--syntax-title)] marker:text-[var(--syntax-title)]">
                  <span className="mr-2 select-none" aria-hidden="true">Δ</span>
                  {item.title || t('agent.fileChanges')}
                  <ItemStatus status={item.status} />
                </summary>
                <pre className="mobile-scroll-code overflow-x-auto border-t border-border bg-black/20 p-3 text-xs leading-5 text-secondary">
                  <SyntaxHighlightedCode content={item.content} language="diff" />
                </pre>
              </details>
            )
          }

          if (item.kind === 'tool') {
            const toolLanguage = /^[\s\n]*[{[]/.test(item.content) ? 'json' : undefined
            return (
              <details key={item.id} className="agent-tool min-w-0 rounded-lg border border-[color:var(--syntax-variable)]/30 bg-elevated">
                <summary className="cursor-pointer px-3 py-2 text-xs font-medium text-[var(--syntax-variable)] marker:text-[var(--syntax-variable)]">
                  <span className="mr-2 select-none" aria-hidden="true">◆</span>
                  {item.title || t('agent.tool')}
                  <ItemStatus status={item.status} />
                </summary>
                <pre className="mobile-scroll-code overflow-x-auto border-t border-border bg-black/20 p-3 text-xs leading-5 text-secondary">
                  {toolLanguage
                    ? <SyntaxHighlightedCode content={item.content} language={toolLanguage} />
                    : <code>{item.content}</code>}
                </pre>
              </details>
            )
          }

          if (!item.content) return null
          const isPlan = item.kind === 'plan'
          return (
            <details
              key={item.id}
              className={`min-w-0 border-l-2 pl-3 text-xs text-secondary ${isPlan ? 'agent-plan border-[var(--syntax-title)]' : 'agent-reasoning border-[var(--syntax-comment)]'}`}
            >
              <summary className={`cursor-pointer py-1 font-medium ${isPlan ? 'text-[var(--syntax-title)]' : 'text-[var(--syntax-comment)]'}`}>
                <span className="mr-2 select-none" aria-hidden="true">{isPlan ? '•' : '›'}</span>
                {isPlan ? t('agent.plan') : t('agent.reasoning')}
              </summary>
              <div className="whitespace-pre-wrap break-words py-1 leading-5">
                {item.content}
              </div>
            </details>
          )
        })}

        {snapshot.pendingRequests.map((request) => (
          <ApprovalCard
            key={request.requestId}
            request={request}
            onRespond={onRespond}
          />
        ))}

        {snapshot.status === 'working' && (
          <div className="flex items-center gap-2 py-1 text-xs text-muted" role="status">
            <span className="size-2 animate-pulse rounded-full bg-working" />
            {t('agent.working')}
          </div>
        )}
      </div>
    </div>
  )
}

function SyntaxHighlightedCode({
  content,
  language,
}: {
  content: string
  language: string
}) {
  const [highlighted, setHighlighted] = useState<HighlightedMarkdownCode | null>(null)

  useEffect(() => {
    let active = true
    void import('../lib/markdownHighlight').then(({ highlightSourceCode }) => {
      if (active) setHighlighted(highlightSourceCode(content, language))
    })
    return () => {
      active = false
    }
  }, [content, language])

  return highlighted ? (
    <code
      className={`hljs language-${highlighted.language}`}
      dangerouslySetInnerHTML={{ __html: highlighted.html }}
    />
  ) : <code>{content}</code>
}

function ItemStatus({ status }: { status?: string }) {
  if (!status) return null
  const statusClass = status === 'completed'
    ? 'text-working'
    : status === 'failed' || status === 'declined'
      ? 'text-danger'
      : 'text-waiting'

  return (
    <span className={`ml-2 text-[10px] font-normal ${statusClass}`}>
      {status}
    </span>
  )
}

function ApprovalCard({
  request,
  onRespond,
}: {
  request: AgentApprovalRequest
  onRespond: AgentConversationProps['onRespond']
}) {
  const { t } = useAppTranslation()
  const [answers, setAnswers] = useState<Record<string, string[]>>({})

  if (request.kind === 'user-input') {
    return (
      <div className="rounded-xl border border-approval/45 bg-approval/10 p-3">
        <div className="mb-3 text-sm font-medium text-primary">{request.title}</div>
        <div className="space-y-3">
          {(request.questions ?? []).map((question) => (
            <fieldset key={question.id}>
              <legend className="mb-1.5 text-xs text-secondary">
                {question.header}: {question.question}
              </legend>
              {question.options?.length ? (
                <div className="grid gap-1.5">
                  {question.options.map((option) => (
                    <label key={option.label} className="flex cursor-pointer gap-2 rounded-lg border border-border bg-surface p-2 text-xs text-primary">
                      <input
                        type="radio"
                        name={`${request.requestId}-${question.id}`}
                        checked={answers[question.id]?.[0] === option.label}
                        onChange={() => setAnswers((current) => ({
                          ...current,
                          [question.id]: [option.label],
                        }))}
                      />
                      <span>
                        {option.label}
                        {option.description && (
                          <span className="ml-1 text-muted">{option.description}</span>
                        )}
                      </span>
                    </label>
                  ))}
                </div>
              ) : (
                <input
                  type={question.secret ? 'password' : 'text'}
                  className="input w-full text-sm"
                  value={answers[question.id]?.[0] ?? ''}
                  onChange={(event) => setAnswers((current) => ({
                    ...current,
                    [question.id]: [event.target.value],
                  }))}
                />
              )}
            </fieldset>
          ))}
        </div>
        <div className="mt-3 flex justify-end gap-2">
          <button type="button" className="btn" onClick={() => onRespond(request.requestId, { decision: 'cancel' })}>
            {t('common.cancel')}
          </button>
          <button type="button" className="btn btn-primary" onClick={() => onRespond(request.requestId, { answers })}>
            {t('common.confirm')}
          </button>
        </div>
      </div>
    )
  }

  return (
    <div className="rounded-xl border border-approval/45 bg-approval/10 p-3">
      <div className="text-sm font-medium text-primary">{request.title}</div>
      {request.detail && (
        <pre className="mobile-scroll-code mt-2 overflow-x-auto rounded-lg bg-black/25 p-2 text-xs leading-5 text-secondary">
          <code>{request.detail}</code>
        </pre>
      )}
      <div className="mt-3 flex flex-wrap justify-end gap-2">
        <button type="button" className="btn" onClick={() => onRespond(request.requestId, { decision: 'decline' })}>
          {t('agent.decline')}
        </button>
        <button type="button" className="btn" onClick={() => onRespond(request.requestId, { decision: 'acceptForSession' })}>
          {t('agent.acceptSession')}
        </button>
        <button type="button" className="btn btn-primary" onClick={() => onRespond(request.requestId, { decision: 'accept' })}>
          {t('agent.accept')}
        </button>
      </div>
    </div>
  )
}
