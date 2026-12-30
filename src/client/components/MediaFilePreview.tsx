// MediaFilePreview.tsx - Native HTML5 video and audio preview backed by Byte-Range streaming.
import type { MouseEvent } from 'react'
import { useAppTranslation } from '../i18n/useAppTranslation'

export interface MediaFilePreviewProps {
  kind: 'video' | 'audio'
  src: string
  name: string
  downloadUrl: string
  onDownload: (event: MouseEvent<HTMLAnchorElement>) => void
  onLoad: () => void
  onError: () => void
  mediaError: boolean
}

export default function MediaFilePreview({
  kind,
  src,
  name,
  downloadUrl,
  onDownload,
  onLoad,
  onError,
  mediaError,
}: MediaFilePreviewProps) {
  const { t } = useAppTranslation()

  if (mediaError) {
    return (
      <div
        className="flex h-full min-h-60 flex-col items-center justify-center gap-3 p-6 text-center"
        data-testid="media-preview-error"
      >
        <p className="text-sm text-secondary">{t('files.mediaPlaybackFailed')}</p>
        <a
          className="btn btn-primary"
          href={downloadUrl}
          download={name}
          onClick={onDownload}
        >
          {t('files.download')}
        </a>
      </div>
    )
  }

  if (kind === 'video') {
    return (
      <div className="flex h-full min-h-[60dvh] w-full items-center justify-center bg-black/90 p-2 md:p-4">
        <video
          key={src}
          src={src}
          controls
          playsInline
          preload="metadata"
          aria-label={name}
          data-testid="video-preview-player"
          className="max-h-full max-w-full rounded outline-none"
          onLoadedMetadata={onLoad}
          onCanPlay={onLoad}
          onError={onError}
        />
      </div>
    )
  }

  return (
    <div className="flex h-full min-h-60 w-full flex-col items-center justify-center gap-4 p-6">
      <p className="max-w-full truncate text-sm font-medium text-primary" title={name}>
        {name}
      </p>
      <audio
        key={src}
        src={src}
        controls
        preload="metadata"
        aria-label={name}
        data-testid="audio-preview-player"
        className="w-full max-w-xl"
        onLoadedMetadata={onLoad}
        onCanPlay={onLoad}
        onError={onError}
      />
    </div>
  )
}
