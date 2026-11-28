/**
 * FileIcon.tsx - Material Icon Theme glyph for a tree entry.
 */
import type { ManagedFileKind } from '@shared/types'
import { iconFor } from './fileIcons'
import { ICON_URLS } from './fileIconUrls'

interface FileIconProps {
  name: string
  kind: ManagedFileKind
  open?: boolean
}

export function FileIcon({ name, kind, open = false }: FileIconProps) {
  return (
    <img
      src={ICON_URLS[iconFor(name, kind, open)]}
      alt=""
      aria-hidden="true"
      draggable={false}
      width={16}
      height={16}
      className="h-4 w-4 shrink-0"
    />
  )
}
