import { describe, expect, test } from 'bun:test'
import { parseScrollback, scrollbackCommands } from '../terminal/scrollback'

describe('tmux scrollback', () => {
  test('rejects invalid positions without building a tmux command', () => {
    for (const value of [-1, 1.5, NaN, Infinity, '10', null, undefined]) {
      expect(scrollbackCommands('agentboard:1', value)).toBeNull()
    }
  })

  test('returns to live output at zero and caps excessive history requests', () => {
    expect(scrollbackCommands('pane', 0)).toEqual(['send-keys', '-t', 'pane', '-X', 'cancel'])
    const commands = scrollbackCommands('pane', 2_000_000)!
    expect(commands).toContain('1000000')
    expect(commands.indexOf('history-bottom')).toBeLessThan(commands.indexOf('scroll-up'))
  })

  test('parses live and scrolled positions, including missing live scroll_position', () => {
    expect(parseScrollback('0,0,0,200,,24'.split(','))).toEqual({ historySize: 200, scrollPosition: 0, paneHeight: 24 })
    expect(parseScrollback('1,0,0,200,40,24'.split(','))).toEqual({ historySize: 200, scrollPosition: 40, paneHeight: 24 })
    expect(parseScrollback('1,0,0,200,240,24'.split(','))?.scrollPosition).toBe(200)
  })

  test('ignores old or malformed status responses', () => {
    for (const response of ['0,0,0', '0,0,0,no,,24', '0,0,0,10,,0', '1,0,0,10,-1,24']) {
      expect(parseScrollback(response.split(','))).toBeUndefined()
    }
  })
})
