/**
 * NewTabButton.tsx - The "+" after a group's tabs that starts a new session.
 * It activates its own group first, so the new session's tab opens there.
 */
import type { IDockviewHeaderActionsProps } from 'dockview-react'
import { PlusIcon } from '@untitledui-icons/react/line'
import { useAppTranslation } from '../i18n/useAppTranslation'
import { useWorkspaceActions } from './workspaceContext'

export default function NewTabButton({ group }: Pick<IDockviewHeaderActionsProps, 'group'>) {
  const { t } = useAppTranslation()
  const { onNewSession } = useWorkspaceActions()
  const label = t('header.newSession')
  return (
    <button
      type="button"
      className="flex h-full w-8 shrink-0 items-center justify-center text-muted transition-colors hover:bg-hover hover:text-primary"
      title={label}
      aria-label={label}
      data-testid="tab-new-session"
      onClick={() => {
        group.api.setActive()
        onNewSession()
      }}
    >
      <PlusIcon width={15} height={15} />
    </button>
  )
}
