import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { Env } from '@shared/types/env'
import type { UniverseStatusResult } from '@shared/types/game'

const handlers = vi.hoisted(() => new Map<string, (event: unknown, env?: Env) => unknown>())
vi.mock('electron', () => ({
  ipcMain: {
    removeHandler: (channel: string) => handlers.delete(channel),
    handle: (channel: string, handler: (event: unknown, env?: Env) => unknown) =>
      handlers.set(channel, handler)
  }
}))
const release = vi.hoisted(() => ({ read: vi.fn() }))
vi.mock('./gameRelease', () => ({ readGameRelease: release.read }))
vi.mock('../config/api', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../config/api')>()),
  getApiBase: (env: Env) => (env === 'universe' ? null : 'https://api.example'),
  getStatusBase: () => 'https://status.example',
  getGameReleasesRepo: (env: Env) => (env === 'universe' ? 'https://github.com/o/r' : null)
}))

const fetchMock = vi.fn<(url: string) => Promise<Response>>()
const NOW = '2026-12-18T22:45:00Z'
let components: { id: number; value: number }[]
let points: { id: number; value: number; created: string }[]
let statusPageUp: boolean

/** Reads a universe's status as the renderer does. */
const read = async (env: Env): Promise<UniverseStatusResult> =>
  (await handlers.get('game:get-status')!(null, env)) as UniverseStatusResult

beforeEach(async () => {
  vi.resetModules()
  vi.spyOn(console, 'warn').mockImplementation(() => {})
  vi.stubGlobal('fetch', fetchMock)
  statusPageUp = true
  components = [10, 5, 12, 11, 13, 14, 3, 4, 6, 7, 8, 9].map((id) => ({ id, value: 1 }))
  points = [{ id: 7, value: 12, created: '2026-12-18 22:43:00' }]
  release.read.mockResolvedValue(null)
  fetchMock.mockImplementation(async (url) => {
    if (!url.startsWith('https://status.example')) return new Response('', { status: 500 })
    if (!statusPageUp) return new Response('', { status: 429 })
    const data = url.includes('/metrics/')
      ? points.map(({ id, value, created }) => ({
          attributes: { id, value, created: { string: created } }
        }))
      : components.map(({ id, value }) => ({ attributes: { id, status: { value } } }))
    return Response.json({ data }, { headers: { Date: new Date(NOW).toUTCString() } })
  })
  const { registerGameStatusHandlers } = await import('./gameStatus')
  registerGameStatusHandlers()
})

afterEach(() => {
  vi.unstubAllGlobals()
  vi.restoreAllMocks()
  fetchMock.mockReset()
})

describe('game:get-status (ADR 0055)', () => {
  it("gives each universe its own components and players, the team's left out", async () => {
    const set = (id: number, value: number): void => {
      components.find((component) => component.id === id)!.value = value
    }
    set(10, 4) // Universe's game server
    set(12, 3)
    set(14, 4) // Administration
    set(4, 6) // Testing's sign-in
    expect(await read('universe')).toEqual({
      components: {
        game: 'offline',
        auth: 'online',
        services: 'degraded',
        voice: 'online',
        chat: 'online'
      },
      players: 12,
      reached: true
    })
    expect((await read('universe-testing')).components).toMatchObject({
      game: 'online',
      auth: 'maintenance'
    })
    const urls = fetchMock.mock.calls.map(([url]) => url)
    expect(urls.filter((url) => url.includes('/api/components'))).toHaveLength(1)
    expect(urls.filter((url) => url.includes('/metrics/')).map((url) => url.split('?')[0])).toEqual(
      ['https://status.example/api/metrics/1/points', 'https://status.example/api/metrics/2/points']
    )
  })

  it('does not take an old point for the players online', async () => {
    points = [{ id: 2, value: 18, created: '2026-05-10 15:19:00' }]
    expect((await read('universe')).players).toBeNull()
    points = []
    expect((await read('universe')).players).toBeNull()
  })

  it('says when the status page did not answer, and asks it again at once', async () => {
    statusPageUp = false
    expect(await read('universe')).toMatchObject({ reached: false, players: null })
    statusPageUp = true
    expect((await read('universe')).reached).toBe(true)
  })
})

describe('env:check-availability (ADR 0053)', () => {
  const check = (): unknown => handlers.get('env:check-availability')!(null)

  it('opens Universe when the status page or GitHub answers', async () => {
    expect(await check()).toEqual({ universe: true, 'universe-testing': false })
    vi.resetModules()
    const { registerGameStatusHandlers } = await import('./gameStatus')
    registerGameStatusHandlers()
    statusPageUp = false
    expect(await check()).toEqual({ universe: false, 'universe-testing': false })
    release.read.mockResolvedValue({ version: '1.0.0' })
    expect(await check()).toEqual({ universe: true, 'universe-testing': false })
  })
})
