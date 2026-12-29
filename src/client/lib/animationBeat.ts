/**
 * animationBeat.ts - Keeps the endless spinners and pulses on one beat.
 *
 * They move in steps (tailwind.config.js), and each step has the window drawn again.
 * Started whenever their element appeared, a handful of them would step at different
 * moments and draw it many times over; started from the same origin, they share a draw.
 */
const STEPPED = new Set(['spin', 'pulse'])

export function keepAnimationsInStep(root: Document = document): void {
  root.addEventListener('animationstart', ({ animationName, target }) => {
    if (!STEPPED.has(animationName)) return
    for (const animation of (target as Element).getAnimations?.() ?? []) {
      if ((animation as CSSAnimation).animationName === animationName) animation.startTime = 0
    }
  })
}
