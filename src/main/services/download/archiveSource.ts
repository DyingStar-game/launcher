import {
  ENDPOINTS,
  getDownloadBase,
  getGameReleasesRepo,
  getTestingZipUrlForPlatform,
  getUniverseZipUrlForPlatform
} from '../../config/api'
import { GAME_INDEX_SUFFIX } from '../../config/constants'
import type { Env } from '@shared/types/env'
import { readGameRelease } from '../gameRelease'

/** One file of the archive, in order; size 0 and SHA-256 null when unknown, so not checked. */
export interface ArchivePart {
  url: string
  size: number
  sha256: string | null
}

/** The game archive to download: its parts, put end to end, are the ZIP (ADR 0054). */
export interface ArchiveSource {
  /** Null when only its URL is known (testing). */
  version: string | null
  size: number
  sha256: string | null
  parts: ArchivePart[]
  /** Its index, to download only what changed (ADR 0056); its SHA-256 null when unknown. */
  index?: { url: string; sha256: string | null }
}

/** An archive known by its URL only: one part, nothing to check it with, its index beside it. */
function singleZip(url: string): ArchiveSource {
  return {
    version: null,
    size: 0,
    sha256: null,
    parts: [{ url, size: 0, sha256: null }],
    index: { url: `${url}${GAME_INDEX_SUFFIX}`, sha256: null }
  }
}

/** The ZIP URL set for an environment and the current platform, or null. */
function configuredZipUrl(env: Env): string | null {
  return env === 'universe'
    ? getUniverseZipUrlForPlatform(process.platform)
    : getTestingZipUrlForPlatform(process.platform)
}

/** The game archive of an environment for the current platform (ADR 0054). */
export async function resolveArchiveSource(env: Env): Promise<ArchiveSource> {
  const direct = configuredZipUrl(env)
  if (direct) return singleZip(direct)

  if (getGameReleasesRepo(env)) {
    const release = await readGameRelease(env)
    if (!release) throw new Error(`No game release found for "${env}" on ${process.platform}.`)
    return release.archive
  }

  const base = getDownloadBase(env)
  if (!base) throw new Error(`Env "${env}" is not configured — missing base URL.`)
  if (process.platform === 'win32') return singleZip(ENDPOINTS.zipWin32(base))
  if (process.platform === 'linux') return singleZip(ENDPOINTS.zipLinux(base))
  if (process.platform === 'darwin') return singleZip(ENDPOINTS.zipDarwin(base))
  throw new Error(`Unsupported platform: ${process.platform}`)
}

/** Whether a download started from `a` goes on with `b`: the same files, not only their URLs. */
export function isSameArchive(a: ArchiveSource, b: ArchiveSource): boolean {
  return (
    a.version === b.version &&
    a.sha256 === b.sha256 &&
    a.parts.length === b.parts.length &&
    a.parts.every(({ url, sha256 }, i) => url === b.parts[i].url && sha256 === b.parts[i].sha256)
  )
}
