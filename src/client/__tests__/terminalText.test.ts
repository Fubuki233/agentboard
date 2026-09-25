import { describe, expect, test } from 'bun:test'
import { readTerminalText, normalizeCapturedText, type TerminalBufferSource } from '../utils/terminalText'

interface FakeLine {
  isWrapped: boolean
  translateToString(trimRight?: boolean): string
}

function createFakeLine(text: string, trimmed: string, isWrapped: boolean): FakeLine {
  return {
    isWrapped,
    translateToString(trimRight?: boolean) {
      return trimRight ? trimmed : text
    },
  }
}

function createFakeTerminal(lines: FakeLine[]): TerminalBufferSource {
  return {
    buffer: {
      active: {
        length: lines.length,
        getLine(y: number) {
          return lines[y]
        },
      },
    },
  }
}

describe('readTerminalText', () => {
  test('reads a single line of text', () => {
    const terminal = createFakeTerminal([createFakeLine('hello', 'hello', false)])
    expect(readTerminalText(terminal)).toBe('hello')
  })

  test('reads multiple lines of text', () => {
    const lines = [
      createFakeLine('line 1', 'line 1', false),
      createFakeLine('line 2', 'line 2', false),
      createFakeLine('line 3', 'line 3', false),
    ]
    const terminal = createFakeTerminal(lines)
    expect(readTerminalText(terminal)).toBe('line 1\nline 2\nline 3')
  })

  test('joins wrapped lines without newline', () => {
    // Row 0: "hello " (ends with space, full width)
    // Row 1 (wrapped): "world" (continuation)
    // Result: "hello world" (space preserved at join point)
    const lines = [
      createFakeLine('hello ', 'hello', false),
      createFakeLine('world', 'world', true),
    ]
    const terminal = createFakeTerminal(lines)
    expect(readTerminalText(terminal)).toBe('hello world')
  })

  test('preserves spaces at wrap points', () => {
    // The trailing spaces are important so that words don't merge
    const lines = [
      createFakeLine('foo bar ', 'foo bar', false),
      createFakeLine('baz', 'baz', true),
    ]
    const terminal = createFakeTerminal(lines)
    expect(readTerminalText(terminal)).toBe('foo bar baz')
  })

  test('trims trailing spaces on each logical line', () => {
    const lines = [
      createFakeLine('hello   ', 'hello', false),
      createFakeLine('world   ', 'world', true),
    ]
    const terminal = createFakeTerminal(lines)
    // After joining: "hello   world   "
    // After trimEnd on the logical line: "hello   world"
    expect(readTerminalText(terminal)).toBe('hello   world')
  })

  test('removes trailing blank lines', () => {
    const lines = [
      createFakeLine('content', 'content', false),
      createFakeLine('   ', '', false),
      createFakeLine('', '', false),
    ]
    const terminal = createFakeTerminal(lines)
    expect(readTerminalText(terminal)).toBe('content')
  })

  test('skips undefined lines', () => {
    const terminal: TerminalBufferSource = {
      buffer: {
        active: {
          length: 3,
          getLine(y: number) {
            if (y === 1) return undefined
            return createFakeLine(`line ${y}`, `line ${y}`, false)
          },
        },
      },
    }
    expect(readTerminalText(terminal)).toBe('line 0\nline 2')
  })

  test('handles empty terminal (no lines)', () => {
    const terminal = createFakeTerminal([])
    expect(readTerminalText(terminal)).toBe('')
  })

  test('handles terminal with only undefined lines', () => {
    const terminal: TerminalBufferSource = {
      buffer: {
        active: {
          length: 2,
          getLine() {
            return undefined
          },
        },
      },
    }
    expect(readTerminalText(terminal)).toBe('')
  })

  test('complex multi-wrap scenario', () => {
    // Row 0: "abc def " (not wrapped)
    // Row 1: "ghi " (wrapped, continues row 0)
    // Row 2: "jkl " (not wrapped, new line)
    // Row 3: "mno" (wrapped, continues row 2)
    const lines = [
      createFakeLine('abc def ', 'abc def', false),
      createFakeLine('ghi ', 'ghi', true),
      createFakeLine('jkl ', 'jkl', false),
      createFakeLine('mno', 'mno', true),
    ]
    const terminal = createFakeTerminal(lines)
    // Lines joined: ["abc def ghi ", "jkl mno"]
    // After trimEnd: ["abc def ghi", "jkl mno"]
    expect(readTerminalText(terminal)).toBe('abc def ghi\njkl mno')
  })

  test('handles wrapped lines with no trailing space', () => {
    const lines = [
      createFakeLine('hello', 'hello', false),
      createFakeLine('world', 'world', true),
    ]
    const terminal = createFakeTerminal(lines)
    // After join: "helloworld"
    expect(readTerminalText(terminal)).toBe('helloworld')
  })

  test('maintains internal spaces within logical lines', () => {
    const lines = [
      createFakeLine('a   b   ', 'a   b', false),
      createFakeLine('c   d   ', 'c   d', true),
    ]
    const terminal = createFakeTerminal(lines)
    // Joined: "a   b   c   d   "
    // Trimmed: "a   b   c   d"
    expect(readTerminalText(terminal)).toBe('a   b   c   d')
  })
})

describe('normalizeCapturedText', () => {
  test('converts CRLF to LF', () => {
    const text = 'line 1\r\nline 2\r\nline 3'
    expect(normalizeCapturedText(text)).toBe('line 1\nline 2\nline 3')
  })

  test('trims trailing spaces on each line', () => {
    const text = 'hello   \nworld   \ntest   '
    expect(normalizeCapturedText(text)).toBe('hello\nworld\ntest')
  })

  test('removes trailing blank lines', () => {
    const text = 'content\n\n\n'
    expect(normalizeCapturedText(text)).toBe('content')
  })

  test('handles lines with only spaces (kept as blank lines in middle, trimmed at end)', () => {
    const text = 'line 1\n   \nline 3'
    // Blank lines in the middle are kept (trimmed to empty string), trailing ones removed
    expect(normalizeCapturedText(text)).toBe('line 1\n\nline 3')
  })

  test('combines CRLF conversion and trailing cleanup', () => {
    const text = 'first\r\nsecond   \r\n\r\n'
    expect(normalizeCapturedText(text)).toBe('first\nsecond')
  })

  test('handles single line with trailing spaces', () => {
    const text = 'single line   '
    expect(normalizeCapturedText(text)).toBe('single line')
  })

  test('preserves internal spaces and newlines', () => {
    const text = 'a   b\r\nc   d\r\n'
    expect(normalizeCapturedText(text)).toBe('a   b\nc   d')
  })

  test('handles empty string', () => {
    expect(normalizeCapturedText('')).toBe('')
  })

  test('handles string with only CRLF', () => {
    expect(normalizeCapturedText('\r\n\r\n')).toBe('')
  })

  test('handles mixed line endings (only CRLF are converted)', () => {
    // Only \r\n is converted, lone \n stays
    const text = 'line1\r\nline2\nline3\r\n'
    expect(normalizeCapturedText(text)).toBe('line1\nline2\nline3')
  })

  test('complex real-world capture output', () => {
    // Simulates actual tmux capture-pane output with trailing spaces, CRLF, and blank lines
    const text = 'command prompt:~$ hello world   \r\n$ testing   \r\n   \r\n'
    expect(normalizeCapturedText(text)).toBe('command prompt:~$ hello world\n$ testing')
  })
})
