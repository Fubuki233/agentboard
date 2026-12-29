/**
 * Shimmer.tsx - text with a light sweep, used for "agent is working" hints.
 * Vendored from Vercel AI Elements (registry.ai-sdk.dev/shimmer.json, shadcn-style
 * copy-in component). Local changes: project `cn` import, and colors read the
 * theme variables (muted base, primary sweep) instead of shadcn tokens. The sweep
 * moves by `transform` instead of `backgroundPosition`: motion hands only the former to
 * the compositor, while the latter styled and painted the chat again on every frame,
 * for as long as an agent worked.
 */
import { motion } from 'motion/react'
import { type CSSProperties, type ElementType, memo, useMemo } from 'react'
import { cn } from '../../utils/cn'

export type TextShimmerProps = {
  children: string
  as?: ElementType
  className?: string
  duration?: number
  spread?: number
}

const ShimmerComponent = ({
  children,
  as: Component = 'p',
  className,
  duration = 2,
  spread = 2,
}: TextShimmerProps) => {
  const dynamicSpread = useMemo(() => (children?.length ?? 0) * spread, [children, spread])
  const transition = { repeat: Number.POSITIVE_INFINITY, duration, ease: 'linear' as const }

  return (
    <Component className={cn('relative inline-block text-secondary', className)}>
      {children}
      {/* A soft-edged window slides over the text. The bright copy inside moves the other
          way by the same amount, so it stays exactly on top of the text. */}
      <motion.span
        aria-hidden="true"
        animate={{ transform: ['translateX(-75%)', 'translateX(75%)'] }}
        className="pointer-events-none absolute inset-0 select-none overflow-hidden motion-reduce:hidden [mask-image:linear-gradient(90deg,#0000_calc(50%-var(--spread)),#000,#0000_calc(50%+var(--spread)))]"
        style={{ '--spread': `${dynamicSpread}px` } as CSSProperties}
        transition={transition}
      >
        <motion.span
          animate={{ transform: ['translateX(75%)', 'translateX(-75%)'] }}
          className="block whitespace-nowrap text-primary"
          transition={transition}
        >
          {children}
        </motion.span>
      </motion.span>
    </Component>
  )
}

export const Shimmer = memo(ShimmerComponent)
