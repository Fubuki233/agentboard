import { forwardRef, type CSSProperties, type HTMLAttributes } from 'react'
import arrowLeftSvg from '../../../icons/arrow-left.svg?raw'
import clipboardSvg from '../../../icons/clipboard.svg?raw'
import copySvg from '../../../icons/copy.svg?raw'
import downloadSvg from '../../../icons/download.svg?raw'
import editSvg from '../../../icons/edit.svg?raw'
import fileSvg from '../../../icons/file.svg?raw'
import folderSvg from '../../../icons/folder.svg?raw'
import folderPlusSvg from '../../../icons/folder-plus.svg?raw'
import refreshSvg from '../../../icons/refresh.svg?raw'
import scissorsSvg from '../../../icons/scissors.svg?raw'
import trashSvg from '../../../icons/trash.svg?raw'
import uploadSvg from '../../../icons/upload.svg?raw'
import xCloseSvg from '../../../icons/x-close.svg?raw'

interface LocalIconProps extends HTMLAttributes<HTMLSpanElement> {
  width?: number | string
  height?: number | string
}

function createLocalIcon(svg: string) {
  return forwardRef<HTMLSpanElement, LocalIconProps>(function LocalIcon(
    { width = 24, height = 24, style, ...props },
    ref
  ) {
    const iconStyle: CSSProperties = {
      display: 'inline-flex',
      flexShrink: 0,
      width,
      height,
      ...style,
    }
    const markup = svg.replace('<svg ', '<svg width="100%" height="100%" ')
    return <span ref={ref} style={iconStyle} dangerouslySetInnerHTML={{ __html: markup }} {...props} />
  })
}

export const ArrowLeftIcon = createLocalIcon(arrowLeftSvg)
export const ClipboardIcon = createLocalIcon(clipboardSvg)
export const CopyIcon = createLocalIcon(copySvg)
export const DownloadIcon = createLocalIcon(downloadSvg)
export const EditIcon = createLocalIcon(editSvg)
export const FileIcon = createLocalIcon(fileSvg)
export const FolderIcon = createLocalIcon(folderSvg)
export const FolderPlusIcon = createLocalIcon(folderPlusSvg)
export const RefreshIcon = createLocalIcon(refreshSvg)
export const ScissorsIcon = createLocalIcon(scissorsSvg)
export const TrashIcon = createLocalIcon(trashSvg)
export const UploadIcon = createLocalIcon(uploadSvg)
export const XCloseIcon = createLocalIcon(xCloseSvg)
