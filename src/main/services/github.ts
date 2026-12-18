import { app } from 'electron'
import { HTTP_TIMEOUT_MS } from '../config/constants'

/** Parses `owner/repo` from a public GitHub repository page URL. */
export function parseGithubRepoUrl(repoPageUrl: string): { owner: string; repo: string } | null {
  try {
    const u = new URL(repoPageUrl.trim())
    if (u.hostname !== 'github.com') return null
    const parts = u.pathname.split('/').filter(Boolean)
    if (parts.length < 2) return null
    const repo = parts[1].replace(/\.git$/i, '')
    return { owner: parts[0], repo }
  } catch {
    return null
  }
}

/**
 * Reads `path` of a repository in the GitHub API, null when the URL is not a repository's or
 * GitHub does not answer. Without a token, it allows 60 requests an hour per IP address.
 */
export async function fetchGithubRepo<T>(repoPageUrl: string, path: string): Promise<T | null> {
  const parsed = parseGithubRepoUrl(repoPageUrl)
  if (!parsed) return null
  try {
    const res = await fetch(`https://api.github.com/repos/${parsed.owner}/${parsed.repo}/${path}`, {
      signal: AbortSignal.timeout(HTTP_TIMEOUT_MS.github),
      headers: {
        Accept: 'application/vnd.github+json',
        'X-GitHub-Api-Version': '2022-11-28',
        'User-Agent': `DyingStar-Launcher/${app.getVersion()}`
      }
    })
    if (!res.ok) return null
    return (await res.json()) as T
  } catch {
    return null
  }
}

/** The day of a GitHub date (`YYYY-MM-DD`), or null. */
export function githubDay(date: string | undefined): string | null {
  return date?.match(/^(\d{4}-\d{2}-\d{2})/)?.[1] ?? null
}
