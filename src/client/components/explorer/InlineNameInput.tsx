/**
 * InlineNameInput.tsx - In-row name editor for new and renamed entries.
 * Enter or leaving the field commits a valid name; Escape cancels.
 */
import { useEffect, useRef, useState } from 'react'
import type { ManagedFileKind } from '@shared/types'
import { useAppTranslation } from '../../i18n/useAppTranslation'
import { renameSelectionEnd, validateEntryName } from './explorerPaths'

interface InlineNameInputProps {
  initial: string
  kind: ManagedFileKind
  siblings: string[]
  onCommit: (name: string) => void
  onCancel: () => void
  onChange?: (name: string) => void
}

export function InlineNameInput({ initial, kind, siblings, onCommit, onCancel, onChange }: InlineNameInputProps) {
  const { t } = useAppTranslation()
  const [value, setValue] = useState(initial)
  const inputRef = useRef<HTMLInputElement>(null)
  const done = useRef(false)
  const problem = validateEntryName(value, siblings, initial || undefined)

  useEffect(() => {
    const input = inputRef.current
    if (!input) return
    input.focus()
    input.setSelectionRange(0, renameSelectionEnd(initial, kind))
  }, [initial, kind])

  const finish = (commit: boolean) => {
    if (done.current) return
    done.current = true
    if (commit && !problem && value.trim() !== initial) onCommit(value.trim())
    else onCancel()
  }

  return (
    <span className="relative min-w-0 flex-1">
      <input
        ref={inputRef}
        value={value}
        aria-label={t('files.name')}
        aria-invalid={problem === 'invalid' || problem === 'exists'}
        spellCheck={false}
        maxLength={255}
        className={`h-[34px] w-full rounded-none border bg-elevated px-1 text-[14px] md:h-[20px] md:text-[13px] text-primary outline-none ${
          problem === 'invalid' || problem === 'exists' ? 'border-danger' : 'border-accent'
        }`}
        onChange={(event) => {
          setValue(event.target.value)
          onChange?.(event.target.value)
        }}
        onKeyDown={(event) => {
          // Keys typed here belong to the field, not the tree's shortcuts.
          event.stopPropagation()
          if (event.key === 'Enter') {
            event.preventDefault()
            if (!problem || problem === 'empty') finish(true)
          } else if (event.key === 'Escape') {
            event.preventDefault()
            finish(false)
          }
        }}
        onBlur={() => finish(true)}
        onClick={(event) => event.stopPropagation()}
        onMouseDown={(event) => event.stopPropagation()}
        onDragStart={(event) => event.preventDefault()}
      />
      {(problem === 'invalid' || problem === 'exists') && (
        <span
          role="alert"
          className="absolute left-0 right-0 top-full z-10 whitespace-normal border border-danger bg-elevated px-1.5 py-1 text-xs leading-snug text-primary"
        >
          {t(problem === 'exists' ? 'workspace.explorer.nameExists' : 'workspace.explorer.nameInvalid', { name: value.trim() })}
        </span>
      )}
    </span>
  )
}
