import {
  Children,
  cloneElement,
  createContext,
  isValidElement,
  memo,
  useContext,
  useEffect,
  useMemo,
  useState,
  type KeyboardEvent,
  type MouseEvent,
  type ReactNode,
} from 'react'
import File02Icon from '@untitledui-icons/react/line/esm/File02Icon'
import katex from 'katex'
import ReactMarkdown, { defaultUrlTransform, type Components, type Options as ReactMarkdownOptions } from 'react-markdown'
import rehypeKatex from 'rehype-katex'
import remarkBreaks from 'remark-breaks'
import remarkCjkFriendly from 'remark-cjk-friendly/parseOnly'
import remarkGfm from 'remark-gfm'
import remarkMath from 'remark-math'
import { detectFilePaths, parseFileReference } from '../lib/filePathDetection'
import type { HighlightedMarkdownCode } from '../lib/markdownHighlight'
import { installMarkdownTheme } from '../lib/markdownTheme'
import MarkdownMermaid from './MarkdownMermaid'

/**
 * `compact` is styled here for chat-sized snippets; `document` (the file reader)
 * renders plain HTML styled by GitHub's Markdown stylesheet.
 */
export type MarkdownContentVariant = 'compact' | 'document'

export interface MarkdownContentProps {
  content: string
  variant?: MarkdownContentVariant
  className?: string
  resolveImageUrl?: (source: string) => string | null
  onImageOpen?: (source: string, alt: string) => void
  onFileOpen?: (path: string, line?: number) => void
  rehypePlugins?: ReactMarkdownOptions['rehypePlugins']
}

