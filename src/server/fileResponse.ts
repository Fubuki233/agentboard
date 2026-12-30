/**
 * fileResponse.ts - Sends local files as files, never as streams. Bun 1.3.14 crashes the
 * whole server now and then while a response streams `Bun.file()`, mostly when the client
 * goes away early, and that cuts off every user. A file given to a response directly is safe.
 */
import type { Context } from 'hono'

/** A file's bytes from start up to end. An empty file would become a 204, which browsers neither save nor show. */
export function fileBody(path: string, start: number, end: number): Blob | string {
  return end > start ? Bun.file(path).slice(start, end) : ''
}

/**
 * Sets headers once the response exists. Hono's own c.header() would copy the response by
 * then, and copying turns a file into a stream, which also forgets the part it was cut to.
 */
export function setResponseHeaders(c: Context, headers: Record<string, string>): void {
  for (const [name, value] of Object.entries(headers)) c.res.headers.set(name, value)
}
