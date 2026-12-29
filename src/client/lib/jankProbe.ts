/**
 * jankProbe.ts - While frames stay slow, notes what keeps asking for them.
 *
 * Long frames with no script in them say only that drawing is slow. For one second this
 * counts which parts of the page change and which input arrives, lists what is animating,
 * and times a fixed piece of work, which tells a throttled machine from a heavy page.
 * Parts are named by test id and tag, never by their text, path or address.
 */
const WATCH_MS = 1000
const TOP = 8
const WATCHED_INPUT = ['pointermove', 'wheel', 'scroll', 'keydown'] as const

export interface JankProbe {
  /** Time for a fixed calculation: a few ms on a machine at full speed. */
  cpuMs: number
  charging?: boolean
  nodes: number
  tabs: number
  frames: number
  canvases: number
  /** Pixel size of the largest picture on show. */
  image?: string
  /** What is on show in the workspace panes, by test id. */
  panes: string[]
  animations: string[]
  changes: string[]
  input: Record<string, number>
}

/** A test id without the chat, port or file it belongs to, which also groups its kind. */
function kindOf(testId: string): string {
  return testId.replace(/[-:]?([0-9a-f]{8}-[0-9a-f]{4}-|\d|[/@:]).*$/, '')
}

export function partName(node: Node | null): string {
  const element = node instanceof Element ? node : node?.parentElement
  if (!element) return 'document'
  const owner = element.closest('[data-testid]')
  const tag = element.tagName.toLowerCase()
  if (!owner) return tag
  const testId = kindOf(owner.getAttribute('data-testid') ?? '')
  return owner === element ? testId : `${testId} ${tag}`
}

/** The most frequent names, as "count name". */
export function tally(names: Iterable<string>, top = TOP): string[] {
  const counts = new Map<string, number>()
  for (const name of names) counts.set(name, (counts.get(name) ?? 0) + 1)
  return [...counts]
    .sort((a, b) => b[1] - a[1])
    .slice(0, top)
    .map(([name, count]) => `${count} ${name}`)
}

const isShown = (element: Element) => element.checkVisibility?.({ visibilityProperty: true }) ?? true

function describeAnimation(animation: Animation): string {
  const { animationName, transitionProperty } = animation as Partial<CSSAnimation & CSSTransition>
  const target = (animation.effect as KeyframeEffect | null)?.target ?? null
  const kind = animationName ?? (transitionProperty ? `fade ${transitionProperty}` : 'script')
  return `${kind} ${partName(target)}${target && !isShown(target) ? ' (hidden)' : ''}`
}

function timeFixedWork(): number {
  const start = performance.now()
  let value = 1
  for (let i = 0; i < 1_000_000; i++) value = (value * 31 + i) | 0
  // Used, so that the loop is not optimised away.
  return value === 0.5 ? 0 : Math.round((performance.now() - start) * 10) / 10
}

async function readCharging(): Promise<boolean | undefined> {
  try {
    const { getBattery } = navigator as Navigator & { getBattery?: () => Promise<{ charging: boolean }> }
    return (await getBattery?.call(navigator))?.charging
  } catch {
    return undefined
  }
}

export async function probeJank(): Promise<JankProbe> {
  const changed: string[] = []
  const observer = new MutationObserver((records) => {
    for (const record of records) changed.push(`${record.attributeName ?? record.type} ${partName(record.target)}`)
  })
  observer.observe(document.documentElement, { subtree: true, childList: true, characterData: true, attributes: true })
  const input: Record<string, number> = {}
  const count = (event: Event) => {
    input[event.type] = (input[event.type] ?? 0) + 1
  }
  for (const type of WATCHED_INPUT) document.addEventListener(type, count, { capture: true, passive: true })
  const charging = await readCharging()
  await new Promise((resolve) => setTimeout(resolve, WATCH_MS))
  observer.disconnect()
  for (const type of WATCHED_INPUT) document.removeEventListener(type, count, { capture: true })

  const images = [...document.images].filter(isShown).sort((a, b) => b.naturalWidth * b.naturalHeight - a.naturalWidth * a.naturalHeight)
  return {
    cpuMs: timeFixedWork(),
    charging,
    nodes: document.getElementsByTagName('*').length,
    tabs: document.querySelectorAll('.dv-tab').length,
    frames: document.querySelectorAll('iframe').length,
    canvases: document.querySelectorAll('canvas').length,
    image: images[0] && `${images[0].naturalWidth}x${images[0].naturalHeight}`,
    panes: [...document.querySelectorAll('.dv-render-overlay')]
      .filter(isShown)
      .map((pane) => partName(pane.querySelector('[data-testid]'))),
    animations: tally(document.getAnimations().filter((a) => a.playState === 'running').map(describeAnimation)),
    changes: tally(changed),
    input,
  }
}
