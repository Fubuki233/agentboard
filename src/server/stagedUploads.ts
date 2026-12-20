// stagedUploads.ts - Tickets and background jobs for uploads staged in object storage.
// A ticket names where the file goes; completing it pulls the object to that place,
// then deletes the object whether or not the write succeeded.
import type { StagedUploadStatus } from '../shared/stagedUpload'
import { STAGING_PREFIX, type UploadStagingStore } from './uploadStaging'

export interface StagedDestination {
  sessionId: string
  systemUser: string
  path: string
  name: string
  size: number
  onConflict?: 'fail' | 'rename'
}

// Writes the staged stream to its destination and returns the saved file name;
// throws on conflict or a short body.
export type StagedWriter = (stream: ReadableStream<Uint8Array>, size: number) => Promise<string | void>

export type FailureDescriber = (error: unknown) => { error: string; message: string }

interface Ticket {
  key: string
  destination: StagedDestination
  expiresAt: number
  status?: StagedUploadStatus
  finishedAt?: number
}

const PUT_URL_SECONDS = 60 * 60
const TICKET_TTL_MS = PUT_URL_SECONDS * 1000
const FINISHED_TTL_MS = 10 * 60 * 1000

export class StagedUploads {
  private readonly tickets = new Map<string, Ticket>()

  constructor(
    private readonly store: UploadStagingStore,
    private readonly describeFailure: FailureDescriber,
    private readonly now: () => number = Date.now
  ) {}

  issue(destination: StagedDestination): { ticket: string; url: string } {
    this.prune()
    const ticket = crypto.randomUUID()
    const key = `${STAGING_PREFIX}${crypto.randomUUID()}`
    this.tickets.set(ticket, { key, destination, expiresAt: this.now() + TICKET_TTL_MS })
    return { ticket, url: this.store.presignPut(key, PUT_URL_SECONDS) }
  }

  destination(ticket: string): StagedDestination | null {
    this.prune()
    return this.tickets.get(ticket)?.destination ?? null
  }

  status(ticket: string): StagedUploadStatus | null {
    this.prune()
    return this.tickets.get(ticket)?.status ?? null
  }

  // Starts pulling the object; a repeated call reports the job already running.
  complete(ticket: string, write: StagedWriter): StagedUploadStatus | null {
    this.prune()
    const entry = this.tickets.get(ticket)
    if (!entry) return null
    if (entry.status) return entry.status
    const total = entry.destination.size
    entry.status = { state: 'receiving', loaded: 0, total }
    void this.run(entry, write)
    return entry.status
  }

  private async run(entry: Ticket, write: StagedWriter): Promise<void> {
    const { size, name } = entry.destination
    try {
      const object = await this.store.open(entry.key)
      if (!object || object.size !== size) {
        await object?.stream.cancel().catch(() => {})
        entry.status = { state: 'failed', error: 'invalid_request', message: 'Upload was interrupted' }
        return
      }
      let loaded = 0
      const counted = object.stream.pipeThrough(new TransformStream<Uint8Array, Uint8Array>({
        transform: (chunk, controller) => {
          loaded += chunk.byteLength
          entry.status = { state: 'receiving', loaded, total: size }
          controller.enqueue(chunk)
        },
      }))
      const writtenName = (await write(counted, size)) || name
      entry.status = { state: 'done', name: writtenName }
    } catch (error) {
      entry.status = { state: 'failed', ...this.describeFailure(error) }
    } finally {
      entry.finishedAt = this.now()
      // The bucket's lifecycle rule is the backstop if this delete fails.
      await this.store.remove(entry.key).catch(() => {})
    }
  }

  private prune(): void {
    const now = this.now()
    for (const [ticket, entry] of this.tickets) {
      const stale = entry.finishedAt !== undefined
        ? now - entry.finishedAt > FINISHED_TTL_MS
        : !entry.status && now > entry.expiresAt
      if (!stale) continue
      this.tickets.delete(ticket)
      if (entry.finishedAt === undefined) void this.store.remove(entry.key).catch(() => {})
    }
  }
}
