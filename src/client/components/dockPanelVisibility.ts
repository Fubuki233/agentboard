/**
 * dockPanelVisibility.ts - Whether a dockview panel is on screen. Panels kept
 * mounted behind other tabs use it to skip style and layout work while hidden.
 */
import { useEffect, useState } from 'react'

interface VisibilityApi {
  isVisible: boolean
  onDidVisibilityChange: (listener: (event: { isVisible: boolean }) => void) => { dispose(): void }
}

/** Whether a dockview panel is visible now; follows api.onDidVisibilityChange. */
export function usePanelVisible(api: VisibilityApi): boolean {
  const [visible, setVisible] = useState(api.isVisible)
  useEffect(() => {
    setVisible(api.isVisible)
    const subscription = api.onDidVisibilityChange((event) => setVisible(event.isVisible))
    return () => subscription.dispose()
  }, [api])
  return visible
}
