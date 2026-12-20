import { describe, expect, test } from 'bun:test'
import { CompletionEventBroker } from '../completionEventBroker'
import {
  inferSessionStatus,
  isMeaningfulResizeChange,
  normalizeContent,
  RESIZE_SETTLE_MS,
  VIEW_INPUT_HOLD_MS,
  type PaneCacheState,
} from '../statusInference'
import { paneOutput } from '../terminal/paneOutput'

describe('terminal input status inference', () => {
  for (const prompt of ['❯', '›']) {
    test(`${prompt} typing, wrapping, deleting and pausing do not emit completion events`, () => {
      let prev: PaneCacheState | undefined
      const broker = new CompletionEventBroker()
      const drafts = ['', 'fix', 'fix the bug\n  and add tests', '', 'do you want to proceed?', 'do you want to proceed?']
      for (const [index, draft] of drafts.entries()) {
        const result = inferSessionStatus({
          prev,
          next: {
            content: `• Previous reply\n──────────\n${prompt} ${draft}\n──────────\n  ? for shortcuts\n`,
            width: index === 2 ? 60 : 80,
            height: 24,
          },
          now: index * 5000,
          workingGracePeriodMs: 4000,
        })
        expect(result.status).toBe('waiting')
        expect(result.lastChanged).toBe(0)
        broker.observeSession({
          id: 'test', name: 'test', tmuxWindow: 'agentboard:1',
          projectPath: '/tmp/test', status: result.status,
          lastActivity: new Date(result.lastChanged).toISOString(),
          createdAt: new Date(0).toISOString(), source: 'managed',
        }, 'alice')
        prev = result.nextCache
      }
      expect(broker.read('alice', 0).events).toEqual([])
    })
  }

  test('agent output still enters working and then waiting', () => {
    const initial = inferSessionStatus({
      next: { content: '• Old reply\n› draft', width: 80, height: 24 },
      prev: undefined, now: 0, workingGracePeriodMs: 4000,
    })
    const next = { content: '• New reply\n› draft', width: 80, height: 24 }
    const working = inferSessionStatus({ prev: initial.nextCache, next, now: 5000, workingGracePeriodMs: 4000 })
    expect(working.status).toBe('working')
    expect(inferSessionStatus({ prev: working.nextCache, next, now: 10000, workingGracePeriodMs: 4000 }).status).toBe('waiting')
  })

  test('preserves responses after historical prompts and permission menus', () => {
    for (const content of [
      '› Previous question\n\n• Response',
      '❯ Previous question\n  ⏺ Response',
      '› Previous question\nPlain response',
      '❯ 1. Yes\n  2. No\nEsc to cancel',
    ]) expect(paneOutput(content)).toBe(content)
  })

  test('ignores ANSI styled draft edits', () => {
    expect(paneOutput('Reply\n\x1b[1m›\x1b[0m draft\n  continuation')).toBe('Reply')
  })

  test('Agy active spinner and background work infer working, idle infers waiting', () => {
    const activeAgy = [
      '● Ran 4 commands',
      '⣟  0/4 steps · Running command... 10s',
      '─────────────────────────────────────────────────────',
      '>',
      '─────────────────────────────────────────────────────',
      '  ● Agent(self: Worker) ...',
      '─────────────────────────────────────────────────────',
      '  Press up to edit queued messages',
    ].join('\n')

    const first = inferSessionStatus({
      prev: undefined,
      next: { content: activeAgy, width: 80, height: 24 },
      now: 1000,
      workingGracePeriodMs: 4000,
    })
    expect(first.status).toBe('working')

    // Stays working on unchanged poll while spinner/background work remain visible
    const second = inferSessionStatus({
      prev: first.nextCache,
      next: { content: activeAgy, width: 80, height: 24 },
      now: 10_000,
      workingGracePeriodMs: 4000,
    })
    expect(second.status).toBe('working')

    // Transitions to waiting once spinner and background rows clear
    const idleAgy = [
      '● All done.',
      '─────────────────────────────────────────────────────',
      '>',
      '─────────────────────────────────────────────────────',
      '  Gemini 4 Neon',
    ].join('\n')
    const afterDone = inferSessionStatus({
      prev: second.nextCache,
      next: { content: idleAgy, width: 80, height: 24 },
      now: 12_000,
      workingGracePeriodMs: 4000,
    })
    const settled = inferSessionStatus({
      prev: afterDone.nextCache,
      next: { content: idleAgy, width: 80, height: 24 },
      now: 20_000,
      workingGracePeriodMs: 4000,
    })
    expect(settled.status).toBe('waiting')

    // Typing a draft in Agy composer does not flip back to working
    const drafting = inferSessionStatus({
      prev: settled.nextCache,
      next: { content: idleAgy.replace('\n>\n', '\n> next task\n'), width: 80, height: 24 },
      now: 25_000,
      workingGracePeriodMs: 4000,
    })
    expect(drafting.status).toBe('waiting')
  })
})

