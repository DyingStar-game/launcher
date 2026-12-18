import { ipcMain } from 'electron'
import {
  ENDPOINTS,
  getApiBase,
  getGameReleasesRepo,
  getStatusBase,
  getStatusComponentIds,
  getStatusMetricId
} from '../config/api'
import {
  HTTP_TIMEOUT_MS,
  STATUS_COMPONENTS_CACHE_MS,
  STATUS_PLAYERS_MAX_AGE_MS
} from '../config/constants'
import type { Env } from '@shared/types/env'
import type { ServerStatusValue, StatusComponent, UniverseStatusResult } from '@shared/types/game'
import { readGameRelease } from './gameRelease'

const STATUS_MAP: Record<number, ServerStatusValue> = {
  1: 'online',
  2: 'degraded',
  3: 'degraded',
  4: 'offline',
  5: 'unknown',
  6: 'maintenance'
}

/** Performs a fetch with an abort timeout. */
async function fetchWithTimeout(url: string, timeoutMs = HTTP_TIMEOUT_MS.api): Promise<Response> {
  return fetch(url, {
    signal: AbortSignal.timeout(timeoutMs),
    headers: { 'Cache-Control': 'no-cache', Accept: 'application/json' }
  })
}

/** The status of each component in a Cachet `/api/components` answer, by id. */
function parseComponents(json: unknown): Map<number, ServerStatusValue> {
  const data = (json as { data?: unknown } | null)?.data
  const statuses = new Map<number, ServerStatusValue>()
  if (!Array.isArray(data)) return statuses
  for (const item of data as { attributes?: { id?: unknown; status?: { value?: unknown } } }[]) {
    const id = Number(item?.attributes?.id)
    const value = Number(item?.attributes?.status?.value)
    if (Number.isFinite(id)) statuses.set(id, STATUS_MAP[value] ?? 'unknown')
  }
  return statuses
}

/** The status page's components read last, shared by both universes for a few seconds. */
const componentReads = new Map<
  string,
  { at: number; read: Promise<Map<number, ServerStatusValue> | null> }
>()

/** Every component of a status page, null when it did not answer (ADR 0055). */
function fetchComponents(statusBase: string): Promise<Map<number, ServerStatusValue> | null> {
  const last = componentReads.get(statusBase)
  if (last && Date.now() - last.at < STATUS_COMPONENTS_CACHE_MS) return last.read

  const read = fetchWithTimeout(ENDPOINTS.statusComponents(statusBase))
    .then(async (res) => {
      if (!res.ok) throw new Error(`HTTP ${res.status}`)
      return parseComponents(await res.json())
    })
    .catch((err: unknown) => {
      console.warn('[GameStatus] Status page not read:', err)
      // Asked again at the next read
      componentReads.delete(statusBase)
      return null
    })
  componentReads.set(statusBase, { at: Date.now(), read })
  return read
}

/** Resolves numeric id from a Cachet metric point entry (`id` or `attributes.id`). */
function metricPointId(entry: Record<string, unknown>): number {
  const attrs = entry.attributes as Record<string, unknown> | undefined
  const fromAttrs = attrs?.id
  const fromRoot = entry.id
  const raw = fromAttrs ?? fromRoot
  const n = typeof raw === 'number' ? raw : Number(raw)
  return Number.isFinite(n) ? n : -1
}

/** When a point was recorded: Cachet gives `YYYY-MM-DD HH:mm:ss`, in UTC. */
function metricPointTime(attrs: Record<string, unknown> | undefined): number {
  const created = (attrs?.created as { string?: unknown } | undefined)?.string
  return typeof created === 'string' ? Date.parse(`${created.replace(' ', 'T')}Z`) : NaN
}

/**
 * Parses player count from Cachet `/api/metrics/:id/points`: the point with the highest id (latest
 * sample), null when there is none or it is too old at `now` to be the players online (ADR 0055).
 */
