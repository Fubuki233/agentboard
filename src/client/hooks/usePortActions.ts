/**
 * usePortActions.ts - What can be done with one port, shared by the desktop row and the
 * phone row: open, preview in a tab, copy the address, forward and remove.
 */
import { useState } from 'react'
import type { PortEntry } from '@shared/portForward'
import { useAppTranslation } from '../i18n/useAppTranslation'
import { deletePortRule, openPortInNewTab, resolvePortDisplayUrl, savePortRule } from '../lib/portForwardApi'
import { usePortForwardStore } from '../stores/portForwardStore'
import { useWorkspaceStore } from '../stores/workspaceStore'
import { toastManager } from '../components/Toast'

const COPIED_MS = 1500

export function usePortActions(entry: PortEntry) {
  const { t } = useAppTranslation()
  const config = usePortForwardStore((state) => state.config)
  const setSnapshot = usePortForwardStore((state) => state.setSnapshot)
  const openPortPreview = useWorkspaceStore((state) => state.openPortPreview)
  const [copied, setCopied] = useState(false)
  const [busy, setBusy] = useState(false)

  const path = entry.detectedPath || '/'
  const { url } = resolvePortDisplayUrl(entry.port, entry.protocol, config, window.location, path)

  const run = async (failedTitle: string, action: () => Promise<unknown>) => {
    setBusy(true)
    try {
      await action()
    } catch (error) {
      toastManager.add({
        title: failedTitle,
        description: error instanceof Error ? error.message : String(error),
        type: 'error',
      })
    } finally {
      setBusy(false)
    }
  }

  const open = async () => {
    if (!config.authRequired) {
      window.open(url, '_blank', 'noopener')
      return
    }
    await run(t('ports.openFailed'), () =>
      openPortInNewTab(entry.port, { nextPath: path, protocol: entry.protocol, autoForward: !entry.forwarded })
    )
  }

  const copy = async () => {
    try {
      await navigator.clipboard.writeText(url)
      setCopied(true)
      window.setTimeout(() => setCopied(false), COPIED_MS)
    } catch {
      toastManager.add({ title: t('ports.copyFailed'), type: 'error' })
    }
  }

  const forward = () =>
    run(t('ports.saveFailed'), async () => {
      const result = await savePortRule({
        port: entry.port,
        label: entry.label || entry.processName || '',
        protocol: entry.protocol,
        rewriteHost: entry.rewriteHost,
        ...(entry.detectedPath ? { path: entry.detectedPath } : {}),
      })
      setSnapshot(result.ports)
    })

  const remove = () =>
    run(t('ports.removeFailed'), async () => {
      const result = await deletePortRule(entry.port)
      setSnapshot(result.ports)
    })

  return { url, busy, copied, open, preview: () => openPortPreview(entry.port, path), copy, forward, remove }
}
