import { describe, expect, it } from 'vitest'
import type { ServerStatusValue, StatusComponent } from '@shared/types/game'
import { summarizeUniverse } from './universeStatus'

const up: Record<StatusComponent, ServerStatusValue> = {
  game: 'online',
  auth: 'online',
  services: 'online',
  voice: 'online',
  chat: 'online'
}

describe('summarizeUniverse', () => {
  it.each([
    [{}, 'available'],
    [{ game: 'offline' }, 'unavailable'],
    [{ game: 'maintenance' }, 'unavailable'],
    [{ auth: 'offline' }, 'unavailable'],
    [{ auth: 'maintenance' }, 'unavailable'],
    [{ game: 'degraded', auth: 'degraded' }, 'available'],
    // The other components inform, whatever their state
    [{ services: 'offline', voice: 'maintenance', chat: 'offline' }, 'available'],
    [{ services: 'unknown' }, 'available'],
    [{ game: 'unknown' }, 'unknown'],
    [{ game: 'unknown', auth: 'offline' }, 'unavailable']
  ] as const)('%o → %s', (patch, expected) => {
    expect(summarizeUniverse({ ...up, ...patch })).toBe(expected)
  })
})
