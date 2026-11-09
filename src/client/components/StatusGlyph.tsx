/**
 * StatusGlyph.tsx - One icon per board column, so status never relies on color alone.
 */
import { CheckIcon, HandIcon } from '@untitledui-icons/react/line'
import type { BoardColumn } from '../lib/sessionBoard'

const COLOR: Record<BoardColumn, string> = {
  attention: 'text-approval',
  running: 'text-working',
  review: 'text-waiting',
  idle: 'text-muted',
}

export default function StatusGlyph({ column, className = '' }: { column: BoardColumn; className?: string }) {
  const base = `inline-flex h-4 w-4 shrink-0 items-center justify-center ${COLOR[column]} ${className}`
  if (column === 'attention') {
    return (
      <span className={`${base} rounded-full bg-approval`}>
        <HandIcon className="h-2.5 w-2.5 text-accent-foreground" aria-hidden="true" />
      </span>
    )
  }
  if (column === 'review') {
    return (
      <span className={`${base} rounded-full bg-waiting`}>
        <CheckIcon className="h-2.5 w-2.5 text-accent-foreground" aria-hidden="true" />
      </span>
    )
  }
  if (column === 'running') {
    return (
      <span className={base}>
        <svg viewBox="0 0 16 16" className="h-4 w-4 motion-safe:animate-spin" fill="none" aria-hidden="true">
          <circle cx="8" cy="8" r="6" stroke="currentColor" strokeOpacity=".25" strokeWidth="2" />
          <path d="M8 2a6 6 0 0 1 6 6" stroke="currentColor" strokeWidth="2" strokeLinecap="round" />
        </svg>
      </span>
    )
  }
  return (
    <span className={base}>
      <svg viewBox="0 0 16 16" className="h-4 w-4" fill="none" aria-hidden="true">
        <circle cx="8" cy="8" r="5.25" stroke="currentColor" strokeWidth="1.5" />
      </svg>
    </span>
  )
}
