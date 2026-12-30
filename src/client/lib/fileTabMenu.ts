/**
 * fileTabMenu.ts - Pure VS Code-style context menu builder for file editor tabs.
 */
import type { MenuEntry } from '../components/explorer/ExplorerContextMenu'

export interface FileTabMenuHandlers {
  close: () => void
  closeOthers: () => void
  closeRight: () => void
  closeSaved: () => void
  closeAll: () => void
  copyPath: () => void
  copyRelativePath: () => void
  addToChat: () => void
  revealInExplorer?: () => void
  download: () => void
  keepOpen?: () => void
  splitRight: () => void
  canCloseOthers?: boolean
  canCloseRight?: boolean
  canCloseSaved?: boolean
}

export function buildFileTabMenuEntries(handlers: FileTabMenuHandlers): MenuEntry[] {
  const entries: MenuEntry[] = [
    { label: '关闭', onSelect: handlers.close },
    {
      label: '关闭其他',
      disabled: handlers.canCloseOthers === false,
      onSelect: handlers.closeOthers,
    },
    {
      label: '关闭右侧',
      disabled: handlers.canCloseRight === false,
      onSelect: handlers.closeRight,
    },
    {
      label: '关闭已保存',
      disabled: handlers.canCloseSaved === false,
      onSelect: handlers.closeSaved,
    },
    { label: '关闭全部', onSelect: handlers.closeAll },
    'separator',
    { label: '复制路径', onSelect: handlers.copyPath },
    { label: '复制相对路径', onSelect: handlers.copyRelativePath },
    'separator',
    { label: '添加到当前聊天', onSelect: handlers.addToChat },
    'separator',
  ]

  if (handlers.revealInExplorer) {
    entries.push({ label: '在文件树中定位', onSelect: handlers.revealInExplorer })
  }
  entries.push({ label: '下载文件', onSelect: handlers.download })

  entries.push('separator')
  if (handlers.keepOpen) {
    entries.push({ label: '保持打开', onSelect: handlers.keepOpen })
  }
  entries.push({ label: '向右分屏', onSelect: handlers.splitRight })

  return entries
}
