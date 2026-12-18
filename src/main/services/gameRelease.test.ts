import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

vi.mock('electron', () => ({ app: { getVersion: () => '0.0.0' } }))
vi.mock('../config/api', () => ({
  getGameReleasesRepo: (env: string) =>
    env === 'universe' ? 'https://github.com/DyingStar-game/DyingStar' : null
}))

type Reader = typeof import('./gameRelease').readGameRelease
let readGameRelease: Reader
const fetchMock = vi.fn<(url: string) => Promise<Response>>()
const platform = Object.getOwnPropertyDescriptor(process, 'platform')!
const A = 'a'.repeat(64)
const B = 'b'.repeat(64)
const C = 'c'.repeat(64)

/** A file of a release, as the GitHub API gives it. */
function asset(name: string, state = 'uploaded'): Record<string, unknown> {
  return {
    name,
    state,
    size: 100,
    digest: `sha256:${A}`,
    browser_download_url: `https://github.com/dl/${name}`
  }
}

/** A release with a single ZIP per OS, as the first ones. */
function release(tag: string, patch: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    tag_name: tag,
    prerelease: false,
    published_at: '2026-12-18T21:23:15Z',
    assets: [asset(`DyingStar-linux-${tag}.zip`), asset(`DyingStar-windows-${tag}.zip`)],
    ...patch
  }
}

const manifest = {
  version: '1.0.0',
  platforms: {
    linux: {
      archive: 'DyingStar-linux-v1.0.0.zip',
      size: 30,
      sha256: A,
      parts: [
        { url: 'https://github.com/dl/z.part000', size: 20, sha256: B.toUpperCase() },
        { url: 'https://github.com/dl/a.part001', size: 10, sha256: C }
      ]
    }
  }
}
const inParts = release('v1.0.0', {
  assets: [asset('DyingStar-linux-v1.0.0.zip.part000'), asset('manifest.json')]
})

/** Answers the releases, and the manifest of those that have one. */
function github(releases: unknown, manifestJson: unknown = manifest): void {
  fetchMock.mockImplementation(async (url) =>
    Response.json(url.endsWith('manifest.json') ? manifestJson : releases)
  )
}

beforeEach(async () => {
  vi.resetModules()
  vi.useFakeTimers()
  vi.stubGlobal('fetch', fetchMock)
  vi.spyOn(console, 'warn').mockImplementation(() => {})
  vi.spyOn(console, 'error').mockImplementation(() => {})
  Object.defineProperty(process, 'platform', { ...platform, value: 'linux' })
  ;({ readGameRelease } = await import('./gameRelease'))
})

afterEach(() => {
  Object.defineProperty(process, 'platform', platform)
  vi.useRealTimers()
  vi.unstubAllGlobals()
  vi.restoreAllMocks()
  fetchMock.mockReset()
})

describe('readGameRelease (ADR 0054)', () => {
  it("takes the game's highest version, not the other releases of the repository", async () => {
    github([
      release('qgis-plugin-v9.0.0', { assets: [asset('DyingStar-9.0.0.zip')] }),
      release('v0.1.0-alpha.2'),
      release('v0.1.0'),
      release('v0.2.0-rc.1', { prerelease: true }),
      release('test5')
    ])
    expect(await readGameRelease('universe')).toEqual({
      version: '0.1.0',
      releaseDate: '2026-12-18',
      archive: {
        version: '0.1.0',
        size: 100,
        sha256: A,
        parts: [{ url: 'https://github.com/dl/DyingStar-linux-v0.1.0.zip', size: 100, sha256: A }]
      }
    })
  })

  it('follows the manifest, in the order of its parts', async () => {
    github([inParts])
    const found = await readGameRelease('universe')
    expect(found?.version).toBe('1.0.0')
    expect(found?.archive).toMatchObject({ size: 30, sha256: A })
    expect(found?.archive.parts).toEqual([
      { url: 'https://github.com/dl/z.part000', size: 20, sha256: B },
      { url: 'https://github.com/dl/a.part001', size: 10, sha256: C }
    ])
  })

  it.each([
    ['in parts without a manifest', { assets: [asset('DyingStar-linux-v1.0.0.zip.part000')] }],
    ['with a file not uploaded yet', { assets: [asset('DyingStar-linux-v1.0.0.zip', 'starter')] }],
    ['without an archive for this OS', { assets: [asset('DyingStar-windows-v1.0.0.zip')] }]
  ])('keeps the version before a release %s', async (_case, patch) => {
    github([release('v1.0.0', patch), release('v0.9.0')])
    expect((await readGameRelease('universe'))?.version).toBe('0.9.0')
  })

  it.each([
    ['sizes that do not add up', { size: 31 }],
    ['a link that is not https', { parts: [{ url: 'http://x/y', size: 30, sha256: B }] }]
  ])('refuses a manifest with %s', async (_case, patch) => {
    const linux = { ...manifest.platforms.linux, ...patch }
    github([inParts, release('v0.9.0')], { ...manifest, platforms: { linux } })
    expect((await readGameRelease('universe'))?.version).toBe('0.9.0')
  })

  it('asks GitHub once for a while, then keeps the version known when it refuses', async () => {
    github([release('v0.1.0')])
    await Promise.all([readGameRelease('universe'), readGameRelease('universe')])
    await readGameRelease('universe')
    expect(fetchMock).toHaveBeenCalledOnce()

    vi.advanceTimersByTime(6 * 60_000)
    fetchMock.mockImplementation(async () => new Response('rate limited', { status: 403 }))
    expect((await readGameRelease('universe'))?.version).toBe('0.1.0')
    expect(fetchMock).toHaveBeenCalledTimes(2)
  })

  it('does not go back to an older version when a manifest cannot be read', async () => {
    github([inParts])
    await readGameRelease('universe')
    vi.advanceTimersByTime(6 * 60_000)
    fetchMock.mockImplementation(async (url) =>
      url.endsWith('manifest.json')
        ? new Response('', { status: 502 })
        : Response.json([inParts, release('v0.9.0')])
    )
    expect((await readGameRelease('universe'))?.version).toBe('1.0.0')
  })

  it('reads nothing for an environment without releases', async () => {
    expect(await readGameRelease('universe-testing')).toBeNull()
    expect(fetchMock).not.toHaveBeenCalled()
  })
})
