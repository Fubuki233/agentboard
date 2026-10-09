// Editable path field for the file manager and preview headers: shows the
// current path, lets the user type another file/folder path and press Enter.
// Failures are shown inline so they stay visible above stacked dialogs.
import { useEffect, useState } from 'react'

interface FilePathInputProps {
  value: string
  /** Resolves to an error message when the typed path cannot be opened. */
  onSubmit?: (value: string) => Promise<string | null> | void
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
  const [error, setError] = useState<string | null>(null)
  const [pending, setPending] = useState(false)

  useEffect(() => {
    setDraft(value)
    setError(null)
  }, [value])

  return (
    <form
      className={`min-w-0 ${className}`}
      onSubmit={(event) => {
        event.preventDefault()
        const next = draft.trim()
        if (!next || !onSubmit || pending) return
        setPending(true)
        setError(null)
        void Promise.resolve(onSubmit(next))
          .then((message) => setError(message || null))
          .finally(() => setPending(false))
      }}
    >
      <input
        className={`w-full truncate rounded border bg-transparent px-1 py-0.5 font-mono text-[10px] outline-none transition-colors focus:bg-surface focus:text-primary ${error ? 'border-danger/60 text-danger' : 'border-transparent text-muted hover:border-border focus:border-accent read-only:hover:border-transparent'}`}
        value={draft}
        readOnly={!onSubmit}
        onChange={(event) => {
          setDraft(event.target.value)
          setError(null)
        }}
        onFocus={(event) => event.currentTarget.select()}
        onKeyDown={(event) => {
          // Escape first discards an edit; a second Escape closes the dialog.
          if (event.key !== 'Escape' || draft === value) return
          event.preventDefault()
          event.stopPropagation()
          setDraft(value)
          setError(null)
        }}
        aria-label={ariaLabel}
        aria-invalid={error ? true : undefined}
        aria-busy={pending || undefined}
        title={error ?? title ?? value}
        data-testid={testId}
        spellCheck={false}
        autoCapitalize="off"
        autoCorrect="off"
        enterKeyHint="go"
      />
      {error && (
        <p className="truncate px-1 text-[10px] text-danger" role="alert" title={error}>{error}</p>
      )}
    </form>
  )
}
