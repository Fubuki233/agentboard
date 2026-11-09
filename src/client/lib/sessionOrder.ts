/**
 * sessionOrder.ts - Applies a drag within the visible sessions to the full order.
 * Sessions hidden by filters keep their slots, so filtering never reshuffles them.
 */
export function moveWithinVisible(
  fullOrder: string[],
  visibleOrder: string[],
  fromIndex: number,
  toIndex: number
): string[] {
  const reordered = [...visibleOrder]
  const [moved] = reordered.splice(fromIndex, 1)
  if (moved === undefined) return fullOrder
  reordered.splice(toIndex, 0, moved)
  const visible = new Set(reordered)
  let next = 0
  return fullOrder.map((id) => (visible.has(id) ? (reordered[next++] as string) : id))
}
