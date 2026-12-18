/** Normalized server operational status from the status API. */
export type ServerStatusValue =
  'online' | 'degraded' | 'offline' | 'maintenance' | 'unknown' | 'unavailable'

/** How the game is started: `vr` adds `--xr-mode on` (ADR 0052). */
export interface LaunchOptions {
  vr: boolean
}

/** What the status page follows for a universe, shown on the home page (ADR 0055). */
export type StatusComponent = 'game' | 'auth' | 'services' | 'voice' | 'chat'

/** A universe's status as the status page gives it. */
export interface UniverseStatusResult {
  components: Record<StatusComponent, ServerStatusValue>
  /** Players online, null when not known (no recent point). */
  players: number | null
  /** False when the status page did not answer (rate limit, error, timeout): nothing is known. */
  reached: boolean
}
