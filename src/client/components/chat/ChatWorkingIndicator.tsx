/**
 * ChatWorkingIndicator.tsx - bottom-of-turn "工作中" line: spinner, shimmering
 * label and elapsed time, so long tool runs never look stalled.
 */
import { useEffect, useState } from 'react'
import Loading02Icon from '@untitledui-icons/react/line/esm/Loading02Icon'
import { Shimmer } from './Shimmer'

export function formatElapsed(ms: number): string {
  const total = Math.max(0, Math.floor(ms / 1000))
  const minutes = Math.floor(total / 60)
  const seconds = total % 60
  if (minutes === 0) return `${seconds} 秒`
  const hours = Math.floor(minutes / 60)
  if (hours === 0) return `${minutes} 分 ${seconds} 秒`
  return `${hours} 小时 ${minutes % 60} 分`
}

export default function ChatWorkingIndicator({ startedAt }: { startedAt?: number }) {
  const [now, setNow] = useState(() => Date.now())

  useEffect(() => {
    if (!startedAt) return
    setNow(Date.now())
    const timer = setInterval(() => setNow(Date.now()), 1000)
    return () => clearInterval(timer)
  }, [startedAt])

  return (
    <div className="flex items-center gap-2 py-1 text-[15px]" data-testid="chat-working">
      <Loading02Icon aria-hidden="true" className="h-4 w-4 shrink-0 animate-spin-spokes text-muted" />
      <Shimmer as="span">工作中</Shimmer>
      {startedAt ? (
        <span className="text-[13px] tabular-nums text-muted">{formatElapsed(now - startedAt)}</span>
      ) : null}
    </div>
  )
}
