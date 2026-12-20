/**
 * AgentIcon - displays an icon based on agent type or command
 * Uses brand logos for Claude (Anthropic), Codex (OpenAI), Antigravity, Gemini, and Pi;
 * supports an optional `colorful` mode for prominent hero displays.
 */
import { useId } from 'react'
import { TerminalIcon } from '@untitledui-icons/react/line'
import type { AgentType } from '@shared/types'

interface AgentIconProps {
  agentType?: AgentType
  command?: string
  className?: string
  colorful?: boolean
}

interface BrandIconProps {
  className?: string
  colorful?: boolean
}

function useSafeSvgId(prefix: string): string {
  const raw = useId()
  return `${prefix}-${raw.replace(/[^a-zA-Z0-9_-]/g, '')}`
}

function AnthropicIcon({ className, colorful }: BrandIconProps) {
  const gradId = useSafeSvgId('ab-anthropic')
  // Original viewBox is 92.2x65 (wide). Center it in a square viewBox for consistent sizing.
  // Add padding: (92.2 - 65) / 2 = 13.6 on top/bottom to make it 92.2x92.2
  return (
    <svg
      viewBox="0 0 92.2 92.2"
      fill={colorful ? `url(#${gradId})` : 'currentColor'}
      className={className}
      aria-label="Anthropic"
      data-colorful={colorful ? 'true' : undefined}
    >
      {colorful && (
        <defs>
          <linearGradient id={gradId} x1="0" y1="13.6" x2="92.2" y2="78.6" gradientUnits="userSpaceOnUse">
            <stop offset="0%" stopColor="#F29F74" />
            <stop offset="50%" stopColor="#D97757" />
            <stop offset="100%" stopColor="#C15F3C" />
          </linearGradient>
        </defs>
      )}
      <path
        d="M66.5,0H52.4l25.7,65h14.1L66.5,0z M25.7,0L0,65h14.4l5.3-13.6h26.9L51.8,65h14.4L40.5,0C40.5,0,25.7,0,25.7,0z M24.3,39.3l8.8-22.8l8.8,22.8H24.3z"
        transform="translate(0, 13.6)"
      />
    </svg>
  )
}

function OpenAIIcon({ className, colorful }: BrandIconProps) {
  const gradId = useSafeSvgId('ab-openai')
  // Original path extends to edges of 24x24 viewBox causing clipping.
  // Expand viewBox and translate path to add padding.
  return (
    <svg
      viewBox="-1 -1 26 26"
      fill={colorful ? `url(#${gradId})` : 'currentColor'}
      className={className}
      aria-label="OpenAI"
      data-colorful={colorful ? 'true' : undefined}
    >
      {colorful && (
        <defs>
          <linearGradient id={gradId} x1="0" y1="0" x2="24" y2="24" gradientUnits="userSpaceOnUse">
            <stop offset="0%" stopColor="#34D399" />
            <stop offset="52%" stopColor="#10A37F" />
            <stop offset="100%" stopColor="#38BDF8" />
          </linearGradient>
        </defs>
      )}
      <path d="M22.2819 9.8211a5.9847 5.9847 0 0 0-.5157-4.9108 6.0462 6.0462 0 0 0-6.5098-2.9A6.0651 6.0651 0 0 0 4.9807 4.1818a5.9847 5.9847 0 0 0-3.9977 2.9 6.0462 6.0462 0 0 0 .7427 7.0966 5.98 5.98 0 0 0 .511 4.9107 6.051 6.051 0 0 0 6.5146 2.9001A5.9847 5.9847 0 0 0 13.2599 24a6.0557 6.0557 0 0 0 5.7718-4.2058 5.9894 5.9894 0 0 0 3.9977-2.9001 6.0557 6.0557 0 0 0-.7475-7.0729zm-9.022 12.6081a4.4755 4.4755 0 0 1-2.8764-1.0408l.1419-.0804 4.7783-2.7582a.7948.7948 0 0 0 .3927-.6813v-6.7369l2.02 1.1686a.071.071 0 0 1 .038.052v5.5826a4.504 4.504 0 0 1-4.4945 4.4944zm-9.6607-4.1254a4.4708 4.4708 0 0 1-.5346-3.0137l.142.0852 4.783 2.7582a.7712.7712 0 0 0 .7806 0l5.8428-3.3685v2.3324a.0804.0804 0 0 1-.0332.0615L9.74 19.9502a4.4992 4.4992 0 0 1-6.1408-1.6464zM2.3408 7.8956a4.485 4.485 0 0 1 2.3655-1.9728V11.6a.7664.7664 0 0 0 .3879.6765l5.8144 3.3543-2.0201 1.1685a.0757.0757 0 0 1-.071 0l-4.8303-2.7865A4.504 4.504 0 0 1 2.3408 7.872zm16.5963 3.8558L13.1038 8.364 15.1192 7.2a.0757.0757 0 0 1 .071 0l4.8303 2.7913a4.4944 4.4944 0 0 1-.6765 8.1042v-5.6772a.79.79 0 0 0-.407-.667zm2.0107-3.0231l-.142-.0852-4.7735-2.7818a.7759.7759 0 0 0-.7854 0L9.409 9.2297V6.8974a.0662.0662 0 0 1 .0284-.0615l4.8303-2.7866a4.4992 4.4992 0 0 1 6.6802 4.66zM8.3065 12.863l-2.02-1.1638a.0804.0804 0 0 1-.038-.0567V6.0742a4.4992 4.4992 0 0 1 7.3757-3.4537l-.142.0805L8.704 5.459a.7948.7948 0 0 0-.3927.6813zm1.0976-2.3654l2.602-1.4998 2.6069 1.4998v2.9994l-2.5974 1.4997-2.6067-1.4997Z" />
    </svg>
  )
}

