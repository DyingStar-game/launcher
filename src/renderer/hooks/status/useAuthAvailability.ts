import type { Env } from '@shared/types/env'
import { isOut } from '@lib/universeStatus'
import { useUniverseStatus } from './useUniverseStatus'

/**
 * Whether an environment's sign-in server is up (ADR 0043, 0055). True until the status page says
 * it is out: an unanswered read does not block sign-in.
 */
export function useAuthAvailability(env: Env): boolean {
  const status = useUniverseStatus(env)
  return !status || !isOut(status.components.auth)
}
