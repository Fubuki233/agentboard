/**
 * EndChatDialog.tsx - Confirms ending an ACP chat, which archives it.
 */
import { useEscapeToClose } from '../../hooks/useEscapeToClose'

interface EndChatDialogProps {
  title: string
  onConfirm: () => void
  onCancel: () => void
}

export default function EndChatDialog({ title, onConfirm, onCancel }: EndChatDialogProps) {
  useEscapeToClose(true, onCancel)
  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/50 p-4" onClick={onCancel}>
      <div
        role="dialog"
        aria-modal="true"
        aria-labelledby="end-chat-title"
        className="w-full max-w-sm rounded-xl border border-border bg-elevated p-5 shadow-2xl"
        onClick={(event) => event.stopPropagation()}
      >
        <h3 id="end-chat-title" className="text-sm font-semibold text-primary">
          结束会话
        </h3>
        <p className="mt-2 text-xs leading-5 text-secondary">
          结束「{title}」并移至历史记录？历史消息会完整保留，随时可从侧栏历史记录恢复。
        </p>
        <div className="mt-4 flex justify-end gap-2">
          <button
            type="button"
            onClick={onCancel}
            className="min-h-[42px] rounded-md border border-border bg-surface px-4 py-1.5 text-sm text-secondary hover:bg-hover hover:text-primary md:min-h-0 md:px-3 md:text-xs"
          >
            取消
          </button>
          <button
            type="button"
            onClick={onConfirm}
            className="min-h-[42px] rounded-md bg-accent px-4 py-1.5 text-sm font-medium text-accent-foreground hover:bg-accent/90 md:min-h-0 md:px-3 md:text-xs"
          >
            结束并归档
          </button>
        </div>
      </div>
    </div>
  )
}
