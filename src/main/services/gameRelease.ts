import { gameManifestSchema, type GamePlatform } from '@shared/schemas/gameManifest'
import { compareGameVersions } from '@shared/gameVersion'
import { getGameReleasesRepo } from '../config/api'
import { GAME_RELEASE_CACHE_MS, HTTP_TIMEOUT_MS } from '../config/constants'
import type { Env } from '@shared/types/env'
import { fetchGithubRepo, githubDay } from './github'
import type { ArchiveSource } from './download/archiveSource'

interface GitHubAsset {
  name: string
  state: string
  size: number
  digest?: string | null
  browser_download_url: string
}

interface GitHubRelease {
  tag_name: string
  draft?: boolean
  prerelease?: boolean
  published_at?: string
  assets?: GitHubAsset[]
}

/** A game version players can install, with its archive for this OS (ADR 0054). */
export interface GameRelease {
  version: string
  releaseDate: string | null
  archive: ArchiveSource
}

const MANIFEST_NAME = 'manifest.json'

/** Tags of the game's versions; the repository also releases the QGIS plugin and old tests. */
const VERSION_TAG_RE = /^v(\d+\.\d+\.\d+(?:-[0-9a-z.-]+)?)$/i

const PLATFORMS: Partial<Record<NodeJS.Platform, GamePlatform>> = {
  linux: 'linux',
  win32: 'windows',
  darwin: 'macos'
}

/** Thrown when a release cannot be read now: the version known stays. */
class ReleaseUnreadError extends Error {}

/** The archive a release's manifest describes for a platform, null when it has none. */
async function archiveFromManifest(
  asset: GitHubAsset,
  version: string,
  platform: GamePlatform
): Promise<ArchiveSource | null> {
  let json: unknown
  try {
    const res = await fetch(asset.browser_download_url, {
      signal: AbortSignal.timeout(HTTP_TIMEOUT_MS.github)
    })
    if (!res.ok) throw new ReleaseUnreadError(`manifest.json of ${version}: HTTP ${res.status}`)
    json = await res.json()
  } catch (err) {
    if (err instanceof ReleaseUnreadError) throw err
    throw new ReleaseUnreadError(`manifest.json of ${version} not read: ${String(err)}`)
  }
  const manifest = gameManifestSchema.safeParse(json)
  if (!manifest.success) {
    console.error(`[GameRelease] Unexpected manifest.json in ${version}:`, manifest.error.message)
    return null
  }
  const archive = manifest.data.platforms[platform]
  return archive
    ? {
        version,
        size: archive.size,
        sha256: archive.sha256,
        parts: archive.parts,
        index: archive.index
      }
    : null
}

/** A release's single ZIP for a platform, as an archive of one part, null when it has none. */
function archiveFromZip(
  assets: GitHubAsset[],
  version: string,
  platform: GamePlatform
): ArchiveSource | null {
  const zip = assets.find(({ name }) => {
    const lower = name.toLowerCase()
    return lower.includes(`-${platform}-`) && lower.endsWith('.zip')
  })
  if (!zip) return null
  const sha256 = zip.digest?.match(/^sha256:([0-9a-f]{64})$/i)?.[1].toLowerCase() ?? null
  return {
    version,
    size: zip.size,
    sha256,
    parts: [{ url: zip.browser_download_url, size: zip.size, sha256 }]
  }
}

/** The highest version of a repository's releases with an archive for a platform. */
async function findLatestRelease(
  repoUrl: string,
  platform: GamePlatform
): Promise<GameRelease | null> {
  const releases = await fetchGithubRepo<GitHubRelease[]>(repoUrl, 'releases?per_page=100')
  if (!Array.isArray(releases)) throw new ReleaseUnreadError('GitHub releases not read')

  const versions = releases
    .filter((release) => !release.draft && !release.prerelease)
    .flatMap((release) => {
      const version = release.tag_name?.match(VERSION_TAG_RE)?.[1]
      return version ? [{ release, version }] : []
    })
    .sort((a, b) => compareGameVersions(b.version, a.version))

  for (const { release, version } of versions) {
    const assets = (release.assets ?? []).filter((asset) => asset.state === 'uploaded')
    const manifest = assets.find((asset) => asset.name === MANIFEST_NAME)
    // Parts without a manifest are a release still being published: the one before it stays
    const archive = manifest
      ? await archiveFromManifest(manifest, version, platform)
      : archiveFromZip(assets, version, platform)
    if (archive) return { version, releaseDate: githubDay(release.published_at), archive }
  }
  return null
}

/** The last answer per environment, and the read on its way. */
const known = new Map<Env, { at: number; release: GameRelease | null }>()
const reading = new Map<Env, Promise<GameRelease | null>>()

/**
 * The latest game release of an environment published on GitHub (ADR 0054), null when there is none
 * or it was never read. An answer is reused for a few minutes, and kept when GitHub does not
 * answer, which limits the requests.
 */
export function readGameRelease(env: Env): Promise<GameRelease | null> {
  const repoUrl = getGameReleasesRepo(env)
  const platform = PLATFORMS[process.platform]
  if (!repoUrl || !platform) return Promise.resolve(null)

  const last = known.get(env)
  if (last && Date.now() - last.at < GAME_RELEASE_CACHE_MS) return Promise.resolve(last.release)

  const current = reading.get(env)
  if (current) return current

  const read = findLatestRelease(repoUrl, platform)
    .then((release) => {
      known.set(env, { at: Date.now(), release })
      return release
    })
    .catch((err: unknown) => {
      console.warn('[GameRelease] Latest release not read:', err)
      return last?.release ?? null
    })
    .finally(() => reading.delete(env))
  reading.set(env, read)
  return read
}