function PiIcon({ className, colorful }: BrandIconProps) {
  const gradId = useSafeSvgId('ab-pi')
  // Greek letter pi (π) from Wikimedia Commons
  return (
    <svg
      viewBox="0 0 588.42 568.88"
      fill={colorful ? `url(#${gradId})` : 'currentColor'}
      className={className}
      aria-label="Pi"
      data-colorful={colorful ? 'true' : undefined}
    >
      {colorful && (
        <defs>
          <linearGradient id={gradId} x1="10" y1="10" x2="578" y2="558" gradientUnits="userSpaceOnUse">
            <stop offset="0%" stopColor="#A78BFA" />
            <stop offset="50%" stopColor="#6366F1" />
            <stop offset="100%" stopColor="#38BDF8" />
          </linearGradient>
        </defs>
      )}
      <path d="M 10.499686,177.03840 L 31.174931,178.56990 C 52.615925,154.32116 61.039171,82.595924 187.38789,96.634671 C 182.79339,403.95560 48.021426,436.37234 56.444675,499.41907 C 59.507674,535.15406 87.840417,557.10556 118.47041,558.38181 C 215.21014,555.06356 210.87089,424.63084 240.99038,95.868921 L 365.80760,95.868921 C 359.17110,211.75239 341.04836,327.63586 339.00636,441.22208 C 340.53786,516.77606 386.48285,557.10556 446.97708,557.61606 C 546.52456,560.93431 577.92030,444.79558 577.92030,395.27709 L 556.47931,395.27710 C 554.43731,436.11709 534.78306,465.47083 492.92207,467.25758 C 378.82535,468.78908 441.61683,266.63113 442.38258,97.400421 L 577.92030,98.166171 L 577.15455,11.636437 C 13.807491,8.9075799 85.312284,-2.1366151 10.499686,177.03840 z" />
    </svg>
  )
}

const AGY_PATH =
  'M21.751 22.607c1.34 1.005 3.35.335 1.508-1.508C17.73 15.74 18.904 1 12.037 1 5.17 1 6.342 15.74.815 21.1c-2.01 2.009.167 2.511 1.507 1.506 5.192-3.517 4.857-9.714 9.715-9.714 4.857 0 4.522 6.197 9.714 9.715z'

function AgyIcon({ className, colorful }: BrandIconProps) {
  const uid = useSafeSvgId('ab-agy')
  // Official Google Antigravity logo mark
  if (!colorful) {
    return (
      <svg
        viewBox="0 0 24 24"
        fill="currentColor"
        fillRule="evenodd"
        className={className}
        aria-label="Antigravity"
      >
        <path d={AGY_PATH} />
      </svg>
    )
  }

  return (
    <svg
      viewBox="0 0 24 24"
      fill="none"
      className={className}
      aria-label="Antigravity"
      data-colorful="true"
    >
      <defs>
        <clipPath id={`${uid}-clip`}>
          <path d={AGY_PATH} fillRule="evenodd" />
        </clipPath>
        <linearGradient id={`${uid}-base`} x1="2" y1="22" x2="22" y2="2" gradientUnits="userSpaceOnUse">
          <stop offset="0%" stopColor="#34A853" />
          <stop offset="48%" stopColor="#4285F4" />
          <stop offset="100%" stopColor="#669DF6" />
        </linearGradient>
        <radialGradient id={`${uid}-red`} cx="11" cy="2.5" r="12" gradientUnits="userSpaceOnUse">
          <stop offset="0%" stopColor="#EA4335" stopOpacity="1" />
          <stop offset="55%" stopColor="#EA4335" stopOpacity="0.82" />
          <stop offset="100%" stopColor="#EA4335" stopOpacity="0" />
        </radialGradient>
        <radialGradient id={`${uid}-yellow`} cx="2.5" cy="18.5" r="11.5" gradientUnits="userSpaceOnUse">
          <stop offset="0%" stopColor="#FBBC04" stopOpacity="1" />
          <stop offset="52%" stopColor="#FBBC04" stopOpacity="0.86" />
          <stop offset="100%" stopColor="#FBBC04" stopOpacity="0" />
        </radialGradient>
        <radialGradient id={`${uid}-green`} cx="10" cy="21" r="9.5" gradientUnits="userSpaceOnUse">
          <stop offset="0%" stopColor="#34A853" stopOpacity="0.95" />
          <stop offset="60%" stopColor="#34A853" stopOpacity="0.55" />
          <stop offset="100%" stopColor="#34A853" stopOpacity="0" />
        </radialGradient>
        <radialGradient id={`${uid}-blue`} cx="21" cy="18" r="12" gradientUnits="userSpaceOnUse">
          <stop offset="0%" stopColor="#4285F4" stopOpacity="1" />
          <stop offset="62%" stopColor="#4285F4" stopOpacity="0.72" />
          <stop offset="100%" stopColor="#4285F4" stopOpacity="0" />
        </radialGradient>
      </defs>
      <g clipPath={`url(#${uid}-clip)`}>
        <rect x="0" y="0" width="24" height="24" fill={`url(#${uid}-base)`} />
        <rect x="0" y="0" width="24" height="24" fill={`url(#${uid}-red)`} />
        <rect x="0" y="0" width="24" height="24" fill={`url(#${uid}-yellow)`} />
        <rect x="0" y="0" width="24" height="24" fill={`url(#${uid}-green)`} />
        <rect x="0" y="0" width="24" height="24" fill={`url(#${uid}-blue)`} />
      </g>
    </svg>
  )
}

