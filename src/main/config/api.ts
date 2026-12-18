import type { Env } from '@shared/types/env'
import type { StatusComponent } from '@shared/types/game'

/** A base URL from a variable: trimmed, without its last slash, null when empty. */
function baseUrl(raw: string | undefined): string | null {
  return (raw ?? '').trim().replace(/\/$/, '') || null
}

/**
 * Returns the API base URL for an environment, or null when unset.
 */
export function getApiBase(env: Env): string | null {
  const raw =
    env === 'universe'
      ? import.meta.env.VITE_API_BASE_UNIVERSE
      : import.meta.env.VITE_API_BASE_TESTING

  const trimmed = (raw ?? '').trim().replace(/\/$/, '')
  return trimmed || null
}

/**
 * Optional download host override; falls back to {@link getApiBase}.
 */
export function getDownloadBase(env: Env): string | null {
  const raw =
    env === 'universe'
      ? import.meta.env.VITE_GAME_DOWNLOAD_BASE_UNIVERSE
      : import.meta.env.VITE_GAME_DOWNLOAD_BASE_TESTING

  const trimmed = (raw ?? '').trim().replace(/\/$/, '')
  return trimmed || getApiBase(env)
}

/** Default `social` base URL per environment (ADR 0007, 0053). */
const SOCIAL_BASE_DEFAULTS: Record<Env, string> = {
  universe: 'https://services.dyingstar-game.space/social',
  'universe-testing': 'https://services-preprod.dyingstar-game.space/social'
}

/**
 * `social` service base URL (without `/api`), or null when the service is not available for
 * this environment.
 */
export function getSocialBase(env: Env): string | null {
  const raw =
    env === 'universe'
      ? import.meta.env.VITE_SOCIAL_BASE_UNIVERSE
      : import.meta.env.VITE_SOCIAL_BASE_TESTING

  const trimmed = (raw ?? SOCIAL_BASE_DEFAULTS[env]).trim().replace(/\/$/, '')
  return trimmed || null
}

/** GitHub repository an environment's game releases are published on (ADR 0054), or null. */
export function getGameReleasesRepo(env: Env): string | null {
  return env === 'universe' ? baseUrl(import.meta.env.VITE_GAME_RELEASES_REPO_UNIVERSE) : null
}

/** Picks the platform-specific ZIP URL from env overrides. */
function pickZipUrlForPlatform(
  platform: NodeJS.Platform,
  urls: { win: string; linux: string; darwin: string }
): string | null {
  if (platform === 'win32') return urls.win || null
  if (platform === 'linux') return urls.linux || null
  if (platform === 'darwin') return urls.darwin || null
  return null
}

/** Full ZIP URL for production (`universe`) on the current platform. */
export function getUniverseZipUrlForPlatform(platform: NodeJS.Platform): string | null {
  return pickZipUrlForPlatform(platform, {
    win: (import.meta.env.VITE_GAME_ZIP_WINDOWS ?? '').trim(),
    linux: (import.meta.env.VITE_GAME_ZIP_LINUX ?? '').trim(),
    darwin: (import.meta.env.VITE_GAME_ZIP_DARWIN ?? '').trim()
  })
}

/** Full ZIP URL for testing (`universe-testing`) on the current platform. */
export function getTestingZipUrlForPlatform(platform: NodeJS.Platform): string | null {
  return pickZipUrlForPlatform(platform, {
    win: (import.meta.env.VITE_GAME_ZIP_TESTING_WINDOWS ?? '').trim(),
    linux: (import.meta.env.VITE_GAME_ZIP_TESTING_LINUX ?? '').trim(),
    darwin: (import.meta.env.VITE_GAME_ZIP_TESTING_DARWIN ?? '').trim()
  })
}

/** Keycloak base URL of an environment (ADR 0053), derived from its API base when not set. */
export function getAuthBase(env: Env): string | null {
  const own = baseUrl(
    env === 'universe'
      ? import.meta.env.VITE_AUTH_BASE_UNIVERSE
      : import.meta.env.VITE_AUTH_BASE_TESTING
  )
  const apiBase = getApiBase(env)
  return own ?? (apiBase ? ENDPOINTS.authBase(apiBase) : null)
}

