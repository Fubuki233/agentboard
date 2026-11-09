/**
 * useTerminalPathDrop.ts - Types a file dragged from the file panel into a terminal.
 * The path lands on the input line and is never submitted; focus follows it there
 * so the user can keep typing.
 */
import { useState, type DragEvent } from 'react'
import { hasPathDrag, pathToTerminalInput, readPathDrag } from '../lib/sessionDrag'

export function useTerminalPathDrop(insert: ((input: string) => void) | null, focus?: () => void) {
  const [isPathOver, setIsPathOver] = useState(false)

  const pathDropProps = insert
    ? {
        onDragOver: (event: DragEvent) => {
          if (!hasPathDrag(event)) return
          event.preventDefault()
          event.dataTransfer.dropEffect = 'copy'
          setIsPathOver(true)
        },
        onDragLeave: (event: DragEvent) => {
          if (!event.currentTarget.contains(event.relatedTarget as Node | null)) setIsPathOver(false)
        },
        onDrop: (event: DragEvent) => {
          setIsPathOver(false)
          const path = hasPathDrag(event) ? readPathDrag(event) : null
          if (!path) return
          event.preventDefault()
          insert(pathToTerminalInput(path))
          focus?.()
        },
      }
    : {}

  return { isPathOver, pathDropProps }
}
