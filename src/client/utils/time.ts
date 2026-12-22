export function formatRelativeTime(iso: string): string {
  const timestamp = Date.parse(iso)
  if (Number.isNaN(timestamp)) return ''

  const delta = Date.now() - timestamp
  const minutes = Math.floor(delta / 60000)
  if (minutes < 1) return 'now'
  if (minutes < 60) return `${minutes}m`

  const hours = Math.floor(minutes / 60)
  if (hours < 24) return `${hours}h`

  const days = Math.floor(hours / 24)
  return `${days}d`
}

/** Chinese age for running text, e.g. "5 分钟前". */
export function formatAgeLabel(iso: string): string {
  const timestamp = Date.parse(iso)
  if (Number.isNaN(timestamp)) return ''
  const minutes = Math.floor((Date.now() - timestamp) / 60000)
  if (minutes < 1) return '刚刚'
  if (minutes < 60) return `${minutes} 分钟前`
  const hours = Math.floor(minutes / 60)
  if (hours < 24) return `${hours} 小时前`
  return `${Math.floor(hours / 24)} 天前`
}

export function formatElapsedDuration(ms: number): string {
  if (!Number.isFinite(ms)) return ''
  const totalSeconds = Math.max(0, Math.floor(ms / 1000))
  if (totalSeconds < 60) return `${totalSeconds}s`
  const totalMinutes = Math.floor(totalSeconds / 60)
  const seconds = totalSeconds % 60
  if (totalMinutes < 60) {
    return `${totalMinutes}m ${String(seconds).padStart(2, '0')}s`
  }
  const hours = Math.floor(totalMinutes / 60)
  const minutes = totalMinutes % 60
  return `${hours}h ${String(minutes).padStart(2, '0')}m`
}

export function getTaskElapsedMs(
  task: {
    status: string
    startedAt?: string
    updatedAt?: string
    usage?: { durationMs?: number }
  },
  nowMs = Date.now()
): number | null {
  const isActive = task.status === 'running' || task.status === 'paused'
  const startedMs = task.startedAt ? Date.parse(task.startedAt) : Number.NaN
  if (isActive) {
    if (!Number.isNaN(startedMs)) return Math.max(0, nowMs - startedMs)
    if (typeof task.usage?.durationMs === 'number' && task.usage.durationMs > 0) {
      return task.usage.durationMs
    }
    return null
  }
  if (typeof task.usage?.durationMs === 'number' && task.usage.durationMs > 0) {
    return task.usage.durationMs
  }
  const updatedMs = task.updatedAt ? Date.parse(task.updatedAt) : Number.NaN
  if (!Number.isNaN(startedMs) && !Number.isNaN(updatedMs)) {
    return Math.max(0, updatedMs - startedMs)
  }
  return null
}

function pad2(n: number): string {
  return String(n).padStart(2, '0')
}

export function formatMessageTime(iso: string | undefined, now = new Date()): string {
  if (!iso) return ''
  const date = new Date(iso)
  if (Number.isNaN(date.getTime())) return ''

  const hm = `${pad2(date.getHours())}:${pad2(date.getMinutes())}`
  const sameYear = date.getFullYear() === now.getFullYear()
  const sameDay =
    sameYear &&
    date.getMonth() === now.getMonth() &&
    date.getDate() === now.getDate()
  if (sameDay) return hm
  const md = `${pad2(date.getMonth() + 1)}-${pad2(date.getDate())}`
  if (sameYear) return `${md} ${hm}`
  return `${date.getFullYear()}-${md} ${hm}`
}

export function formatFullTimestamp(iso: string | undefined): string {
  if (!iso) return ''
  const date = new Date(iso)
  if (Number.isNaN(date.getTime())) return ''
  return `${date.getFullYear()}-${pad2(date.getMonth() + 1)}-${pad2(date.getDate())} ${pad2(date.getHours())}:${pad2(date.getMinutes())}:${pad2(date.getSeconds())}`
}
