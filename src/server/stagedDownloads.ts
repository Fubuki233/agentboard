// stagedDownloads.ts - Tickets and background jobs for downloads staged in object storage.
// Starting a ticket streams the file from the server into the bucket, then serves a presigned GET URL.
import type { StagedDownloadStatus } from '../shared/stagedDownload'
import type { FailureDescriber } from './stagedUploads'
import { STAGING_PREFIX, type DownloadStagingStore } from './uploadStaging'

export interface StagedDownloadSpec {
  name: string
  size: number
  contentDisposition: string
  contentType?: string
}

export interface StagedDownloadSource {
  stream: ReadableStream<Uint8Array>
  // Runs after the stream finishes so remote sources can verify exit status before signing the URL.
  verify?: () => Promise<void>
  // Runs on failure to clean up an active source such as a remote SSH child process.
  abort?: () => void
}

interface Ticket {
  key: string
  expiresAt: number
  status: StagedDownloadStatus
  finishedAt?: number
}

export const GET_URL_SECONDS = 60 * 60
const TICKET_TTL_MS = GET_URL_SECONDS * 1000
const FAILED_TTL_MS = 10 * 60 * 1000

export class StagedDownloads {
  private readonly tickets = new Map<string, Ticket>()

  constructor(
    private readonly store: DownloadStagingStore,
    private readonly describeFailure: FailureDescriber,
    private readonly now: () => number = Date.now
  ) {}

  start(
    spec: StagedDownloadSpec,
    openSource: () => StagedDownloadSource | Promise<StagedDownloadSource>
  ): { ticket: string; name: string; size: number } {
    this.prune()
    const ticket = crypto.randomUUID()
    const key = `${STAGING_PREFIX}${crypto.randomUUID()}`
    const entry: Ticket = {
      key,
      expiresAt: this.now() + TICKET_TTL_MS,
      status: { state: 'preparing', loaded: 0, total: spec.size },
    }
    this.tickets.set(ticket, entry)
    void this.run(entry, spec, openSource)
    return { ticket, name: spec.name, size: spec.size }
  }

  status(ticket: string): StagedDownloadStatus | null {
    this.prune()
    return this.tickets.get(ticket)?.status ?? null
  }

  private async run(
    entry: Ticket,
    spec: StagedDownloadSpec,
    openSource: () => StagedDownloadSource | Promise<StagedDownloadSource>
  ): Promise<void> {
    let source: StagedDownloadSource | undefined
    try {
      source = await openSource()
      let bytesRead = 0
      const counted = source.stream.pipeThrough(new TransformStream<Uint8Array, Uint8Array>({
        transform: (chunk, controller) => {
          bytesRead += chunk.byteLength
          controller.enqueue(chunk)
        },
      }))
      await this.store.put(entry.key, counted, {
        contentType: spec.contentType || 'application/octet-stream',
        contentDisposition: spec.contentDisposition,
        onProgress: (loaded) => {
          entry.status = {
            state: 'preparing',
            loaded: Math.min(loaded, spec.size),
            total: spec.size,
          }
        },
      })
      if (source.verify) await source.verify()
      if (bytesRead !== spec.size) {
        await this.store.remove(entry.key).catch(() => {})
        entry.finishedAt = this.now()
        entry.status = {
          state: 'failed',
          error: 'internal_error',
          message: 'Download was interrupted',
        }
        return
      }
      const url = this.store.presignGet(entry.key, GET_URL_SECONDS, spec.contentDisposition)
      entry.expiresAt = this.now() + TICKET_TTL_MS
      entry.status = { state: 'ready', name: spec.name, url }
    } catch (error) {
      try {
        source?.abort?.()
      } catch {
        // Ignore secondary cleanup errors on the aborted source.
      }
      await this.store.remove(entry.key).catch(() => {})
      entry.finishedAt = this.now()
      entry.status = { state: 'failed', ...this.describeFailure(error) }
    }
  }

  private prune(): void {
    const now = this.now()
    for (const [ticket, entry] of this.tickets) {
      if (entry.status.state === 'preparing') continue
      if (entry.status.state === 'failed') {
        if (now - (entry.finishedAt ?? 0) > FAILED_TTL_MS) this.tickets.delete(ticket)
        continue
      }
      if (now > entry.expiresAt) {
        this.tickets.delete(ticket)
        // The bucket's lifecycle rule is the backstop if this delete fails or the server restarts.
        void this.store.remove(entry.key).catch(() => {})
      }
    }
  }
}
