import {
  useEffect,
  useState,
  type KeyboardEvent,
  type MouseEvent,
  type ReactNode,
} from 'react'
import ReactMarkdown, { type Components, type Options as ReactMarkdownOptions } from 'react-markdown'
import remarkBreaks from 'remark-breaks'
import remarkGfm from 'remark-gfm'
import { normalizeDetectedFilePath } from '../lib/filePathDetection'
import type { HighlightedMarkdownCode } from '../lib/markdownHighlight'

export type MarkdownContentVariant = 'compact' | 'document'

export interface MarkdownContentProps {
  content: string
  variant?: MarkdownContentVariant
  className?: string
  resolveImageUrl?: (source: string) => string | null
  onImageOpen?: (source: string, alt: string) => void
  onFileOpen?: (path: string) => void
  rehypePlugins?: ReactMarkdownOptions['rehypePlugins']
}

function localFilePathFromHref(href: string | undefined): string | null {
  if (!href || href.startsWith('#') || href.startsWith('//')) return null
  if (/^[a-z][a-z\d+.-]*:/i.test(href)) return null

  const pathWithoutQuery = href.split(/[?#]/, 1)[0]
  if (!pathWithoutQuery) return null
  try {
    return normalizeDetectedFilePath(decodeURIComponent(pathWithoutQuery)) || null
  } catch {
    return normalizeDetectedFilePath(pathWithoutQuery) || null
  }
}

function MarkdownLink({
  children,
  href,
  onFileOpen,
}: {
  children?: ReactNode
  href?: string
  onFileOpen?: (path: string) => void
}) {
  const filePath = onFileOpen ? localFilePathFromHref(href) : null
  return (
    <a
      href={href}
      target="_blank"
      rel="noreferrer noopener"
      className="break-words text-accent underline underline-offset-2 hover:text-primary"
      onClick={filePath ? (event) => {
        event.preventDefault()
        event.stopPropagation()
        onFileOpen?.(filePath)
      } : undefined}
    >
      {children}
    </a>
  )
}

function MarkdownImage({
  alt,
  src,
  onOpen,
}: {
  alt?: string
  src?: string
  onOpen?: (source: string, alt: string) => void
}) {
  const [failed, setFailed] = useState(false)

  useEffect(() => {
    setFailed(false)
  }, [src])

  if (!src || failed) {
    return (
      <span className="my-2 inline-flex rounded border border-border bg-surface px-2 py-1 text-xs text-muted">
        {alt || 'Image'}
      </span>
    )
  }

  const open = (event: MouseEvent | KeyboardEvent) => {
    if (!onOpen) return
    event.preventDefault()
    event.stopPropagation()
    onOpen(src, alt ?? '')
  }

  return onOpen ? (
    <span
      role="button"
      tabIndex={0}
      className="my-4 inline-block max-w-full cursor-zoom-in rounded-md outline-none ring-accent focus-visible:ring-2"
      aria-label={alt || 'Preview image'}
      onClick={open}
      onKeyDown={(event) => {
        if (event.key === 'Enter' || event.key === ' ') open(event)
      }}
    >
      <img
        src={src}
        alt={alt ?? ''}
        loading="lazy"
        className="max-w-full rounded-md border border-border"
        onError={() => setFailed(true)}
      />
    </span>
  ) : (
    <img
      src={src}
      alt={alt ?? ''}
      loading="lazy"
      className="my-4 max-w-full rounded-md border border-border"
      onError={() => setFailed(true)}
    />
  )
}

function MarkdownCode({ className, children }: { className?: string; children?: ReactNode }) {
  const source = String(children ?? '')
  const isBlock = (className?.includes('language-') ?? false) || source.includes('\n')
  const [highlighted, setHighlighted] = useState<HighlightedMarkdownCode | null>(null)

  useEffect(() => {
    if (!isBlock) {
      setHighlighted(null)
      return
    }
    let active = true
    void import('../lib/markdownHighlight').then(({ highlightMarkdownCode }) => {
      if (active) {
        setHighlighted(highlightMarkdownCode(source, className, true))
      }
    })
    return () => {
      active = false
    }
  }, [className, isBlock, source])

  if (highlighted) {
    return (
      <code
        className={`hljs language-${highlighted.language}`}
        dangerouslySetInnerHTML={{ __html: highlighted.html }}
      />
    )
  }
  if (isBlock) return <code className={className}>{children}</code>
  return <code className="rounded bg-surface px-1 py-0.5 text-[0.9em] text-primary">{children}</code>
}

function createMarkdownComponents(variant: MarkdownContentVariant): Components {
  const document = variant === 'document'
  return {
    p: ({ children }) => (
      <p className={document ? 'my-4 first:mt-0 last:mb-0' : 'my-2 first:mt-0 last:mb-0'}>
        {children}
      </p>
    ),
    a: ({ children, href }) => <MarkdownLink href={href}>{children}</MarkdownLink>,
    ul: ({ children }) => (
      <ul className={`${document ? 'my-4' : 'my-2'} list-disc space-y-1 pl-6`}>{children}</ul>
    ),
    ol: ({ children }) => (
      <ol className={`${document ? 'my-4' : 'my-2'} list-decimal space-y-1 pl-6`}>{children}</ol>
    ),
    li: ({ children }) => <li className={document ? 'leading-7' : 'leading-6'}>{children}</li>,
    h1: ({ children }) => (
      <h1 className={document
        ? 'mb-4 mt-8 border-b border-border pb-2 text-2xl font-semibold first:mt-0'
        : 'mb-1 mt-3 text-base font-semibold first:mt-0'}
      >
        {children}
      </h1>
    ),
    h2: ({ children }) => (
      <h2 className={document
        ? 'mb-3 mt-8 border-b border-border/70 pb-2 text-xl font-semibold first:mt-0'
        : 'mb-1 mt-3 text-sm font-semibold first:mt-0'}
      >
        {children}
      </h2>
    ),
    h3: ({ children }) => (
      <h3 className={document
        ? 'mb-2 mt-6 text-lg font-semibold first:mt-0'
        : 'mb-1 mt-3 text-sm font-semibold first:mt-0'}
      >
        {children}
      </h3>
    ),
    h4: ({ children }) => <h4 className="mb-2 mt-5 font-semibold first:mt-0">{children}</h4>,
    strong: ({ children }) => <strong className="font-semibold text-primary">{children}</strong>,
    em: ({ children }) => <em className="italic">{children}</em>,
    blockquote: ({ children }) => (
      <blockquote className={`${document ? 'my-4' : 'my-2'} border-l-2 border-accent/50 pl-4 text-secondary`}>
        {children}
      </blockquote>
    ),
    hr: () => <hr className={document ? 'my-8 border-border' : 'my-3 border-border'} />,
    pre: ({ children }) => (
      <pre className={`${document ? 'my-4 text-sm' : 'my-2 text-xs'} overflow-x-auto rounded-md border border-border bg-base p-3 leading-relaxed text-secondary`}>
        {children}
      </pre>
    ),
    code: ({ className, children }) => <MarkdownCode className={className}>{children}</MarkdownCode>,
    table: ({ children }) => (
      <div className={document ? 'my-5 overflow-x-auto' : 'my-2 overflow-x-auto'}>
        <table className={`w-full border-collapse ${document ? 'text-sm' : 'text-xs'}`}>{children}</table>
      </div>
    ),
    th: ({ children }) => (
      <th className="border border-border bg-surface px-3 py-2 text-left font-semibold">{children}</th>
    ),
    td: ({ children }) => <td className="border border-border px-3 py-2 align-top">{children}</td>,
    img: ({ alt, src }) => <MarkdownImage alt={alt} src={src} />,
  }
}

const compactComponents = createMarkdownComponents('compact')
const documentComponents = createMarkdownComponents('document')

export default function MarkdownContent({
  content,
  variant = 'compact',
  className = '',
  resolveImageUrl,
  onImageOpen,
  onFileOpen,
  rehypePlugins,
}: MarkdownContentProps) {
  const baseComponents = variant === 'document' ? documentComponents : compactComponents
  const components = resolveImageUrl || onImageOpen || onFileOpen
    ? {
        ...baseComponents,
        a: ({ children, href }: { children?: ReactNode; href?: string }) => (
          <MarkdownLink href={href} onFileOpen={onFileOpen}>{children}</MarkdownLink>
        ),
        img: ({ alt, src }: { alt?: string; src?: string }) => (
          <MarkdownImage
            alt={alt}
            src={src && resolveImageUrl ? resolveImageUrl(src) ?? undefined : src}
            onOpen={onImageOpen}
          />
        ),
      }
    : baseComponents
  const typography = variant === 'document' ? 'text-[15px] leading-7' : 'text-sm leading-6'

  return (
    <div className={`markdown-content min-w-0 break-words text-primary [overflow-wrap:anywhere] ${typography} ${className}`.trim()}>
      <ReactMarkdown
        remarkPlugins={[remarkGfm, remarkBreaks]}
        rehypePlugins={rehypePlugins}
        components={components}
      >
        {content}
      </ReactMarkdown>
    </div>
  )
}
