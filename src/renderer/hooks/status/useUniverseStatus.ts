import { useQuery } from '@tanstack/react-query'
import type { Env } from '@shared/types/env'
import type { UniverseStatusResult } from '@shared/types/game'
import { useAccountStore } from '@stores/account'
import { useAvailabilityStore } from '@stores/availability'
import { useGameStore } from '@stores/game'
import { STATUS_STALE_MS, StatusUnreadError, statusKeys, statusRefetchMs } from '@lib/statusQueries'
import { isOut } from '@lib/universeStatus'

/** A universe's components and players, as the status page last gave them. */
export type UniverseStatus = Pick<UniverseStatusResult, 'components' | 'players'>

/**
 * Status of a universe (ADR 0025, 0055), undefined until the status page answers: read while the
 * universe is available, reused for 30 s, read again at each poll while the game is not running
 * (ADR 0045), and kept when the status page does not answer. When the sign-in server comes back
 * up, the session kept on disk is restored, once per read (ADR 0043).
 */
export function useUniverseStatus(env: Env): UniverseStatus | undefined {
  const available = useAvailabilityStore((s) => s.available[env])
  const gameRunning = useGameStore((s) => s.gameRunning)
  const { data } = useQuery({
    queryKey: statusKeys.universe(env),
    queryFn: async ({ client, queryKey }): Promise<UniverseStatus> => {
      const { components, players, reached } = await window.api.getUniverseStatus(env)
      if (!reached) throw new StatusUnreadError(env)
      const before = client.getQueryData<UniverseStatus>(queryKey)
      const signInBack = before && isOut(before.components.auth) && !isOut(components.auth)
      if (signInBack && useAccountStore.getState().data[env].status !== 'connected') {
        void useAccountStore.getState().restoreSession(env)
      }
      return { components, players }
    },
    enabled: available,
    staleTime: STATUS_STALE_MS,
    // Nobody looks at the launcher while playing (ADR 0045)
    refetchInterval: gameRunning ? false : statusRefetchMs()
  })
  return data
}
