import type { ServerStatusValue, StatusComponent } from '@shared/types/game'

/** The components shown for a universe, in display order (ADR 0055). */
export const STATUS_COMPONENTS: readonly StatusComponent[] = [
  'game',
  'auth',
  'services',
  'voice',
  'chat'
]

/** A universe's status in one word. */
export type UniverseSummary = 'available' | 'unavailable' | 'unknown'

/** Whether a component is out: a major outage or a maintenance, not a partial trouble. */
export function isOut(status: ServerStatusValue): boolean {
  return status === 'offline' || status === 'maintenance'
}

/**
 * Sums up a universe: unavailable only when its game or sign-in server is out, the other
 * components just inform (ADR 0055).
 */
export function summarizeUniverse(
  components: Record<StatusComponent, ServerStatusValue>
): UniverseSummary {
  const { game, auth } = components
  if (isOut(game) || isOut(auth)) return 'unavailable'
  return game === 'unknown' || auth === 'unknown' ? 'unknown' : 'available'
}