/** Derives the status subdomain from the main API base URL. */
function statusBaseFromApi(apiBase: string): string {
  try {
    const url = new URL(apiBase)
    if (!url.hostname.startsWith('status.')) {
      url.hostname = `status.${url.hostname}`
    }
    return url.origin
  } catch {
    return apiBase
  }
}

/** Status page (Cachet) of an environment (ADR 0053), derived from its API base when not set. */
export function getStatusBase(env: Env): string | null {
  const own = baseUrl(
    env === 'universe'
      ? import.meta.env.VITE_STATUS_PAGE_UNIVERSE
      : import.meta.env.VITE_STATUS_PAGE_TESTING
  )
  const apiBase = getApiBase(env)
  return own ?? (apiBase ? statusBaseFromApi(apiBase) : null)
}

/** Parses a positive Cachet component/metric id from env with fallback. */
function parseStatusNumericId(raw: string | undefined, fallback: number): number {
  const n = Number(String(raw ?? '').trim())
  return Number.isFinite(n) && n > 0 ? Math.floor(n) : fallback
}

/** Cachet component ids of an environment (ADR 0055). */
export function getStatusComponentIds(env: Env): Record<StatusComponent, number> {
  const vars = import.meta.env
  return env === 'universe'
    ? {
        game: parseStatusNumericId(vars.VITE_STATUS_COMPONENT_ID_UNIVERSE, 10),
        auth: parseStatusNumericId(vars.VITE_STATUS_AUTH_COMPONENT_ID_UNIVERSE, 5),
        services: parseStatusNumericId(vars.VITE_STATUS_SERVICES_COMPONENT_ID_UNIVERSE, 12),
        voice: parseStatusNumericId(vars.VITE_STATUS_VOICE_COMPONENT_ID_UNIVERSE, 11),
        chat: parseStatusNumericId(vars.VITE_STATUS_CHAT_COMPONENT_ID_UNIVERSE, 13)
      }
    : {
        game: parseStatusNumericId(vars.VITE_STATUS_COMPONENT_ID_TESTING, 3),
        auth: parseStatusNumericId(vars.VITE_STATUS_AUTH_COMPONENT_ID_TESTING, 4),
        services: parseStatusNumericId(vars.VITE_STATUS_SERVICES_COMPONENT_ID_TESTING, 6),
        voice: parseStatusNumericId(vars.VITE_STATUS_VOICE_COMPONENT_ID_TESTING, 7),
        chat: parseStatusNumericId(vars.VITE_STATUS_CHAT_COMPONENT_ID_TESTING, 8)
      }
}

/** Cachet metric id for player count (`/api/metrics/:id/points`). */
export function getStatusMetricId(env: Env): number {
  return env === 'universe'
    ? parseStatusNumericId(import.meta.env.VITE_STATUS_METRIC_ID_UNIVERSE, 1)
    : parseStatusNumericId(import.meta.env.VITE_STATUS_METRIC_ID_TESTING, 2)
}

/** Endpoint builders derived from a base API URL. */
export const ENDPOINTS = {
  version: (base: string): string => `${base}/version`,
  statusComponents: (statusBase: string): string => `${statusBase}/api/components?per_page=100`,
  metrics: (statusBase: string, metricId: number): string =>
    `${statusBase}/api/metrics/${metricId}/points?sort=-id`,
  zipWin32: (base: string): string => `${base}/game/latest-windows.zip`,
  zipLinux: (base: string): string => `${base}/game/latest-linux.zip`,
  zipDarwin: (base: string): string => `${base}/game/latest-macos.zip`,
  authBase: (base: string): string => {
    try {
      const url = new URL(base)
      if (!url.hostname.startsWith('auth-preprod.') && !url.hostname.startsWith('auth.')) {
        url.hostname = `auth-preprod.${url.hostname}`
      }
      return url.origin
    } catch {
      return base
    }
  }
}
