import { stripAnsi, TMUX_DECORATIVE_LINE_PATTERN } from './tmuxText'

/** Remove the active Claude/Codex/Agy composer, including wrapped draft lines.
 * Terminal input is echoed into captures but is not new agent output.
 */
export function paneOutput(content: string): string {
  const lines = stripAnsi(content).split('\n')
  for (let index = lines.length - 1; index >= 0; index -= 1) {
    const line = lines[index]!
    const isAgyPrompt =
      index >= lines.length - 14 &&
      /^\s*>(?:\s|$)/u.test(line) &&
      index > 0 &&
      TMUX_DECORATIVE_LINE_PATTERN.test(lines[index - 1] ?? '') &&
      lines.slice(index + 1, index + 5).some((nextLine) => TMUX_DECORATIVE_LINE_PATTERN.test(nextLine))
    if (isAgyPrompt) {
      return lines.slice(0, index - 1).join('\n').trimEnd()
    }
    if (!/^\s*[❯›](?:\s|$)/u.test(line)) continue
    // Claude also uses ❯ for permission menu selections.
    if (/^\s*❯\s*\d+\./u.test(line)) return lines.join('\n')
    const tail = lines.slice(index + 1)
    if (tail.some((value) => {
      const trimmed = value.trim()
      if (!trimmed || TMUX_DECORATIVE_LINE_PATTERN.test(value)) return false
      // A response after a historical prompt must remain visible to inference.
      if (/^[•●⏺✻✽✶✳✢·]/u.test(trimmed)) return true
      return !/^\s+/.test(value)
    })) return lines.join('\n')
    return lines.slice(0, index).join('\n').trimEnd()
  }
  return lines.join('\n')
}
