// uploadStaging.ts - Object-storage bucket that holds large uploads until the server pulls them.
// Aliyun OSS speaks the S3 protocol, so Bun's built-in S3 client covers presign, read and delete.

export const STAGING_PREFIX = 'agentboard-tmp/'

export interface StagedObject {
  stream: ReadableStream<Uint8Array>
  size: number
}

export interface UploadStagingStore {
  presignPut(key: string, expiresInSeconds: number): string
  open(key: string): Promise<StagedObject | null>
  remove(key: string): Promise<void>
}

type Env = Record<string, string | undefined>

// Returns null unless every setting is present, which leaves uploads on the direct path.
export function createOssStagingStore(env: Env = process.env): UploadStagingStore | null {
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
