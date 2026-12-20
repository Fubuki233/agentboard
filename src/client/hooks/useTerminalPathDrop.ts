/**
 * useTerminalPathDrop.ts - Drops paths from the explorer or desktop files/folders
 * into a terminal. Explorer paths insert immediately; desktop files/folders upload
 * into `<projectPath>/user_uploads` first and then insert their uploaded paths.
 * Paths land on the input line and are never submitted; focus follows them there.
 */
import { useState, type DragEvent } from 'react'
import type { FileApiContext } from '../lib/fileManagerApi'
import { hasPathDrag, pathToTerminalInput, readPathDrag } from '../lib/sessionDrag'
import {
  captureDataTransfer,
  hasOsFiles,
  osFileDropEffect,
  resolveCapturedDrop,
  uploadToUserUploads,
} from '../lib/uploadEntries'

export interface TerminalUploadTarget {
  ctx: FileApiContext
  projectPath: string
}

export type TerminalDropKind = 'path' | 'files'

export function useTerminalPathDrop(
  insert: ((input: string) => void) | null,
  focus?: () => void,
  uploadTarget?: TerminalUploadTarget | null
) {
  const [dropKind, setDropKind] = useState<TerminalDropKind | null>(null)

  const pathDropProps = insert
    ? {
        onDragOver: (event: DragEvent) => {
          if (hasPathDrag(event)) {
            event.preventDefault()
            event.dataTransfer.dropEffect = 'copy'
            setDropKind('path')
            return
          }
          if (uploadTarget && hasOsFiles(event)) {
            event.preventDefault()
            event.stopPropagation?.()
            event.dataTransfer.dropEffect = osFileDropEffect(event.dataTransfer.effectAllowed)
            setDropKind('files')
          }
        },
        onDragLeave: (event: DragEvent) => {
          if (!event.currentTarget.contains(event.relatedTarget as Node | null)) setDropKind(null)
        },
        onDrop: (event: DragEvent) => {
          setDropKind(null)
          if (hasPathDrag(event)) {
            const path = readPathDrag(event)
            if (!path) return
            event.preventDefault()
            insert(pathToTerminalInput(path))
            focus?.()
            return
          }
          if (uploadTarget && hasOsFiles(event)) {
            event.preventDefault()
            event.stopPropagation?.()
            const captured = captureDataTransfer(event.dataTransfer)
            const targetInsert = insert
            const targetFocus = focus
            const { ctx, projectPath } = uploadTarget
            void resolveCapturedDrop(captured).then(async (nodes) => {
              if (nodes.length === 0) return
              const uploadedPaths = await uploadToUserUploads(ctx, projectPath, nodes)
              if (uploadedPaths.length === 0) return
              targetInsert(uploadedPaths.map(pathToTerminalInput).join(''))
              targetFocus?.()
            })
          }
        },
      }
    : {}

  return { isPathOver: dropKind !== null, dropKind, pathDropProps }
}