describe('resize settle', () => {
  const GRACE = 4000
  const BASE_PARAGRAPHS = [
    '⏺ Updated statusInference to compare resized panes by token overlap',
    '  and ran the unit suite against the new fixtures successfully',
    '⏺ Bash(bun test src/server)',
    '  ⎿ 42 pass, 0 fail, 118 expect calls',
    '⏺ Everything looks consistent so the change is ready for review',
  ]

  function wrap(paragraph: string, cols: number): string[] {
    const lines: string[] = []
    let current = ''
    for (const word of paragraph.trim().split(/\s+/)) {
      if (current && current.length + 1 + word.length > cols) {
        lines.push(current)
        current = `  ${word}`
      } else {
        current = current ? `${current} ${word}` : word
      }
    }
    if (current) lines.push(current)
    return lines
  }

  // Claude-ish idle screen: history, prompt box, status line.
  function screen(opts: { cols: number; topPad?: number; paragraphs?: string[] }): string {
    const { cols, topPad = 0, paragraphs = BASE_PARAGRAPHS } = opts
    const rule = '─'.repeat(cols)
    return [
      ...Array<string>(topPad).fill(''),
      ...paragraphs.flatMap((p) => wrap(p, cols)),
      '',
      rule,
      '❯ Try "how do I log an error?"',
      rule,
      '  ? for shortcuts',
    ].join('\n')
  }

  const swap = (pairs: Array<[string, string]>) =>
    BASE_PARAGRAPHS.map((p) => pairs.reduce((acc, [a, b]) => acc.replace(a, b), p))

  const WIDE = { width: 120, height: 30 }
  const MEDIUM = { width: 80, height: 24 }
  const NARROW = { width: 44, height: 40 }

  function poll(
    prev: PaneCacheState | undefined,
    content: string,
    dims: { width: number; height: number },
    now: number
  ) {
    return inferSessionStatus({ prev, next: { content, ...dims }, now, workingGracePeriodMs: GRACE })
  }

  const baseline = screen({ cols: 118 })

  test('fixtures: reflowed and padded screens are byte-different but normalize identically', () => {
    for (const variant of [screen({ cols: 78, topPad: 3 }), screen({ cols: 44, topPad: 6 })]) {
      expect(variant).not.toBe(baseline)
      expect(normalizeContent(variant)).toBe(normalizeContent(baseline))
    }
    expect(new Set(normalizeContent(baseline).split(' ')).size).toBeGreaterThanOrEqual(8)
  })

  test('exports a 5s settle window', () => {
    expect(RESIZE_SETTLE_MS).toBe(5000)
  })

  test('idle pane stays waiting when the post-resize redraw lands on the next poll', () => {
    const first = poll(undefined, baseline, WIDE, 0)
    expect(first.status).toBe('waiting')

    // Poll 1: tmux resized, TUI has not redrawn yet (same text, new geometry).
    const resized = poll(first.nextCache, baseline, MEDIUM, 10_000)
    expect(resized.status).toBe('waiting')

    // Poll 2: SIGWINCH redraw, same dimensions, rewrapped + extra blank padding.
    const redrawn = poll(resized.nextCache, screen({ cols: 78, topPad: 4 }), MEDIUM, 12_000)
    expect(redrawn.status).toBe('waiting')

    // Poll 3: another repaint with different whitespace.
    const redrawnAgain = poll(redrawn.nextCache, screen({ cols: 79, topPad: 1 }), MEDIUM, 14_000)
    expect(redrawnAgain.status).toBe('waiting')

    for (const r of [first, resized, redrawn, redrawnAgain]) {
      expect(r.lastChanged).toBe(0)
    }
  })

  test('blank or partial capture mid-redraw followed by the full redraw stays waiting', () => {
    const first = poll(undefined, baseline, WIDE, 0)
    const blank = poll(first.nextCache, '\n\n\n\n', MEDIUM, 10_000)
    expect(blank.status).toBe('waiting')

    const partial = poll(blank.nextCache, wrap(BASE_PARAGRAPHS[0]!, 78).join('\n'), MEDIUM, 11_000)
    expect(partial.status).toBe('waiting')

    const full = poll(partial.nextCache, screen({ cols: 78, topPad: 2 }), MEDIUM, 12_000)
    expect(full.status).toBe('waiting')
    expect(full.lastChanged).toBe(0)
  })

  test('empty capture taken on the resize poll itself stays waiting', () => {
    const first = poll(undefined, baseline, WIDE, 0)
    const blank = poll(first.nextCache, '', MEDIUM, 10_000)
    expect(blank.status).toBe('waiting')
    const full = poll(blank.nextCache, screen({ cols: 78 }), MEDIUM, 11_000)
    expect(full.status).toBe('waiting')
  })

  const NEW_OUTPUT = [
    '⏺ Searching the repository for websocket reconnect handlers',
    '  Reading src/client/hooks/useTerminal.ts and related stores',
    '⏺ Grep(pattern: "onclose", glob: "*.tsx")',
    '  ⎿ Found 7 matching lines across 3 files',
    '✻ Thinking about backoff timers',
  ]

  test('real new output during the settle window is working', () => {
    const first = poll(undefined, baseline, WIDE, 0)
    const resized = poll(first.nextCache, baseline, MEDIUM, 10_000)
    expect(resized.status).toBe('waiting')

    const working = poll(resized.nextCache, screen({ cols: 78, paragraphs: NEW_OUTPUT }), MEDIUM, 12_000)
    expect(working.status).toBe('working')
    expect(working.lastChanged).toBe(12_000)
    expect(working.nextCache.resizeSettle).toBeUndefined()
  })

  test('real new output on the resize poll itself is working', () => {
    const first = poll(undefined, baseline, WIDE, 0)
    const result = poll(first.nextCache, screen({ cols: 78, paragraphs: NEW_OUTPUT }), MEDIUM, 10_000)
    expect(result.status).toBe('working')
    expect(result.nextCache.resizeSettle).toBeUndefined()
  })

  test('strict comparison resumes after the settle window expires', () => {
    const first = poll(undefined, baseline, WIDE, 0)
    const resized = poll(first.nextCache, baseline, MEDIUM, 10_000)
    expect(resized.status).toBe('waiting')

    // Token-equivalent under the fuzzy comparison, but strictly different bytes.
    const tweaked = screen({ cols: 78, paragraphs: [...BASE_PARAGRAPHS, '⏺ Done'] })
    expect(
      isMeaningfulResizeChange(normalizeContent(baseline), normalizeContent(tweaked)).changed
    ).toBe(false)

    // Inside the window the tweak is absorbed.
    const inside = poll(resized.nextCache, tweaked, MEDIUM, 10_000 + RESIZE_SETTLE_MS - 1)
    expect(inside.status).toBe('waiting')

    // Exactly at `until` the window is closed: strict comparison -> working.
    const at = 10_000 + RESIZE_SETTLE_MS
    const atBoundary = poll(resized.nextCache, tweaked, MEDIUM, at)
    expect(atBoundary.status).toBe('working')
    expect(atBoundary.lastChanged).toBe(at)
  })

  test('after expiry with no redraw, quiet stays waiting and a later byte change is working', () => {
    const first = poll(undefined, baseline, WIDE, 0)
    const resized = poll(first.nextCache, baseline, MEDIUM, 10_000)
    const quiet = poll(resized.nextCache, baseline, MEDIUM, 20_000)
    expect(quiet.status).toBe('waiting')
    expect(quiet.nextCache.resizeSettle).toBeUndefined()

    const tweaked = screen({ cols: 118, paragraphs: [...BASE_PARAGRAPHS, '⏺ Done'] })
    expect(poll(quiet.nextCache, tweaked, MEDIUM, 25_000).status).toBe('working')
  })

  test('two consecutive resizes within the window keep the original pre-resize baseline', () => {
    const drift1 = screen({
      cols: 78,
      paragraphs: swap([['successfully', 'cleanly'], ['ready', 'good'], ['Updated', 'Changed']]),
    })
    const drift2 = screen({
      cols: 44,
      paragraphs: swap([['fixtures', 'cases'], ['consistent', 'correct'], ['unit', 'full']]),
    })
    const norm = normalizeContent
    // Each drift is within tolerance of the original, but not of each other.
    expect(isMeaningfulResizeChange(norm(baseline), norm(drift1)).changed).toBe(false)
    expect(isMeaningfulResizeChange(norm(baseline), norm(drift2)).changed).toBe(false)
    expect(isMeaningfulResizeChange(norm(drift1), norm(drift2)).changed).toBe(true)

    const first = poll(undefined, baseline, WIDE, 0)
    const resize1 = poll(first.nextCache, drift1, MEDIUM, 10_000)
    expect(resize1.status).toBe('waiting')
    const resize2 = poll(resize1.nextCache, drift2, NARROW, 12_000)
    expect(resize2.status).toBe('waiting')
    expect(resize2.lastChanged).toBe(0)

    // Same-dims poll is still compared with the ORIGINAL baseline.
    const settled = poll(resize2.nextCache, screen({ cols: 44, topPad: 3 }), NARROW, 13_000)
    expect(settled.status).toBe('waiting')
    expect(settled.lastChanged).toBe(0)
  })

  test('second resize restarts the settle window from its own timestamp', () => {
    const first = poll(undefined, baseline, WIDE, 0)
    const resize1 = poll(first.nextCache, baseline, MEDIUM, 10_000)
    const resize2 = poll(resize1.nextCache, screen({ cols: 44 }), NARROW, 14_000)
    expect(resize2.status).toBe('waiting')
    // 16_000 is past the first window (15_000) but inside the second (19_000).
    const late = poll(resize2.nextCache, screen({ cols: 44, topPad: 5 }), NARROW, 16_000)
    expect(late.status).toBe('waiting')
  })

  test('shrink frame with lines cut at the right edge stays waiting', () => {
    // Captured from an idle Claude pane shrunk 200x54 -> 139x44: tmux cuts the
    // right-aligned notice ("failed" -> "fa") and the bottom rows before the redraw
    const notice = '✘ Auto-update failed: no write permission to npm prefix · Run claude doctor'
    const idle = (cols: number, noticeCol: number) =>
      [
        ...Array<string>(25).fill(''),
        `${' '.repeat(noticeCol)}${notice}`,
        '─'.repeat(cols),
        '❯ Try "how do I log an error?"',
        '─'.repeat(cols),
        '  ⏵⏵ auto mode on (shift+tab to cycle) · ← for agents',
      ].join('\n')
    const wide = { width: 200, height: 54 }
    const small = { width: 139, height: 44 }
    const cut = [
      ...Array<string>(27).fill(''),
      `${' '.repeat(123)}${notice}`.slice(0, 139),
      '─'.repeat(139),
      '❯ Try "how do I log an error?"',
    ].join('\n')

    const first = poll(undefined, idle(200, 123), wide, 0)
    const shrunk = poll(first.nextCache, cut, small, 2_000)
    expect(shrunk.status).toBe('waiting')
    const redrawn = poll(shrunk.nextCache, idle(139, 62), small, 4_000)
    expect(redrawn.status).toBe('waiting')
    expect(redrawn.lastChanged).toBe(0)
  })

  test('permission prompt is still reported during the settle window', () => {
    const first = poll(undefined, baseline, WIDE, 0)
    const resized = poll(first.nextCache, baseline, MEDIUM, 10_000)
    const prompt = `${screen({ cols: 78 })}\n\nDo you want to proceed?\n❯ 1. Yes\n  2. No\nEsc to cancel`
    expect(poll(resized.nextCache, prompt, MEDIUM, 11_000).status).toBe('permission')
  })

  test('a visible prompt redrawn at a new width stays permission', () => {
    const menu = '\n\nDo you want to proceed?\n❯ 1. Yes\n  2. No\nEsc to cancel'
    const first = poll(undefined, `${baseline}${menu}`, WIDE, 0)
    const waiting = poll(first.nextCache, `${baseline}${menu}`, WIDE, 6_000)
    expect(waiting.status).toBe('permission')
    // Switching to the session resizes it; the agent rewraps everything above the menu
    const command = ['⏺ Bash(python3 -c "import csv; rows = list(csv.DictReader(open(sales.csv)))")', '  This command requires approval']
    const redrawn = `${screen({ cols: 40, paragraphs: command })}${menu}`
    expect(poll(waiting.nextCache, redrawn, NARROW, 7_000).status).toBe('permission')
  })
})

