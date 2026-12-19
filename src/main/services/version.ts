import { ipcMain, app } from 'electron'
import { getApiBase, getGameReleasesRepo, ENDPOINTS } from '../config/api'
import { HTTP_TIMEOUT_MS } from '../config/constants'
import { normalizeGameVersion } from '@shared/gameVersion'
import type { Env } from '@shared/types/env'
import type { GameVersionInfo, VersionCheckResult } from '@shared/types/version'
import { readGameRelease } from './gameRelease'
import { fetchGithubRepo, githubDay } from './github'
import { packageDownloadUrl, readPackageType, type ReleaseAsset } from './launcherUpdate/support'

interface RemoteVersionPayload {
  version: string
  releaseDate: string | null
}

interface GitHubLatestReleasePayload {
  tag_name: string
  published_at?: string
  assets?: ReleaseAsset[]
}

interface LauncherReleaseInfo {
  version: string
  releaseDate: string | null
  assets: ReleaseAsset[]
}

/** Returns true when the remote launcher semver is newer than the local one. */
function isNewerLauncherVersion(remote: string, local: string): boolean {
  return remote.localeCompare(local, undefined, { numeric: true, sensitivity: 'base' }) > 0
}

/** Latest game version of an environment: its GitHub releases (ADR 0054), or its API. */
async function fetchRemoteGameVersion(env: Env): Promise<RemoteVersionPayload | null> {
  if (getGameReleasesRepo(env)) return readGameRelease(env)
  const base = getApiBase(env)
  if (!base) return null
  return fetchGameVersion(ENDPOINTS.version(base))
}

/** Fetches game version JSON from a URL. */
async function fetchGameVersion(url: string): Promise<RemoteVersionPayload | null> {
  try {
    const res = await fetch(url, {
      signal: AbortSignal.timeout(HTTP_TIMEOUT_MS.api),
      headers: { 'Cache-Control': 'no-cache' }
    })
    if (!res.ok) return null
    return (await res.json()) as RemoteVersionPayload
  } catch {
    return null
  }
}

/** Fetches the latest GitHub release for the launcher repository. */
async function fetchLatestLauncherReleaseFromGithub(
  repoPageUrl: string
): Promise<LauncherReleaseInfo | null> {
  const data = await fetchGithubRepo<GitHubLatestReleasePayload>(repoPageUrl, 'releases/latest')
  const rawTag = data?.tag_name?.trim() ?? ''
  if (!data || !rawTag) return null

  const version = rawTag.startsWith('v') || rawTag.startsWith('V') ? rawTag.slice(1) : rawTag
  return { version, releaseDate: githubDay(data.published_at), assets: data.assets ?? [] }
}

/** Latest game version of each environment. */
async function fetchLatestGameVersions(): Promise<Record<Env, GameVersionInfo>> {
  const envs: Env[] = ['universe', 'universe-testing']
  const payloads = await Promise.all(envs.map((env) => fetchRemoteGameVersion(env)))

  const toInfo = (p: RemoteVersionPayload | null): GameVersionInfo => ({
    version: p?.version ? normalizeGameVersion(p.version) : null,
    releaseDate: p?.releaseDate ?? null
  })

  return { universe: toInfo(payloads[0]), 'universe-testing': toInfo(payloads[1]) }
}

/** Registers the IPC handlers that check the launcher version and the game versions. */
export function registerVersionHandlers(): void {
  ipcMain.removeHandler('version:check')
  ipcMain.handle('version:check', async (): Promise<VersionCheckResult> => {
    const currentLauncherVersion = app.getVersion()
    const githubRepoUrl = (import.meta.env.VITE_LAUNCHER_GITHUB_REPO_URL ?? '').trim()

    let latestLauncherVersion: string | null = null
    let latestLauncherReleaseDate: string | null = null
    let launcherUpdateAvailable = false
    let latestLauncherDownloadUrl: string | null = null
    const launcherPackageType = app.isPackaged ? readPackageType(process.resourcesPath) : null

    if (githubRepoUrl) {
      const gh = await fetchLatestLauncherReleaseFromGithub(githubRepoUrl)
      if (gh) {
        latestLauncherVersion = gh.version
        latestLauncherReleaseDate = gh.releaseDate
        launcherUpdateAvailable = isNewerLauncherVersion(gh.version, currentLauncherVersion)
        latestLauncherDownloadUrl = packageDownloadUrl(gh.assets, launcherPackageType)
      }
    }

    return {
      currentLauncherVersion,
      latestLauncherVersion,
      latestLauncherReleaseDate,
      launcherUpdateAvailable,
      latestLauncherDownloadUrl,
      launcherPackageType
    }
  })

  // Game only, a query polled while the launcher runs (ADR 0039, 0045): GitHub limits
  // unauthenticated requests, so the launcher check above runs once
  ipcMain.removeHandler('version:check-game')
  ipcMain.handle('version:check-game', fetchLatestGameVersions)
}