function parseMetricPoints(json: unknown, now: number): number | null {
  const arr = (json as { data?: unknown } | null)?.data
  if (!Array.isArray(arr)) return null

  let latest: Record<string, unknown> | undefined
  let latestId = -1

  for (const item of arr) {
    if (!item || typeof item !== 'object') continue
    const entry = item as Record<string, unknown>
    const id = metricPointId(entry)
    if (id > latestId) {
      latestId = id
      latest = entry
    }
  }

  const attrs = latest?.attributes as Record<string, unknown> | undefined
  const age = now - metricPointTime(attrs)
  if (!(age <= STATUS_PLAYERS_MAX_AGE_MS)) return null
  const n = Number(attrs?.value)
  return Number.isFinite(n) ? n : null
}

/** Fetches the current player count, null when it is not known. */
async function fetchPlayers(statusBase: string, metricId: number): Promise<number | null> {
  try {
    const res = await fetchWithTimeout(ENDPOINTS.metrics(statusBase, metricId))
    if (!res.ok) return null
    // The server's clock: the player's may be wrong
    const serverTime = Date.parse(res.headers.get('date') ?? '')
    return parseMetricPoints(
      await res.json(),
      Number.isFinite(serverTime) ? serverTime : Date.now()
    )
  } catch (err) {
    console.warn('[GameStatus] Metrics fetch failed', err)
    return null
  }
}

/** A value for each component of a universe. */
function eachComponent(
  valueOf: (component: StatusComponent) => ServerStatusValue
): Record<StatusComponent, ServerStatusValue> {
  return {
    game: valueOf('game'),
    auth: valueOf('auth'),
    services: valueOf('services'),
    voice: valueOf('voice'),
    chat: valueOf('chat')
  }
}

/** The status page's answer for a universe: its components and the players online (ADR 0055). */
async function fetchUniverseStatus(env: Env): Promise<UniverseStatusResult> {
  const base = getStatusBase(env)
  if (!base) {
    return { components: eachComponent(() => 'unknown'), players: null, reached: true }
  }
  const ids = getStatusComponentIds(env)
  const [statuses, players] = await Promise.all([
    fetchComponents(base),
    fetchPlayers(base, getStatusMetricId(env))
  ])
  return {
    components: eachComponent((component) => statuses?.get(ids[component]) ?? 'unknown'),
    players,
    reached: statuses !== null
  }
}

/** Returns true when the `/version` endpoint responds successfully. */
async function pingAvailability(apiBase: string): Promise<boolean> {
  try {
    const res = await fetchWithTimeout(ENDPOINTS.version(apiBase), HTTP_TIMEOUT_MS.versionPing)
    return res.ok
  } catch {
    return false
  }
}

/**
 * Whether an environment can be used: its API answers or, for one without an API of its own, the
 * status page or its game releases do (ADR 0053).
 */
async function checkAvailability(env: Env): Promise<boolean> {
  if (!getGameReleasesRepo(env)) {
    const base = getApiBase(env)
    return base !== null && (await pingAvailability(base))
  }
  const statusBase = getStatusBase(env)
  const answers = [
    readGameRelease(env),
    statusBase ? fetchComponents(statusBase) : Promise.resolve(null)
  ].map(async (read) => {
    if ((await read) === null) throw new Error('no answer')
    return true
  })
  return Promise.any(answers).catch(() => false)
}

/** Registers IPC handlers for env availability and the status of a universe. */
export function registerGameStatusHandlers(): void {
  ipcMain.removeHandler('env:check-availability')
  ipcMain.handle('env:check-availability', async (): Promise<Record<Env, boolean>> => {
    const [universe, testing] = await Promise.all([
      checkAvailability('universe'),
      checkAvailability('universe-testing')
    ])
    return { universe, 'universe-testing': testing }
  })

  ipcMain.removeHandler('game:get-status')
  ipcMain.handle('game:get-status', (_event, env: Env) => fetchUniverseStatus(env))
}
