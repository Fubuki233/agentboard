/**
 * MarkdownMermaid.tsx - Renders fenced `mermaid` code blocks as theme-aware SVGs.
 * Lazy-loads mermaid on first use, serializes renders so concurrent diagrams
 * never race on mermaid's global configuration state, and caches rendered SVGs
 * so parent re-renders or remounts never collapse layout or cause UI jitter.
 */
import { memo, useEffect, useId, useRef, useState } from 'react'
import { useThemeStore } from '../stores/themeStore'

type MermaidModule = typeof import('mermaid')

const MAX_SVG_CACHE = 128
const STREAM_RENDER_DEBOUNCE_MS = 180

let mermaidQueue: Promise<void> = Promise.resolve()
let renderCounter = 0

const svgCache = new Map<string, string>()
const inFlightRenders = new Map<string, Promise<string>>()

function getCachedSvg(key: string): string | null {
  if (!key) return null
  const cached = svgCache.get(key)
  if (cached === undefined) return null
  svgCache.delete(key)
  svgCache.set(key, cached)
  return cached
}

function setCachedSvg(key: string, svg: string): void {
  if (!key) return
  if (svgCache.has(key)) {
    svgCache.delete(key)
  } else if (svgCache.size >= MAX_SVG_CACHE) {
    const oldestKey = svgCache.keys().next().value
    if (oldestKey !== undefined) svgCache.delete(oldestKey)
  }
  svgCache.set(key, svg)
}

function enqueueMermaidRender(
  cacheKey: string,
  source: string,
  theme: 'dark' | 'light',
  elementId: string
): Promise<string> {
  const cached = getCachedSvg(cacheKey)
  if (cached !== null) return Promise.resolve(cached)

  const existing = inFlightRenders.get(cacheKey)
  if (existing) return existing

  const result = new Promise<string>((resolve, reject) => {
    mermaidQueue = mermaidQueue
      .catch(() => undefined)
      .then(async () => {
        const mod: MermaidModule = await import('mermaid')
        const mermaid = mod.default
        mermaid.initialize({
          startOnLoad: false,
          securityLevel: 'strict',
          theme: theme === 'dark' ? 'dark' : 'default',
          flowchart: {
            useMaxWidth: true,
          },
          sequence: {
            useMaxWidth: true,
          },
        })
        const { svg } = await mermaid.render(elementId, source)
        setCachedSvg(cacheKey, svg)
        resolve(svg)
      })
      .catch(reject)
  }).finally(() => {
    inFlightRenders.delete(cacheKey)
  })

  inFlightRenders.set(cacheKey, result)
  return result
}

export interface MarkdownMermaidProps {
  source: string
}

