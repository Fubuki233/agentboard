/**
 * autoLoginRetry.ts - Backoff for automatic sign-in that failed for a reason
 * other than a wrong password, such as the server restarting during a deploy.
 */
const FIRST_DELAY_MS = 2_000
const MAX_DELAY_MS = 30_000

/** Delay before retry number `attempt` (1-based): 2 s, 4 s, 8 s ... capped at 30 s. */
export function autoLoginRetryDelayMs(attempt: number): number {
  const exponent = Math.max(0, Math.floor(attempt) - 1)
  return Math.min(MAX_DELAY_MS, FIRST_DELAY_MS * 2 ** exponent)
}
