/**
 * FileActionsSlot.tsx - The right end of a group's tab bar, where the file on show puts
 * its buttons. Dockview renders the bar apart from the panels, so the file reaches it
 * through a portal, and its view stays its own state.
 */
import { useCallback, useEffect, useState } from 'react'
import type { DockviewPanelApi, IDockviewHeaderActionsProps } from 'dockview-react'
import { create } from 'zustand'

const useSlots = create<Record<string, HTMLElement | null>>(() => ({}))

export default function FileActionsSlot({ group }: { group: Pick<IDockviewHeaderActionsProps['group'], 'id'> }) {
  const { id } = group
  const ref = useCallback((element: HTMLElement | null) => useSlots.setState({ [id]: element }), [id])
  return <div ref={ref} className="flex h-full items-center" data-testid="file-actions-slot" />
}

type PanelPlaceApi = Pick<DockviewPanelApi, 'isVisible' | 'onDidVisibilityChange' | 'onDidGroupChange'> & {
  group: { id: string }
}

/** Where a panel's buttons go: its group's slot, or nowhere while another tab is on show. */
export function useFileActionsSlot(api: PanelPlaceApi): HTMLElement | null {
  const [place, setPlace] = useState(() => ({ groupId: api.group.id, visible: api.isVisible }))
  useEffect(() => {
    const update = () => setPlace({ groupId: api.group.id, visible: api.isVisible })
    update()
    const subscriptions = [api.onDidVisibilityChange(update), api.onDidGroupChange(update)]
    return () => subscriptions.forEach((subscription) => subscription.dispose())
  }, [api])
  const slot = useSlots((state) => state[place.groupId])
  return place.visible ? slot ?? null : null
}
