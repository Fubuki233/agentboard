const ESC = String.fromCharCode(27)
const BEL = String.fromCharCode(7)
const ANSI_CSI_PATTERN = new RegExp(`${ESC}\\[[0-?]*[ -/]*[@-~]`, 'g')
const ANSI_OSC_PATTERN = new RegExp(`${ESC}\\][^${BEL}]*(?:${BEL}|${ESC}\\\\)`, 'g')
const MAX_SUMMARY_LENGTH = 240

const UI_NOISE_PATTERNS = [
  /(?:esc|ctrl\+[a-z]|shift\+tab).*(?:interrupt|toggle|mode|background)/i,
  /(?:tokens?|context)\s+(?:left|remaining)/i,
  /bypass permissions/i,
  /press (?:enter|return)/i,
  /^\s*[❯›>$]\s*$/,
  /^\s*[─━═┄┈┌┐└┘├┤┬┴┼╭╮╰╯│┃┆┊]+\s*$/,
]

export function cleanTerminalText(value: string): string {
  return value
    .replace(ANSI_OSC_PATTERN, '')
    .replace(ANSI_CSI_PATTERN, '')
    .replace(/\r/g, '')
}

export function summarizeCompletionOutput(
  content: string | null | undefined,
  maxLength = MAX_SUMMARY_LENGTH
): string | undefined {
  if (!content) return undefined

  const meaningfulLines = cleanTerminalText(content)
    .split('\n')
    .map((line) => line.replace(/[\s│┃]+/g, ' ').trim())
    .filter((line) => line.length > 0)
    .filter((line) => !UI_NOISE_PATTERNS.some((pattern) => pattern.test(line)))

  if (meaningfulLines.length === 0) return undefined

  const summary = meaningfulLines
    .slice(-3)
    .join(' ')
    .replace(/\s+/g, ' ')
    .trim()

  if (summary.length <= maxLength) return summary
  return `${summary.slice(0, Math.max(1, maxLength - 1)).trimEnd()}…`
}
