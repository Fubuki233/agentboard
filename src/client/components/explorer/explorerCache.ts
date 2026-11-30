/**
 * explorerCache.ts - Folder listings the explorer has loaded, keyed by path.
 * Folders load on first expand; a reload replaces the listing and forgets
 * whatever lived under entries that disappeared.
 */
import type { ManagedFileEntry } from '@shared/types'
import { baseName, isSameOrInside } from './explorerPaths'

export type ListFolder = (path: string) => Promise<ManagedFileEntry[]>

export class ExplorerCache {
  private readonly entries = new Map<string, ManagedFileEntry>()
  private readonly children = new Map<string, string[]>()
  private readonly pending = new Map<string, number>()
  private sequence = 0

  constructor(
    readonly root: string,
    private readonly list: ListFolder,
    private readonly onChange: () => void,
    private readonly onError: (error: unknown) => void
  ) {}

  /** The entry for `path`; unknown paths (and the root) get a stand-in so the tree never sees undefined. */
  entry(path: string): ManagedFileEntry {
    return this.entries.get(path) ?? {
      name: baseName(path),
      path,
      kind: path === this.root ? 'directory' : 'file',
      size: 0,
      modifiedAt: '',
      hidden: false,
    }
  }

  knows(path: string): boolean {
    return this.entries.has(path)
  }

  /** Whether the folder at `path` has been listed. */
  has(path: string): boolean {
    return this.children.has(path)
  }

  isLoading(path: string): boolean {
    return this.pending.has(path)
  }

  childPaths(path: string): string[] | undefined {
    return this.children.get(path)
  }

  childNames(path: string): string[] {
    return (this.children.get(path) ?? []).map((child) => this.entry(child).name)
  }

  loadedFolders(): string[] {
    return [...this.children.keys()]
  }

  /** Starts loading a folder that has never been listed. */
  ensure(path: string): void {
    if (!this.children.has(path) && !this.pending.has(path)) void this.load(path)
  }

  /** Lists `path` again; resolves to false when the request failed or a newer one replaced it. */
  async load(path: string): Promise<boolean> {
    const request = ++this.sequence
    this.pending.set(path, request)
    let listing: ManagedFileEntry[]
    try {
      listing = await this.list(path)
    } catch (error) {
      if (this.pending.get(path) !== request) return false
      this.pending.delete(path)
      // Mark the folder listed (empty) so the tree does not retry it on every render; refresh retries.
      if (!this.children.has(path)) this.children.set(path, [])
      this.onError(error)
      this.onChange()
      return false
    }
    if (this.pending.get(path) !== request) return false
    this.pending.delete(path)
    const next = new Map(listing.map((entry) => [entry.path, entry]))
    for (const previous of this.children.get(path) ?? []) {
      // A folder replaced by a file (or the reverse) also loses its old listing.
      if (next.get(previous)?.kind !== this.entries.get(previous)?.kind) this.forget(previous)
    }
    for (const entry of listing) this.entries.set(entry.path, entry)
    this.children.set(path, [...next.keys()])
    this.onChange()
    return true
  }

  /**
   * Lists `path` again if it has been listed or is being listed, as after something
   * changed inside it. A listing still in flight may predate the change, so it is
   * superseded rather than trusted.
   */
  refreshIfListed(path: string): void {
    if (this.children.has(path) || this.pending.has(path)) void this.load(path)
  }

  /** Drops `path` and everything cached beneath it. */
  forget(path: string): void {
    // Deleting the current key while iterating a Map is safe.
    for (const key of this.entries.keys()) if (isSameOrInside(key, path)) this.entries.delete(key)
    for (const key of this.children.keys()) if (isSameOrInside(key, path)) this.children.delete(key)
  }
}
