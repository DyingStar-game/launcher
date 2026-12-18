import type { Env } from '@shared/types/env'
import type { ServerStatusValue } from '@shared/types/game'
import { useUniverseStatus, type UniverseStatus } from './useUniverseStatus'

/** A universe's status, with its game server's apart: it decides whether the game can be played. */
export type ServerStatus = UniverseStatus & { status: ServerStatusValue }

const NOTHING_KNOWN: UniverseStatus = {
  components: {
    game: 'unknown',
    auth: 'unknown',
    services: 'unknown',
    voice: 'unknown',
    chat: 'unknown'
  },
  players: null
}

/** Components and players of a universe (ADR 0055), unknown until the status page answers. */
export function useServerStatus(env: Env): ServerStatus {
  const { components, players } = useUniverseStatus(env) ?? NOTHING_KNOWN
  return { components, players, status: components.game }
}