const GEMINI_SPARKLE_PATH =
  'M12 2c.6 5.2 4.8 9.4 10 10-5.2.6-9.4 4.8-10 10-.6-5.2-4.8-9.4-10-10 5.2-.6 9.4-4.8 10-10Z'

export function GeminiSparkleIcon({ className }: { className?: string }) {
  const uid = useSafeSvgId('ab-gemini')
  return (
    <svg
      viewBox="0 0 24 24"
      fill="none"
      className={className}
      aria-label="Gemini"
      data-colorful="true"
    >
      <defs>
        <clipPath id={`${uid}-clip`}>
          <path d={GEMINI_SPARKLE_PATH} />
        </clipPath>
        <radialGradient id={`${uid}-red`} cx="12" cy="3" r="11" gradientUnits="userSpaceOnUse">
          <stop offset="0%" stopColor="#EA4335" stopOpacity="1" />
          <stop offset="58%" stopColor="#EA4335" stopOpacity="0.78" />
          <stop offset="100%" stopColor="#EA4335" stopOpacity="0" />
        </radialGradient>
        <radialGradient id={`${uid}-yellow`} cx="3" cy="12" r="11" gradientUnits="userSpaceOnUse">
          <stop offset="0%" stopColor="#FBBC04" stopOpacity="1" />
          <stop offset="55%" stopColor="#FBBC04" stopOpacity="0.82" />
          <stop offset="100%" stopColor="#FBBC04" stopOpacity="0" />
        </radialGradient>
        <radialGradient id={`${uid}-green`} cx="11" cy="21.5" r="11" gradientUnits="userSpaceOnUse">
          <stop offset="0%" stopColor="#34A853" stopOpacity="1" />
          <stop offset="58%" stopColor="#34A853" stopOpacity="0.75" />
          <stop offset="100%" stopColor="#34A853" stopOpacity="0" />
        </radialGradient>
        <radialGradient id={`${uid}-blue`} cx="21" cy="12" r="12.5" gradientUnits="userSpaceOnUse">
          <stop offset="0%" stopColor="#4285F4" stopOpacity="1" />
          <stop offset="65%" stopColor="#4285F4" stopOpacity="0.82" />
          <stop offset="100%" stopColor="#4285F4" stopOpacity="0" />
        </radialGradient>
      </defs>
      <g clipPath={`url(#${uid}-clip)`}>
        <rect x="0" y="0" width="24" height="24" fill="#4285F4" />
        <rect x="0" y="0" width="24" height="24" fill={`url(#${uid}-red)`} />
        <rect x="0" y="0" width="24" height="24" fill={`url(#${uid}-yellow)`} />
        <rect x="0" y="0" width="24" height="24" fill={`url(#${uid}-green)`} />
        <rect x="0" y="0" width="24" height="24" fill={`url(#${uid}-blue)`} />
      </g>
    </svg>
  )
}

type IconComponent = (props: BrandIconProps) => JSX.Element

/** Prefix patterns mapped to icons - order matters, first match wins */
const iconPrefixes: [string, IconComponent][] = [
  ['claude', AnthropicIcon],
  ['codex', OpenAIIcon],
  ['agy', AgyIcon],
  ['gemini', GeminiSparkleIcon],
  ['pi', PiIcon],
]

export default function AgentIcon({
  agentType,
  command,
  className = '',
  colorful = false,
}: AgentIconProps) {
  const key = (agentType || command?.split(' ')[0] || '').toLowerCase()

  for (const [prefix, Icon] of iconPrefixes) {
    if (key.startsWith(prefix)) {
      return <Icon className={className} colorful={colorful} />
    }
  }

  return <TerminalIcon className={colorful ? `${className} text-accent`.trim() : className} />
}