describe('view input hold', () => {
  const GRACE = 4000
  const dims = { width: 139, height: 44 }
  // Claude's fullscreen transcript before and after a wheel scroll
  const top = '│ 高交会 │ 09-23 │ 深圳龙华机场正式定名\n│ 高交会 │ 09-17 │ 世界患者安全日\n❯ \n  ⏵⏵ auto mode on'
  const scrolled = '│ 高交会 │ 07-29 │ 抢抓六张网战略新机遇\n│ 高交会 │ 07-23 │ 充电桩3C强制认证\n❯ \n  ⏵⏵ auto mode on'
  const poll = (prev: PaneCacheState | undefined, content: string, now: number, viewInputAt?: number) =>
    inferSessionStatus({ prev, next: { content, ...dims }, now, workingGracePeriodMs: GRACE, viewInputAt })

  test('scrolling an idle session keeps it waiting', () => {
    const idle = poll(undefined, top, 0)
    const afterScroll = poll(idle.nextCache, scrolled, 2_000, 1_500)
    expect(afterScroll.status).toBe('waiting')
    expect(afterScroll.lastChanged).toBe(0)
    // The scrolled view becomes the baseline once the input is old
    const later = poll(afterScroll.nextCache, scrolled, 2_000 + VIEW_INPUT_HOLD_MS, 1_500)
    expect(later.status).toBe('waiting')
  })

  test('without view input the same redraw reads as work', () => {
    const idle = poll(undefined, top, 0)
    expect(poll(idle.nextCache, scrolled, 2_000).status).toBe('working')
  })

  test('scrolling a busy session does not report it done', () => {
    const idle = poll(undefined, top, 0)
    const busy = poll(idle.nextCache, scrolled, 2_000)
    expect(busy.status).toBe('working')
    // Grace period long over, but the user is still scrolling
    const scrolling = poll(busy.nextCache, top, 2_000 + GRACE + 1_000, 2_000 + GRACE + 500)
    expect(scrolling.status).toBe('working')
    expect(scrolling.lastChanged).toBe(2_000)
    // Input stops and nothing changes: the hold ends and it is done
    const settled = poll(scrolling.nextCache, top, 2_000 + GRACE + 500 + VIEW_INPUT_HOLD_MS)
    expect(settled.status).toBe('waiting')
  })

  test('a permission prompt still shows while scrolling', () => {
    const idle = poll(undefined, top, 0)
    const prompt = `${scrolled}\nDo you want to proceed?\n❯ 1. Yes\n  2. No`
    expect(poll(idle.nextCache, prompt, 2_000, 1_500).status).toBe('permission')
  })
})

describe('blocking menus', () => {
  const menu = ['Do you want to proceed?', '❯ 1. Yes', '  2. No', 'Esc to cancel']
  test('a dialog stays permission while a subagent timer ticks below it', () => {
    let prev: PaneCacheState | undefined
    const statuses: string[] = []
    for (let second = 0; second < 4; second++) {
      const result = inferSessionStatus({
        prev,
        next: { content: [...menu, `  ◯ reviewer  Checking… 1m ${second}s`].join('\n'), width: 80, height: 24 },
        now: second * 2000,
        workingGracePeriodMs: 4000,
      })
      statuses.push(result.status)
      prev = result.nextCache
    }
    expect(statuses).toEqual(['permission', 'permission', 'permission', 'permission'])
  })
})

