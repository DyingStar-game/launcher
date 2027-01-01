import type { Env } from '@shared/types/env'

/** Parses a positive integer from an env string with a numeric fallback. */
export function parsePositiveInt(raw: string | undefined, fallback: number): number {
  const n = Number(raw)
  return Number.isFinite(n) && n > 0 ? Math.floor(n) : fallback
}

/** HTTP / fetch timeouts (milliseconds). Overridable via VITE_* env vars. */
export const HTTP_TIMEOUT_MS = {
  api: parsePositiveInt(import.meta.env.VITE_HTTP_TIMEOUT_API_MS, 8_000),
  versionPing: parsePositiveInt(import.meta.env.VITE_HTTP_TIMEOUT_VERSION_PING_MS, 5_000),
  github: parsePositiveInt(import.meta.env.VITE_HTTP_TIMEOUT_GITHUB_MS, 10_000),
  download: parsePositiveInt(import.meta.env.VITE_DOWNLOAD_TIMEOUT_MS, 600_000)
} as const

/** Game process poll interval when tracking a running child (milliseconds). */
export const GAME_PROCESS_POLL_MS = parsePositiveInt(
  import.meta.env.VITE_GAME_PROCESS_POLL_MS,
  2_000
)

/** How long the latest game release read on GitHub is reused (ADR 0054). */
export const GAME_RELEASE_CACHE_MS = 5 * 60_000

/** How long the status page's components are reused, both universes sharing a read (ADR 0055). */
export const STATUS_COMPONENTS_CACHE_MS = 10_000

/** Past this age, the last number of players read is not shown any more (ADR 0055). */
export const STATUS_PLAYERS_MAX_AGE_MS = 15 * 60_000

/** Install layout: each universe's subdirectory inside the user-chosen install path (ADR 0053). */
export const GAME_INSTALL_SUBDIRS: Record<Env, string> = {
  universe: (import.meta.env.VITE_GAME_INSTALL_SUBDIR ?? '').trim() || 'DyingStar',
  'universe-testing':
    (import.meta.env.VITE_GAME_INSTALL_SUBDIR_TESTING ?? '').trim() || 'DyingStar-Testing'
}

/** Start of the temporary files' names during a download, the environment's name after it. */
export const GAME_DOWNLOAD_PREFIX = '__game_download'

/** How many times a part that fails its check is downloaded again (ADR 0054). */
export const GAME_PART_RETRIES = 2

/** End of the name of an archive's index, beside it (ADR 0056). */
export const GAME_INDEX_SUFFIX = '.index.json.gz'

/** When and how a game update downloads only what changed (ADR 0056). */
export const PARTIAL_UPDATE = {
  /** Longest wait for the index, about 1 MB. */
  indexTimeoutMs: 60_000,
  /** Past this share of the archive, all of it is downloaded. */
  maxShare: 0.6,
  /** Unneeded bytes received rather than making one more request. */
  maxGapBytes: 128 * 1024,
  /** Most bytes asked for in one request: each is checked before the next. */
  maxRequestBytes: 64 * 1024 * 1024,
  /** How many times it starts over, the archive replaced or an installed file damaged. */
  maxAttempts: 4
} as const

/** Temporary files of a download paused by a launcher up to 1.2.0, converted when found. */
export const LEGACY_DOWNLOAD = {
  zip: '__game_download.zip',
  meta: '__game_download.json'
} as const

/** Files the launcher extracted into each game folder, removed on update (ADR 0038). */
export const GAME_FILES_LIST_NAME = 'game-files.json'

/** Platform-specific game executable names (relative to game root). */
export const GAME_EXECUTABLES: Partial<Record<NodeJS.Platform, string>> = {
  win32: (import.meta.env.VITE_GAME_EXE_WINDOWS ?? 'DyingStar.exe').trim() || 'DyingStar.exe',
  linux: (import.meta.env.VITE_GAME_EXE_LINUX ?? 'DyingStar.x86_64').trim() || 'DyingStar.x86_64',
  darwin: (import.meta.env.VITE_GAME_EXE_DARWIN ?? 'DyingStar.app').trim() || 'DyingStar.app'
}

/** Custom protocol scheme for OAuth callbacks. */
export const APP_PROTOCOL = (import.meta.env.VITE_APP_PROTOCOL ?? 'dyingstar').trim() || 'dyingstar'

/** User-Agent sent when downloading game archives. */
export const DOWNLOAD_USER_AGENT =
  (import.meta.env.VITE_DOWNLOAD_USER_AGENT ?? 'DyingStar-Launcher/1.0').trim() ||
  'DyingStar-Launcher/1.0'

/** Download progress phase weights (0–100 scale). */
export const DOWNLOAD_PROGRESS = {
  zipWeight: 70,
  /** Least delay between download progress events: one per chunk floods the renderer. */
  minIntervalMs: 100,
  unknownChunkBytes: 2 * 1024 * 1024,
  unknownSizeCapBytes: 80 * 1024 * 1024
} as const

/** When a download's connection is replaced by a new one, resuming where it is (ADR 0039). */
export const DOWNLOAD_RECONNECT = {
  /** How often the speed of the connection is looked at. */
  checkEveryMs: 5_000,
  /** The span the speed is measured over; nothing received in it is a stall. */
  windowMs: 30_000,
  /** Below this speed, the connection is replaced. */
  slowBytesPerSecond: parsePositiveInt(
    import.meta.env.VITE_DOWNLOAD_SLOW_BYTES_PER_SECOND,
    1024 * 1024
  ),
  /** A new connection slower than this many times the old one means the line is the limit. */
  speedUpFactor: 2,
  /** Connections in a row receiving nothing before the download fails (kept on disk). */
  maxStalls: 5,
  /** Wait before a new connection, times the connections in a row that received nothing. */
  retryDelayMs: 2_000
} as const
