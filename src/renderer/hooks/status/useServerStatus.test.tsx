import { createElement, type ReactNode } from 'react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { QueryClientProvider, type QueryClient } from '@tanstack/react-query'
import { act, renderHook, waitFor, type RenderHookResult } from '@testing-library/react'
import type { Env } from '@shared/types/env'
import type { UniverseStatusResult, ServerStatusValue } from '@shared/types/game'
import { createQueryClient } from '@lib/queryClient'
import { statusKeys, statusRefetchMs } from '@lib/statusQueries'
import { useAvailabilityStore } from '@stores/availability'
import { useGameStore } from '@stores/game'
import { useServerStatus, type ServerStatus } from './useServerStatus'

const savedAvailability = useAvailabilityStore.getState()
const savedGame = useGameStore.getState()
let client: QueryClient

/** Provides the test's query client. */
function wrapper({ children }: { children: ReactNode }): React.JSX.Element {
  return createElement(QueryClientProvider, { client }, children)
}

/** What main answers for the status page. */
function answer(status: ServerStatusValue, reached = true): UniverseStatusResult {
  return {
    components: {
      game: status,
      auth: 'online',
      services: 'degraded',
      voice: 'online',
      chat: 'online'
    },
    players: 3,
    reached
  }
}

/** Renders the hook for `env`, in the test's query client. */
function renderStatus(env: Env = 'universe-testing'): RenderHookResult<ServerStatus, { env: Env }> {
  return renderHook((props: { env: Env }) => useServerStatus(props.env), {
    wrapper,
    initialProps: { env }
  })
}

beforeEach(() => {
  client = createQueryClient()
  act(() =>
    useAvailabilityStore.setState({ available: { universe: true, 'universe-testing': true } })
  )
})

afterEach(() => {
  client.clear()
  act(() => {
    useAvailabilityStore.setState(savedAvailability, true)
    useGameStore.setState(savedGame, true)
  })
})

describe('useServerStatus', () => {
  it('is unknown until the status page answers, then gives its status and players', async () => {
    vi.mocked(window.api.getUniverseStatus).mockResolvedValue(answer('online'))
    const { result } = renderStatus()
    expect(result.current.status).toBe('unknown')
    await waitFor(() =>
      expect(result.current).toMatchObject({
        status: 'online',
        players: 3,
        components: { services: 'degraded' }
      })
    )
  })

  it('reuses a recent answer when switching universes back and forth', async () => {
    vi.mocked(window.api.getUniverseStatus).mockResolvedValue(answer('online'))
    const { result, rerender } = renderStatus()
    await waitFor(() => expect(result.current.status).toBe('online'))

    rerender({ env: 'universe' })
    await waitFor(() => expect(window.api.getUniverseStatus).toHaveBeenCalledWith('universe'))
    rerender({ env: 'universe-testing' })

    expect(result.current.status).toBe('online')
    expect(
      vi
        .mocked(window.api.getUniverseStatus)
        .mock.calls.filter(([env]) => env === 'universe-testing')
    ).toHaveLength(1)
  })

  it('keeps the last status when the status page does not answer', async () => {
    vi.mocked(window.api.getUniverseStatus).mockResolvedValue(answer('online'))
    const { result } = renderStatus()
    await waitFor(() => expect(result.current.status).toBe('online'))

    vi.mocked(window.api.getUniverseStatus).mockResolvedValue(answer('unknown', false))
    await act(() => client.refetchQueries({ queryKey: statusKeys.universe('universe-testing') }))

    await waitFor(() =>
      expect(client.getQueryState(statusKeys.universe('universe-testing'))?.status).toBe('error')
    )
    expect(result.current.status).toBe('online')
  })

  it('reads the status again at each poll, except while the game runs', async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true })
    try {
      vi.mocked(window.api.getUniverseStatus).mockResolvedValue(answer('online'))
      renderStatus()
      await waitFor(() => expect(window.api.getUniverseStatus).toHaveBeenCalledTimes(1))

      await act(() => vi.advanceTimersByTimeAsync(statusRefetchMs()))
      expect(window.api.getUniverseStatus).toHaveBeenCalledTimes(2)

      act(() => useGameStore.setState({ gameRunning: true }))
      await act(() => vi.advanceTimersByTimeAsync(statusRefetchMs() * 3))
      expect(window.api.getUniverseStatus).toHaveBeenCalledTimes(2)
    } finally {
      vi.useRealTimers()
    }
  })

  it('reads nothing while the universe is unavailable', () => {
    act(() =>
      useAvailabilityStore.setState({ available: { universe: true, 'universe-testing': false } })
    )
    const { result } = renderStatus()
    expect(result.current.status).toBe('unknown')
    expect(window.api.getUniverseStatus).not.toHaveBeenCalled()
  })
})
