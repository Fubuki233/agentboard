/**
 * Plain-text snapshot of an xterm.js buffer, used by the mobile "select text"
 * sheet so touch users can copy terminal output with native text selection.
 */

interface BufferLineLike {
  isWrapped: boolean
  translateToString(trimRight?: boolean): string
}

export interface TerminalBufferSource {
  buffer: {
    active: {
      length: number
      getLine(y: number): BufferLineLike | undefined
    }
  }
}

/**
 * Read every line of the active buffer (scrollback + screen) as text.
 * Soft-wrapped rows are joined back into one logical line, trailing spaces
 * on each line and trailing blank lines are dropped.
 */
export function readTerminalText(terminal: TerminalBufferSource): string {
  const buffer = terminal.buffer.active
  const lines: string[] = []
  for (let y = 0; y < buffer.length; y++) {
    const line = buffer.getLine(y)
    if (!line) continue
    // Keep trailing spaces so a word break at the wrap point survives the join.
    const text = line.translateToString(false)
    if (line.isWrapped && lines.length > 0) {
      lines[lines.length - 1] += text
    } else {
      lines.push(text)
    }
  }
  return joinTrimmedLines(lines)
}

/**
 * Normalize `tmux capture-pane -p -J` output the same way: trim trailing
 * spaces per line and drop trailing blank lines (the empty screen below the prompt).
 */
export function normalizeCapturedText(text: string): string {
  return joinTrimmedLines(text.replace(/\r\n/g, '\n').split('\n'))
}

function joinTrimmedLines(lines: string[]): string {
  const trimmed = lines.map((line) => line.trimEnd())
  while (trimmed.length > 0 && trimmed[trimmed.length - 1] === '') {
    trimmed.pop()
  }
  return trimmed.join('\n')
}
