/**
 * PaneDim.tsx - Dims a pane without focus, so focus needs no bright border.
 */
import { useEffect, useState } from 'react'
import type { DockviewPanelApi } from 'dockview-react'

type GroupFocusApi = Pick<DockviewPanelApi, 'isGroupActive' | 'onDidActiveGroupChange'>

export default function PaneDim({ api }: { api: GroupFocusApi }) {
  const [groupActive, setGroupActive] = useState(() => api.isGroupActive)

  useEffect(() => {
    setGroupActive(api.isGroupActive)
    const subscription = api.onDidActiveGroupChange((event) => setGroupActive(event.isActive))
    return () => subscription.dispose()
  }, [api])

  return groupActive ? null : <div className="ab-pane-dim" data-testid="pane-dim" aria-hidden="true" />
}
