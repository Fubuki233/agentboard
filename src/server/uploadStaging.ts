// uploadStaging.ts - Object-storage bucket that stages large uploads and downloads.
// Aliyun OSS speaks the S3 protocol, so Bun's built-in S3 client covers presign, read, write and delete.

export const STAGING_PREFIX = 'agentboard-tmp/'
const UPLOAD_PART_BYTES = 5 * 1024 * 1024

export interface StagedObject {
  stream: ReadableStream<Uint8Array>
  size: number
}

export interface StagedPutOptions {
  contentType?: string
  contentDisposition?: string
  onProgress?: (loaded: number) => void
}

export interface DownloadStagingStore {
  put(key: string, stream: ReadableStream<Uint8Array>, options?: StagedPutOptions): Promise<void>
  presignGet(key: string, expiresInSeconds: number, contentDisposition?: string): string
  remove(key: string): Promise<void>
}

export interface UploadStagingStore {
  presignPut(key: string, expiresInSeconds: number): string
  open(key: string): Promise<StagedObject | null>
  remove(key: string): Promise<void>
  put?: DownloadStagingStore['put']
  presignGet?: DownloadStagingStore['presignGet']
}

type Env = Record<string, string | undefined>

// Returns null unless every setting is present, which leaves transfers on the direct path.
export function createOssStagingStore(env: Env = process.env): (UploadStagingStore & DownloadStagingStore) | null {
  const endpoint = env.AGENTBOARD_OSS_ENDPOINT?.trim()
  const region = env.AGENTBOARD_OSS_REGION?.trim()
  const bucket = env.AGENTBOARD_OSS_BUCKET?.trim()
  const accessKeyId = env.AGENTBOARD_OSS_ACCESS_KEY_ID?.trim()
  const secretAccessKey = env.AGENTBOARD_OSS_ACCESS_KEY_SECRET?.trim()
  if (!endpoint || !region || !bucket || !accessKeyId || !secretAccessKey) return null

  // OSS only accepts virtual-hosted requests, and Bun expects the bucket in the
  // endpoint host for that style: https://<bucket>.oss-<region>.aliyuncs.com
  const url = new URL(endpoint)
  if (!url.hostname.startsWith(`${bucket}.`)) url.hostname = `${bucket}.${url.hostname}`
  const client = new Bun.S3Client({
    endpoint: url.origin,
    region,
    bucket,
    accessKeyId,
    secretAccessKey,
    virtualHostedStyle: true,
  })

  return {
    presignPut: (key, expiresInSeconds) => client.presign(key, { method: 'PUT', expiresIn: expiresInSeconds }),
    presignGet: (key, expiresInSeconds, contentDisposition) =>
      client.presign(key, {
        method: 'GET',
        expiresIn: expiresInSeconds,
        ...(contentDisposition ? { contentDisposition } : {}),
      }),
    async put(key, stream, options) {
      const writer = client.file(key).writer({
        partSize: UPLOAD_PART_BYTES,
        type: options?.contentType || 'application/octet-stream',
        contentDisposition: options?.contentDisposition,
      })
      const reader = stream.getReader()
      let buffered = 0
      let uploaded = 0
      try {
        for (;;) {
          const { done, value } = await reader.read()
          if (done) break
          if (!value || value.byteLength === 0) continue
          writer.write(value)
          buffered += value.byteLength
          if (buffered >= UPLOAD_PART_BYTES) {
            await writer.flush()
            uploaded += buffered
            buffered = 0
            options?.onProgress?.(uploaded)
          }
        }
        await writer.end()
        if (buffered > 0) {
          uploaded += buffered
          options?.onProgress?.(uploaded)
        }
      } catch (error) {
        await reader.cancel().catch(() => {})
        try {
          await writer.end()
        } catch {
          // Ignore secondary close failure after upload error.
        }
        await client.file(key).delete().catch(() => {})
        throw error
      } finally {
        reader.releaseLock()
      }
    },
    async open(key) {
      const file = client.file(key)
      try {
        const { size } = await file.stat()
        return { stream: file.stream(), size }
      } catch (error) {
        if ((error as { code?: string }).code === 'NoSuchKey') return null
        throw error
      }
    },
    async remove(key) {
      await client.file(key).delete()
    },
  }
}