function MarkdownMermaid({ source }: MarkdownMermaidProps) {
  const theme = useThemeStore((state) => state.theme)
  const rawId = useId()
  const trimmed = source.trim()
  const cacheKey = trimmed ? `${theme}\0${trimmed}` : ''

  const [svg, setSvg] = useState<string | null>(() => getCachedSvg(cacheKey))
  const [error, setError] = useState<string | null>(null)
  const [showSource, setShowSource] = useState(false)
  const [zoom, setZoom] = useState(1)
  const [copied, setCopied] = useState(false)

  const mountedOnceRef = useRef(false)

  useEffect(() => {
    if (!trimmed) {
      setSvg(null)
      setError(null)
      mountedOnceRef.current = true
      return
    }

    const cached = getCachedSvg(cacheKey)
    if (cached !== null) {
      setSvg(cached)
      setError(null)
      mountedOnceRef.current = true
      return
    }

    let active = true
    const runRender = () => {
      const safePrefix = rawId.replace(/[^a-zA-Z0-9_-]/g, '')
      renderCounter += 1
      const renderId = `ab-mermaid-${safePrefix}-${renderCounter}`

      void enqueueMermaidRender(cacheKey, trimmed, theme, renderId)
        .then((renderedSvg) => {
          if (!active) return
          setSvg(renderedSvg)
          setError(null)
        })
        .catch((err: unknown) => {
          if (!active) return
          const message = err instanceof Error ? err.message : String(err)
          setSvg(null)
          setError(message)
        })
    }

    // Initial mount renders immediately; subsequent source changes (e.g. while
    // a Mermaid block is streaming token-by-token) debounce to prevent flicker.
    const shouldDebounce = mountedOnceRef.current
    mountedOnceRef.current = true

    if (!shouldDebounce) {
      runRender()
      return () => {
        active = false
      }
    }

    const timer = window.setTimeout(runRender, STREAM_RENDER_DEBOUNCE_MS)
    return () => {
      active = false
      window.clearTimeout(timer)
    }
  }, [trimmed, theme, cacheKey, rawId])

  const handleCopy = () => {
    void navigator.clipboard?.writeText(trimmed).then(() => {
      setCopied(true)
      window.setTimeout(() => setCopied(false), 1500)
    })
  }

  return (
    <div
      className="not-prose my-3 overflow-hidden rounded-lg border border-border bg-surface/50"
      data-testid="markdown-mermaid"
    >
      <div className="flex items-center justify-between gap-2 border-b border-border/70 bg-elevated/50 px-3 py-1.5 text-xs text-secondary">
        <span className="font-mono text-[11px] uppercase tracking-wider text-muted">Mermaid</span>
        <div className="flex items-center gap-1">
          {svg && !showSource && (
            <>
              <button
                type="button"
                onClick={() => setZoom((z) => Math.max(0.5, Number((z - 0.15).toFixed(2))))}
                aria-label="Zoom out diagram"
                className="rounded px-1.5 py-0.5 text-[11px] text-secondary hover:bg-hover hover:text-primary"
              >
                -
              </button>
              <button
                type="button"
                onClick={() => setZoom(1)}
                aria-label="Reset diagram zoom"
                className="rounded px-1.5 py-0.5 font-mono text-[11px] tabular-nums text-muted hover:bg-hover hover:text-primary"
              >
                {Math.round(zoom * 100)}%
              </button>
              <button
                type="button"
                onClick={() => setZoom((z) => Math.min(2.5, Number((z + 0.15).toFixed(2))))}
                aria-label="Zoom in diagram"
                className="rounded px-1.5 py-0.5 text-[11px] text-secondary hover:bg-hover hover:text-primary"
              >
                +
              </button>
            </>
          )}
          <button
            type="button"
            onClick={() => setShowSource((v) => !v)}
            className="rounded px-2 py-0.5 text-[11px] text-secondary hover:bg-hover hover:text-primary"
          >
            {showSource ? '图表' : '源码'}
          </button>
          <button
            type="button"
            onClick={handleCopy}
            className="rounded px-2 py-0.5 text-[11px] text-secondary hover:bg-hover hover:text-primary"
          >
            {copied ? '已复制' : '复制'}
          </button>
        </div>
      </div>

      {showSource || error ? (
        <div className="p-3">
          {error && !showSource && (
            <div className="mb-2 rounded border border-waiting/40 bg-waiting/10 px-2.5 py-1.5 text-xs text-waiting">
              流程图解析失败，已回退源码展示
            </div>
          )}
          <pre className="m-0 overflow-x-auto rounded border border-border bg-base p-3 font-mono text-xs leading-relaxed text-secondary">
            <code>{trimmed}</code>
          </pre>
        </div>
      ) : svg ? (
        <div
          className="overflow-x-auto overscroll-x-contain p-3 md:p-4"
          data-testid="markdown-mermaid-svg"
        >
          <div
            className={
              zoom === 1
                ? 'mx-auto w-full [&_svg]:mx-auto [&_svg]:block [&_svg]:h-auto [&_svg]:max-w-full'
                : zoom > 1
                  ? 'mx-auto [&_svg]:mx-auto [&_svg]:block [&_svg]:h-auto [&_svg]:w-full [&_svg]:!max-w-none'
                  : 'mx-auto [&_svg]:mx-auto [&_svg]:block [&_svg]:h-auto [&_svg]:w-full'
            }
            style={zoom === 1 ? undefined : { width: `${Math.round(zoom * 100)}%` }}
            dangerouslySetInnerHTML={{ __html: svg }}
          />
        </div>
      ) : (
        <div className="flex items-center justify-center px-4 py-8 text-xs text-muted">
          正在渲染流程图...
        </div>
      )}
    </div>
  )
}

export default memo(MarkdownMermaid)
