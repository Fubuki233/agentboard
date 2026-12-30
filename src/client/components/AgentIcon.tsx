/**
 * AgentIcon - displays an icon based on agent type or command
 * Uses brand logos for Claude (Anthropic), Codex (OpenAI), Antigravity, DeepSeek, Gemini, and Pi;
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

const DEEPSEEK_PATH =
  'M48.8354 10.0479C48.3232 9.79199 48.1025 10.2798 47.8032 10.5278C47.7007 10.6079 47.6143 10.7119 47.5273 10.8076C46.7793 11.624 45.9048 12.1597 44.7622 12.0957C43.0923 12 41.666 12.5356 40.4058 13.8398C40.1377 12.2319 39.2476 11.272 37.8926 10.6558C37.1836 10.3359 36.4668 10.0156 35.9702 9.31982C35.6235 8.82373 35.5293 8.27197 35.356 7.72754C35.2456 7.3999 35.1353 7.06396 34.7651 7.00781C34.3633 6.94385 34.2056 7.2876 34.0479 7.57568C33.418 8.75195 33.1733 10.0479 33.1973 11.3599C33.2524 14.312 34.4736 16.6641 36.8999 18.3359C37.1758 18.5278 37.2466 18.7197 37.1597 19C36.9946 19.5757 36.7974 20.1357 36.624 20.7119C36.5137 21.0801 36.3486 21.1597 35.9624 21C34.6309 20.4321 33.481 19.5918 32.4644 18.5757C30.7393 16.8721 29.1792 14.9917 27.2334 13.52C26.7764 13.1758 26.3193 12.856 25.8467 12.5518C23.8618 10.584 26.1069 8.96777 26.627 8.77588C27.1704 8.57568 26.8159 7.8877 25.0591 7.896C23.3022 7.90381 21.6953 8.50391 19.647 9.30371C19.3477 9.42383 19.0322 9.51172 18.7095 9.58398C16.8501 9.22363 14.9199 9.14355 12.9033 9.37598C9.10596 9.80762 6.07275 11.6396 3.84326 14.7681C1.16455 18.5278 0.53418 22.7998 1.30664 27.2559C2.11768 31.9521 4.46582 35.8398 8.07373 38.8799C11.8159 42.0322 16.1255 43.5762 21.041 43.2803C24.0269 43.104 27.3516 42.6963 31.1016 39.4561C32.0469 39.936 33.0396 40.1279 34.686 40.272C35.9546 40.3921 37.1758 40.208 38.1211 40.0078C39.6021 39.688 39.4995 38.2881 38.9639 38.0322C34.623 35.9678 35.5762 36.8081 34.71 36.1279C36.9155 33.4639 40.2402 30.6958 41.54 21.728C41.6426 21.0161 41.5557 20.5679 41.54 19.9917C41.5322 19.6396 41.6108 19.5039 42.0049 19.4639C43.0923 19.3359 44.1479 19.0317 45.1167 18.4878C47.9292 16.9199 49.064 14.3438 49.3315 11.2559C49.3711 10.7837 49.3237 10.2959 48.8354 10.0479ZM24.3262 37.8398C20.1196 34.4639 18.0791 33.3521 17.2358 33.3999C16.4482 33.4482 16.5898 34.3682 16.7632 34.9678C16.9443 35.5601 17.1812 35.9683 17.5117 36.4878C17.7402 36.832 17.8979 37.3442 17.2832 37.728C15.9282 38.584 13.5728 37.4399 13.4624 37.3838C10.7207 35.7358 8.42822 33.5601 6.81348 30.584C5.25342 27.7197 4.34766 24.6479 4.19775 21.3677C4.1582 20.5757 4.38672 20.2959 5.15869 20.1519C6.17529 19.96 7.22314 19.9199 8.23926 20.0718C12.5327 20.7119 16.1885 22.6719 19.2529 25.7759C21.002 27.5439 22.3252 29.6558 23.6885 31.7202C25.1377 33.9121 26.6978 36 28.6831 37.7119C29.3843 38.312 29.9434 38.7681 30.479 39.104C28.8643 39.2881 26.1699 39.3281 24.3262 37.8398ZM26.3433 24.6001C26.3433 24.248 26.6191 23.9678 26.9658 23.9678C27.0444 23.9678 27.1152 23.9839 27.1782 24.0078C27.2651 24.04 27.3438 24.0879 27.4067 24.1602C27.5171 24.272 27.5801 24.4321 27.5801 24.6001C27.5801 24.9521 27.3042 25.2319 26.9575 25.2319C26.6108 25.2319 26.3433 24.9521 26.3433 24.6001ZM32.6064 27.8799C32.2046 28.0479 31.8027 28.1919 31.4165 28.208C30.8179 28.2397 30.1641 27.9922 29.8096 27.688C29.2583 27.2158 28.8643 26.9521 28.6987 26.1279C28.6279 25.7759 28.6675 25.2319 28.7305 24.9199C28.8721 24.248 28.7144 23.8159 28.2495 23.4238C27.8716 23.104 27.3911 23.0161 26.8633 23.0161C26.666 23.0161 26.4849 22.9277 26.3511 22.856C26.1304 22.7441 25.9492 22.4639 26.1226 22.1201C26.1777 22.0078 26.4458 21.7358 26.5088 21.688C27.2256 21.272 28.0527 21.4077 28.8169 21.7197C29.5259 22.0161 30.0615 22.5601 30.834 23.3281C31.6216 24.2559 31.7632 24.5117 32.2124 25.208C32.5669 25.752 32.8901 26.312 33.1104 26.9521C33.2446 27.3521 33.0713 27.6802 32.6064 27.8799Z'

function DeepSeekIcon({ className, colorful }: BrandIconProps) {
  const gradId = useSafeSvgId('ab-deepseek')
  // Official DeepSeek whale mark (from @deepseek-ai/dsh-web-frontend favicon.svg)
  return (
    <svg
      viewBox="0 0 50 50"
      fill={colorful ? `url(#${gradId})` : 'currentColor'}
      className={className}
      aria-label="DeepSeek"
      data-colorful={colorful ? 'true' : undefined}
    >
      {colorful && (
        <defs>
          <linearGradient id={gradId} x1="1" y1="7" x2="49" y2="43" gradientUnits="userSpaceOnUse">
            <stop offset="0%" stopColor="#60A5FA" />
            <stop offset="50%" stopColor="#4D6BFE" />
            <stop offset="100%" stopColor="#3B5BFF" />
          </linearGradient>
        </defs>
      )}
      <path d={DEEPSEEK_PATH} fillRule="nonzero" />
    </svg>
  )
}

type IconComponent = (props: BrandIconProps) => JSX.Element

/** Prefix patterns mapped to icons - order matters, first match wins */
const iconPrefixes: [string, IconComponent][] = [
  ['claude', AnthropicIcon],
  ['codex', OpenAIIcon],
  ['agy', AgyIcon],
  ['dsh', DeepSeekIcon],
  ['deepseek', DeepSeekIcon],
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