function markdownUrlTransform(url: string): string {
  const trimmed = url.trim()
  if (/^file:\/\//i.test(trimmed)) return trimmed
  return defaultUrlTransform(url)
}

function localFileRefFromHref(href: string | undefined): { path: string; line?: number } | null {
  if (!href || href.startsWith('#') || href.startsWith('//')) return null
  let normalizedHref = href.trim()
  if (/^file:\/\//i.test(normalizedHref)) {
    normalizedHref = normalizedHref.replace(/^file:\/\//i, '')
    if (/^\/[a-zA-Z]:\//.test(normalizedHref)) normalizedHref = normalizedHref.slice(1)
  } else if (/^[a-z][a-z\d+.-]*:/i.test(normalizedHref)) {
    return null
  }

  // Strip query string while preserving #L123 / #L123-L145 anchors for parseFileReference.
  const hashIdx = normalizedHref.indexOf('#')
  const hashPart = hashIdx >= 0 ? normalizedHref.slice(hashIdx) : ''
  const beforeHash = hashIdx >= 0 ? normalizedHref.slice(0, hashIdx) : normalizedHref
  const pathPart = beforeHash.split('?', 1)[0] ?? ''
  if (!pathPart) return null

  let decodedPath = pathPart
  try {
    decodedPath = decodeURIComponent(pathPart)
  } catch {
    decodedPath = pathPart
  }
  const refInput = /^#L\d+/i.test(hashPart) ? `${decodedPath}${hashPart}` : decodedPath
  const parsed = parseFileReference(refInput)
  if (!parsed.path) return null
  return parsed
}

function resolveFinalImageSrc(
  src: string | undefined,
  resolveImageUrl?: (source: string) => string | null
): string | undefined {
  if (!src) return undefined
  const trimmed = src.trim()
  if (!trimmed) return undefined
  if (/^(?:https?:|data:image\/|blob:)/i.test(trimmed)) return trimmed
  if (resolveImageUrl) {
    return resolveImageUrl(trimmed) ?? undefined
  }
  return trimmed
}

function MarkdownLink({
  children,
  href,
  onFileOpen,
  plain = false,
}: {
  children?: ReactNode
  href?: string
  onFileOpen?: (path: string, line?: number) => void
  plain?: boolean
}) {
  const fileRef = localFileRefFromHref(href)
  const isLocalFile = Boolean(fileRef)
  return (
    <a
      href={href}
      target={isLocalFile ? undefined : '_blank'}
      rel={isLocalFile ? undefined : 'noreferrer noopener'}
      className={plain ? undefined : 'break-words text-accent underline underline-offset-2 hover:text-primary'}
      onClick={
        fileRef
          ? (event) => {
              event.preventDefault()
              event.stopPropagation()
              onFileOpen?.(fileRef.path, fileRef.line)
            }
          : undefined
      }
    >
      {children}
    </a>
  )
}

function MarkdownImage({
  alt,
  src,
  onOpen,
  showCaption = false,
}: {
  alt?: string
  src?: string
  onOpen?: (source: string, alt: string) => void
  showCaption?: boolean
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

  const imageElement = onOpen ? (
    <span
      role="button"
      tabIndex={0}
      className="my-2 inline-block max-w-full cursor-zoom-in rounded-md outline-none ring-accent focus-visible:ring-2"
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
      className="my-2 max-w-full rounded-md border border-border"
      onError={() => setFailed(true)}
    />
  )

  if (showCaption && alt?.trim()) {
    return (
      <figure className="my-2 flex flex-col items-center gap-1.5">
        {imageElement}
        <figcaption className="text-center text-xs text-secondary">{alt}</figcaption>
      </figure>
    )
  }

  return imageElement
}

/**
 * Inline code that is exactly one path with a directory (`src/a.ts:12`) opens the
 * file. Bare names like `cli.py` stay plain: their directory is unknown.
 */
export function inlineCodeFileRef(source: string): { path: string; line?: number } | null {
  const text = source.trim()
  if (!text.includes('/')) return null
  const matches = detectFilePaths(text)
  const match = matches[0]
  if (matches.length !== 1 || !match || match.start !== 0 || match.end !== text.length) return null
  return match.line ? { path: match.path, line: match.line } : { path: match.path }
}

const INLINE_CODE_LATEX_HINT_RE =
  /[_^{}\\]|^[A-Za-z][A-Za-z0-9]*(?:\s*[=+\-*/<>±×÷]\s*[A-Za-z0-9().]+)+$/

/**
 * LLMs frequently wrap inline LaTeX formulas in backticks (e.g. `` `$R_{DS(on)}$` ``).
 * Extract the expression only when the entire inline code span is a single-line
 * `$...$` / `$$...$$` formula with clear math syntax, leaving shell variables
 * (`$HOME`) and plain placeholders (`$raw$`) as regular inline code.
 */
export function extractInlineCodeLatex(source: string): string | null {
  const trimmed = source.trim()
  if (trimmed.includes('\n')) return null
  let expr: string | null = null
  if (trimmed.length > 4 && trimmed.startsWith('$$') && trimmed.endsWith('$$')) {
    expr = trimmed.slice(2, -2).trim()
  } else if (trimmed.length > 2 && trimmed.startsWith('$') && trimmed.endsWith('$')) {
    const inner = trimmed.slice(1, -1)
    if (!inner || /^\s|\s$/.test(inner) || inner.includes('$')) return null
    expr = inner
  }
  if (!expr || !INLINE_CODE_LATEX_HINT_RE.test(expr)) return null
  return expr
}

function MarkdownCode({ className, children }: { className?: string; children?: ReactNode }) {
  const { onFileOpen } = useContext(MarkdownRenderContext)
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
  const inlineLatex = extractInlineCodeLatex(source)
  if (inlineLatex !== null) {
    const html = katex.renderToString(inlineLatex, {
      displayMode: false,
      throwOnError: false,
      strict: 'ignore',
    })
    return <span className="markdown-inline-math" dangerouslySetInnerHTML={{ __html: html }} />
  }
  const fileRef = onFileOpen ? inlineCodeFileRef(source) : null
  if (!fileRef || !onFileOpen) return <code>{children}</code>
  const open = (event: MouseEvent | KeyboardEvent) => {
    event.preventDefault()
    event.stopPropagation()
    onFileOpen(fileRef.path, fileRef.line)
  }
  return (
    <code
      role="link"
      tabIndex={0}
      className="cursor-pointer text-accent transition-colors hover:bg-hover"
      onClick={open}
      onKeyDown={(event) => {
        if (event.key === 'Enter') open(event)
      }}
    >
      <File02Icon aria-hidden="true" className="mr-1 inline-block h-[1.05em] w-[1.05em] align-[-0.2em]" />
      {children}
    </code>
  )
}

export function splitCarouselSlides(source: string): string[] {
  return source
    .split(/<!--\s*slide\s*-->/i)
    .map((slide) => slide.trim())
    .filter(Boolean)
}

export function extractFencedCodeSource(children: ReactNode, language: string): string | null {
  const items = Children.toArray(children)
  if (items.length !== 1) return null
  const child = items[0]
  if (!isValidElement<{ className?: string; children?: ReactNode }>(child)) return null
  const classes = (child.props.className ?? '').split(/\s+/)
  if (!classes.includes(`language-${language}`)) return null
  return String(child.props.children ?? '')
}

function extractCarouselSource(children: ReactNode): string | null {
  return extractFencedCodeSource(children, 'carousel')
}

function extractMermaidSource(children: ReactNode): string | null {
  return extractFencedCodeSource(children, 'mermaid')
}

function MarkdownCarousel({
  source,
  variant,
  resolveImageUrl,
  onImageOpen,
  onFileOpen,
  rehypePlugins,
}: {
  source: string
  variant: MarkdownContentVariant
  resolveImageUrl?: (source: string) => string | null
  onImageOpen?: (source: string, alt: string) => void
  onFileOpen?: (path: string, line?: number) => void
  rehypePlugins?: ReactMarkdownOptions['rehypePlugins']
}) {
  const slides = splitCarouselSlides(source)
  const [index, setIndex] = useState(0)

  useEffect(() => {
    setIndex(0)
  }, [source])

  if (slides.length === 0) return null
  const safeIndex = Math.min(index, slides.length - 1)
  const currentSlide = slides[safeIndex] ?? ''
  const hasMultiple = slides.length > 1

  return (
    <div
      className="my-4 rounded-lg border border-border bg-elevated/60 p-3"
      data-testid="markdown-carousel"
    >
      <div className="min-w-0">
        <MarkdownContent
          content={currentSlide}
          variant={variant}
          resolveImageUrl={resolveImageUrl}
          onImageOpen={onImageOpen}
          onFileOpen={onFileOpen}
          rehypePlugins={rehypePlugins}
          _inCarousel
        />
      </div>
      {hasMultiple && (
        <div className="not-prose mt-2.5 flex items-center justify-between gap-3 border-t border-border/70 pt-2">
          <button
            type="button"
            className="btn h-7 px-2.5 text-xs"
            onClick={() => setIndex((prev) => (prev - 1 + slides.length) % slides.length)}
            aria-label="Previous slide"
          >
            ←
          </button>
          <div className="flex items-center gap-1.5">
            {slides.map((_, slideIndex) => (
              <button
                key={slideIndex}
                type="button"
                aria-label={`Slide ${slideIndex + 1}`}
                aria-current={slideIndex === safeIndex ? 'true' : undefined}
                onClick={() => setIndex(slideIndex)}
                className={`h-2 w-2 rounded-full transition-colors ${
                  slideIndex === safeIndex
                    ? 'bg-accent'
                    : 'bg-border hover:bg-muted'
                }`}
              />
            ))}
            <span className="ml-1.5 font-mono text-[11px] text-muted">
              {safeIndex + 1} / {slides.length}
            </span>
          </div>
          <button
            type="button"
            className="btn h-7 px-2.5 text-xs"
            onClick={() => setIndex((prev) => (prev + 1) % slides.length)}
            aria-label="Next slide"
          >
            →
          </button>
        </div>
      )}
    </div>
  )
}

type AlertKind = 'NOTE' | 'TIP' | 'IMPORTANT' | 'WARNING' | 'CAUTION'

const ALERT_STYLES: Record<AlertKind, { border: string; title: string; label: string }> = {
  NOTE: { border: 'border-l-accent', title: 'text-accent', label: 'Note' },
  TIP: { border: 'border-l-approval', title: 'text-approval', label: 'Tip' },
  IMPORTANT: { border: 'border-l-accent', title: 'text-accent', label: 'Important' },
  WARNING: { border: 'border-l-warning', title: 'text-warning', label: 'Warning' },
  CAUTION: { border: 'border-l-danger', title: 'text-danger', label: 'Caution' },
}

const ALERT_MARKER_RE = /^\s*\[!(NOTE|TIP|IMPORTANT|WARNING|CAUTION)\]\s*(?:\r?\n)?/i

function parseAlertBlockquote(children: ReactNode): { kind: AlertKind; body: ReactNode } | null {
  const items = Children.toArray(children)
  const firstParagraphIdx = items.findIndex(
    (item) => isValidElement(item) && item.type === 'p'
  )
  if (firstParagraphIdx === -1) return null
  const paragraph = items[firstParagraphIdx] as React.ReactElement<{ children?: ReactNode }>
  const pChildren = Children.toArray(paragraph.props.children)
  if (pChildren.length === 0 || typeof pChildren[0] !== 'string') return null

  const match = pChildren[0].match(ALERT_MARKER_RE)
  if (!match?.[1]) return null

  const kind = match[1].toUpperCase() as AlertKind
  const remainingFirstText = pChildren[0].slice(match[0].length)
  const nextParagraphChildren = remainingFirstText
    ? [remainingFirstText, ...pChildren.slice(1)]
    : pChildren.slice(1).filter((child, idx) => !(idx === 0 && isValidElement(child) && child.type === 'br'))

  const nextItems = [...items]
  if (nextParagraphChildren.length > 0) {
    nextItems[firstParagraphIdx] = cloneElement(paragraph, undefined, ...nextParagraphChildren)
  } else {
    nextItems.splice(firstParagraphIdx, 1)
  }
  return { kind, body: nextItems }
}

function MarkdownBlockquote({ children }: { children?: ReactNode }) {
  const alert = parseAlertBlockquote(children)
  if (alert) {
    const style = ALERT_STYLES[alert.kind]
    return (
      <div
        className={`my-3 rounded-r border border-border border-l-4 ${style.border} bg-surface/60 px-3.5 py-2.5 text-sm`}
        data-alert={alert.kind.toLowerCase()}
      >
        <div className={`mb-1 text-xs font-semibold uppercase tracking-wide ${style.title}`}>
          {style.label}
        </div>
        <div className="min-w-0 [&>*:first-child]:mt-0 [&>*:last-child]:mb-0">{alert.body}</div>
      </div>
    )
  }
  return <blockquote>{children}</blockquote>
}

// Plain elements: github-markdown-css styles documents under `.markdown-body`;
// chat snippets use the `prose-chat` typography theme (tailwind.config.js).
const baseComponents: Components = {
  code: ({ className, children }) => <MarkdownCode className={className}>{children}</MarkdownCode>,
  blockquote: ({ children }) => <MarkdownBlockquote>{children}</MarkdownBlockquote>,
}

interface MarkdownRenderContextValue {
  variant: MarkdownContentVariant
  isDocument: boolean
  inCarousel: boolean
  resolveImageUrl?: (source: string) => string | null
  onImageOpen?: (source: string, alt: string) => void
  onFileOpen?: (path: string, line?: number) => void
  rehypePlugins?: ReactMarkdownOptions['rehypePlugins']
}

const MarkdownRenderContext = createContext<MarkdownRenderContextValue>({
  variant: 'compact',
  isDocument: false,
  inCarousel: false,
})

function MarkdownContextAnchor({ children, href }: { children?: ReactNode; href?: string }) {
  const { isDocument, onFileOpen } = useContext(MarkdownRenderContext)
  return (
    <MarkdownLink href={href} onFileOpen={onFileOpen} plain={isDocument}>
      {children}
    </MarkdownLink>
  )
}

function MarkdownContextImage({ alt, src }: { alt?: string; src?: string }) {
  const { resolveImageUrl, onImageOpen, inCarousel } = useContext(MarkdownRenderContext)
  return (
    <MarkdownImage
      alt={alt}
      src={resolveFinalImageSrc(src, resolveImageUrl)}
      onOpen={onImageOpen}
      showCaption={inCarousel}
    />
  )
}

function MarkdownContextPre({ children }: { children?: ReactNode }) {
  const { variant, isDocument, inCarousel, resolveImageUrl, onImageOpen, onFileOpen, rehypePlugins } =
    useContext(MarkdownRenderContext)
  const mermaidSource = extractMermaidSource(children)
  if (mermaidSource !== null) {
    return <MarkdownMermaid source={mermaidSource} />
  }
  const carouselSource = !inCarousel ? extractCarouselSource(children) : null
  if (carouselSource !== null) {
    return (
      <MarkdownCarousel
        source={carouselSource}
        variant={variant}
        resolveImageUrl={resolveImageUrl}
        onImageOpen={onImageOpen}
        onFileOpen={onFileOpen}
        rehypePlugins={rehypePlugins}
      />
    )
  }
  if (isDocument) return <pre>{children}</pre>
  return (
    <pre className="not-prose my-4 overflow-x-auto rounded-xl bg-elevated px-5 py-4 text-[13px] leading-relaxed text-primary">
      {children}
    </pre>
  )
}

const compactRemarkPlugins: NonNullable<ReactMarkdownOptions['remarkPlugins']> = [
  remarkGfm,
  // CommonMark alone leaves **标题：**正文 unparsed: no space follows the closing marker.
  remarkCjkFriendly,
  remarkMath,
  remarkBreaks,
]
const documentRemarkPlugins: NonNullable<ReactMarkdownOptions['remarkPlugins']> = [
  remarkGfm,
  remarkCjkFriendly,
  remarkMath,
]
const katexRehypePlugin: NonNullable<ReactMarkdownOptions['rehypePlugins']>[number] = [
  rehypeKatex,
  { throwOnError: false, strict: 'ignore' },
]
const defaultRehypePlugins: NonNullable<ReactMarkdownOptions['rehypePlugins']> = [katexRehypePlugin]

/**
 * Converts LaTeX `\[...\]` and `\(...\)` math delimiters to `$$...$$` and `$...$`
 * outside fenced and inline code blocks so remark-math renders both styles.
 */
export function normalizeLatexDelimiters(markdown: string): string {
  if (!markdown.includes('\\(') && !markdown.includes('\\[')) return markdown
  const parts = markdown.split(/(```[\s\S]*?```|~~~[\s\S]*?~~~|`[^`\n]+`)/g)
  for (let i = 0; i < parts.length; i += 2) {
    const segment = parts[i]
    if (!segment) continue
    parts[i] = segment
      .replace(/\\\[([\s\S]+?)\\\]/g, (_match, expr: string) => `\n$$\n${expr.trim()}\n$$\n`)
      .replace(/\\\((.+?)\\\)/g, (_match, expr: string) => `$${expr.trim()}$`)
  }
  return parts.join('')
}

const markdownComponents: Components = {
  ...baseComponents,
  a: MarkdownContextAnchor,
  img: MarkdownContextImage,
  pre: MarkdownContextPre,
}

interface InternalMarkdownContentProps extends MarkdownContentProps {
  /** Internal flag used when rendering inside a carousel slide. */
  _inCarousel?: boolean
}

function MarkdownContent({
  content,
  variant = 'compact',
  className = '',
  resolveImageUrl,
  onImageOpen,
  onFileOpen,
  rehypePlugins,
  _inCarousel = false,
}: InternalMarkdownContentProps) {
  const isDocument = variant === 'document'
  if (isDocument) installMarkdownTheme()

  const contextValue = useMemo<MarkdownRenderContextValue>(
    () => ({
      variant,
      isDocument,
      inCarousel: _inCarousel,
      resolveImageUrl,
      onImageOpen,
      onFileOpen,
      rehypePlugins,
    }),
    [variant, isDocument, _inCarousel, resolveImageUrl, onImageOpen, onFileOpen, rehypePlugins]
  )

  const remarkPlugins = isDocument ? documentRemarkPlugins : compactRemarkPlugins
  const effectiveRehypePlugins = useMemo<NonNullable<ReactMarkdownOptions['rehypePlugins']>>(
    () => (rehypePlugins ? [...rehypePlugins, katexRehypePlugin] : defaultRehypePlugins),
    [rehypePlugins]
  )
  const normalizedContent = useMemo(() => normalizeLatexDelimiters(content), [content])

  // A document renders like a README on GitHub: single newlines do not break lines.
  const wrapper = isDocument
    ? `markdown-content markdown-body min-w-0 ${className}`
    : `markdown-content prose prose-chat min-w-0 break-words [overflow-wrap:anywhere] text-[16px] md:text-[15px] ${className}`

  return (
    <MarkdownRenderContext.Provider value={contextValue}>
      <div className={wrapper.trim()}>
        <ReactMarkdown
          remarkPlugins={remarkPlugins}
          rehypePlugins={effectiveRehypePlugins}
          urlTransform={markdownUrlTransform}
          components={markdownComponents}
        >
          {normalizedContent}
        </ReactMarkdown>
      </div>
    </MarkdownRenderContext.Provider>
  )
}

export default memo(MarkdownContent)
