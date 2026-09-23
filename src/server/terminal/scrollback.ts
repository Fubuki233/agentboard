/** Absolute tmux history navigation, measured in lines above the live screen. */
export function scrollbackCommands(target: string, position: unknown): string[] | null {
  if (typeof position !== 'number' || !Number.isSafeInteger(position) || position < 0) return null
  if (position === 0) return ['send-keys', '-t', target, '-X', 'cancel']
  return [
    'copy-mode', '-e', '-t', target, ';',
    'send-keys', '-t', target, '-X', 'history-bottom', ';',
    'send-keys', '-t', target, '-N', String(Math.min(position, 1_000_000)), '-X', 'scroll-up',
  ]
}

export function parseScrollback(fields: string[]): { historySize: number; scrollPosition: number; paneHeight: number } | undefined {
  if (fields.length < 6) return undefined
  const historySize = Number(fields[3])
  const scrollPosition = Number(fields[4] || 0)
  const paneHeight = Number(fields[5])
  if (![historySize, scrollPosition, paneHeight].every(Number.isSafeInteger) || historySize < 0 || scrollPosition < 0 || paneHeight < 1) return undefined
  return { historySize, scrollPosition: Math.min(historySize, scrollPosition), paneHeight }
}
