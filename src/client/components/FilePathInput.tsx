// Editable path field for the file manager and preview headers: shows the
// current path, lets the user type another file/folder path and press Enter.
import { useEffect, useState } from 'react'

interface FilePathInputProps {
  value: string
  onSubmit?: (value: string) => void
  ariaLabel: string
  title?: string
  testId?: string
  className?: string
}

export default function FilePathInput({
  value,
  onSubmit,
  ariaLabel,
  title,
  testId,
  className = '',
}: FilePathInputProps) {
  const [draft, setDraft] = useState(value)

  useEffect(() => {
    setDraft(value)
  }, [value])

  return (
    <form
      className={`min-w-0 ${className}`}
      onSubmit={(event) => {
        event.preventDefault()
        const next = draft.trim()
        if (next) onSubmit?.(next)
      }}
    >
      <input
        className="w-full truncate rounded border border-transparent bg-transparent px-1 py-0.5 font-mono text-[10px] text-muted outline-none transition-colors hover:border-border focus:border-accent focus:bg-surface focus:text-primary read-only:hover:border-transparent"
        value={draft}
        readOnly={!onSubmit}
        onChange={(event) => setDraft(event.target.value)}
        onFocus={(event) => event.currentTarget.select()}
        onKeyDown={(event) => {
          // Escape first discards an edit; a second Escape closes the dialog.
          if (event.key !== 'Escape' || draft === value) return
          event.preventDefault()
          event.stopPropagation()
          setDraft(value)
        }}
        aria-label={ariaLabel}
        title={title ?? value}
        data-testid={testId}
        spellCheck={false}
        autoCapitalize="off"
        autoCorrect="off"
        enterKeyHint="go"
      />
    </form>
  )
}
