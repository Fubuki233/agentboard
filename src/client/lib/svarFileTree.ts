// Maps /api/files listings onto SVAR file manager entities. SVAR ids are
// absolute paths rooted at "/", so filesystem paths are used as ids directly.
import type { IEntity } from '@svar-ui/react-filemanager'
import type { ManagedFileEntry, ManagedFileListing } from '@shared/types'

export function ancestorPaths(path: string): string[] {
  const names = path.split('/').filter(Boolean)
  return ['/', ...names.map((_, index) => `/${names.slice(0, index + 1).join('/')}`)]
}

export function childPath(parent: string, name: string): string {
  return `${parent.replace(/\/+$/, '')}/${name}`
}

export function entryToEntity(entry: ManagedFileEntry, loaded?: ReadonlySet<string>): IEntity {
  const date = new Date(entry.modifiedAt)
  if (entry.kind !== 'directory') return { id: entry.path, type: 'file', size: entry.size, date }
  // A directory's inode size is meaningless to users, so folders carry no size.
  // Unloaded folders are lazy so SVAR requests their contents on first open.
  const entity: IEntity = { id: entry.path, type: 'folder', date }
  if (!loaded?.has(entry.path)) entity.lazy = true
  return entity
}

export function listingsToEntities(listings: ManagedFileListing[]): IEntity[] {
  const loaded = new Set(listings.map((listing) => listing.path))
  const seen = new Set<string>()
  const entities: IEntity[] = []
  for (const listing of listings) {
    for (const entry of listing.entries) {
      if (seen.has(entry.path)) continue
      seen.add(entry.path)
      entities.push(entryToEntity(entry, loaded))
    }
  }
  return entities
}

// Adds folder entities for any `chain` path (except "/") missing from `entities`,
// so a target stays reachable when an ancestor directory could not be listed.
export function withFolderChain(entities: IEntity[], chain: string[]): IEntity[] {
  const known = new Set(entities.map((entity) => entity.id))
  const missing = chain
    .filter((path) => path !== '/' && !known.has(path))
    .map((path): IEntity => ({ id: path, type: 'folder' }))
  return missing.length ? [...missing, ...entities] : entities
}
