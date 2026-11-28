/** Normalized server operational status from the status API. */
export type ServerStatusValue =
  'online' | 'degraded' | 'offline' | 'maintenance' | 'unknown' | 'unavailable'

/** How the game is started: `vr` adds `--xr-mode on` (ADR 0052). */
export interface LaunchOptions {
  vr: boolean
}

/** Server status and player count returned to the renderer. */
export interface GameStatusResult {
  status: ServerStatusValue
  statusLabel: string
  players: number
  available: boolean
  /** False when the status page did not answer (rate limit, error, timeout): the status is not known. */
  reached: boolean
}
