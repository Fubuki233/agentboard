// FilePreviewModal.tsx - A file preview in a floating, draggable dialog.
import { useDraggableDialog } from '../hooks/useDraggableDialog'
import FilePreviewContent, { type FilePreviewContentProps } from './FilePreviewContent'

export {
  fileUrl,
  resolveMarkdownAssetPath,
  type FilePreviewTarget,
  type ResolvedFileReference,
} from './FilePreviewContent'

type FilePreviewModalProps = Omit<FilePreviewContentProps, 'headerProps' | 'dragging' | 'variant' | 'onClose'> & {
  onClose: () => void
}

export default function FilePreviewModal(props: FilePreviewModalProps) {
  const drag = useDraggableDialog<HTMLDivElement>()
  return (
    <div
      className="fixed inset-0 z-[90] flex items-stretch justify-center bg-black/70 p-0 backdrop-blur-sm sm:items-center sm:p-2 md:p-6"
      role="dialog"
      aria-modal="true"
      aria-labelledby="file-preview-title"
      data-testid="file-preview-modal"
      onMouseDown={(event) => {
        if (event.target === event.currentTarget) props.onClose()
      }}
    >
      <div
        ref={drag.dialogRef}
        style={drag.dialogStyle}
        data-testid="file-preview-dialog"
        className="flex h-[100dvh] w-full max-w-5xl flex-col overflow-hidden border-0 bg-elevated shadow-2xl sm:h-[min(92dvh,900px)] sm:rounded-lg sm:border"
      >
        <FilePreviewContent {...props} headerProps={drag.handleProps} dragging={drag.dragging} />
      </div>
    </div>
  )
}
